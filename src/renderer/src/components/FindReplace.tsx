import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { buildPattern, expandReplacement, type ReplaceResult, type SearchFile, type SearchMatch, type SearchOptions, type SearchResult } from '../../../shared/search';
import { useI18n } from '../i18n';
import { isFileDirty, openFile, retryFile, useFileStore } from '../files';
import { leaveSettings } from '../settings/openSettings';
import { askChoice, closeModal, toast, useStore } from '../store';
import { Badge, Button, Callout, Checkbox, Dialog, EmptyState, IconButton, Input, SearchField, useHoldBusy } from '../ui';
import './findReplace.css';

const PAGE = 300;
/** Remembered for the next time the window opens. */
let remembered: Pick<SearchOptions, 'query' | 'caseSensitive' | 'wholeWord' | 'regex'> & { replacement: string } = { query: '', replacement: '', caseSensitive: false, wholeWord: false, regex: false };

/** What a match turns into: literal text, or the regular-expression replacement expanded for that match. */
function replacementFor(match: SearchMatch, options: SearchOptions, replacement: string): string {
  if (!options.regex) return replacement;
  const pattern = buildPattern(options);
  if ('error' in pattern) return replacement;
  pattern.regex.lastIndex = match.matchStart;
  const found = pattern.regex.exec(match.preview);
  return found && found.index === match.matchStart ? expandReplacement(replacement, found) : replacement;
}

function MatchLine({ match, options, replacement }: { match: SearchMatch; options: SearchOptions; replacement: string }) {
  const before = match.preview.slice(0, match.matchStart);
  const hit = match.preview.slice(match.matchStart, match.matchStart + match.matchLength);
  const after = match.preview.slice(match.matchStart + match.matchLength);
  const next = replacementFor(match, options, replacement);
  return <span className="fr-line">
    <span>{before}</span>
    {replacement !== '' || options.regex ? <><del>{hit}</del><ins>{next}</ins></> : <mark>{hit}</mark>}
    <span>{after}</span>
  </span>;
}

/** Find and replace across a project: search as you type, replace one match, one file or everything. */
export function FindReplaceModal({ projectId }: { projectId: string }) {
  const { tr } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === projectId));
  const [query, setQuery] = useState(remembered.query);
  const [replacement, setReplacement] = useState(remembered.replacement);
  const [caseSensitive, setCaseSensitive] = useState(!!remembered.caseSensitive);
  const [wholeWord, setWholeWord] = useState(!!remembered.wholeWord);
  const [regex, setRegex] = useState(!!remembered.regex);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const [filters, setFilters] = useState(false);
  /** The last answer with the options it was found with. */
  const [found, setFound] = useState<{ options: SearchOptions; result: SearchResult } | null>(null);
  const [working, setWorking] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [visible, setVisible] = useState(PAGE);
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [rerun, setRerun] = useState(0);
  const token = useRef(0);
  const queryInput = useRef<HTMLInputElement>(null);

  // Searching again makes new options too: after a replace the old answer is out of date.
  const options: SearchOptions = useMemo(() => ({ query, caseSensitive, wholeWord, regex, include, exclude, includeIgnored }), [query, caseSensitive, wholeWord, regex, include, exclude, includeIgnored, rerun]);
  // Until the answer to these options is there, the old rows stay (nothing flickers), but nothing can be counted or replaced by them.
  const searching = !!query && found?.options !== options;
  const spinning = useHoldBusy(searching, 500);

  useEffect(() => {
    remembered = { query, replacement, caseSensitive, wholeWord, regex };
  }, [query, replacement, caseSensitive, wholeWord, regex]);

  useEffect(() => {
    const mine = ++token.current;
    if (!query) { setFound(null); return; }
    const timer = setTimeout(() => {
      window.mc.searchProject(projectId, options)
        .then((result) => { if (token.current === mine) { setFound({ options, result }); setVisible(PAGE); setClosed(new Set()); } })
        .catch((error) => { if (token.current === mine) setFound({ options, result: { ok: false, error: String(error) } }); });
    }, 250);
    return () => clearTimeout(timer);
  }, [projectId, options, query]);

  if (!project) return null;
  const result = found?.result ?? null;
  const canReplace = !!found && found.options === options && !working;
  const files: SearchFile[] = result?.ok ? result.files : [];
  const total = result?.ok ? result.matches : 0;
  const isNothing = !searching && !!result?.ok && !total;

  /** Files with unsaved editor changes must not be rewritten behind the editor's back. */
  const dirtyAmong = (paths: string[]): string[] => {
    const set = new Set(paths);
    return useFileStore.getState().documents.filter((d) => d.projectId === projectId && isFileDirty(d) && set.has(d.relativePath)).map((d) => d.relativePath);
  };

  const apply = async (scope: Parameters<typeof window.mc.replaceInProject>[1]['scope'], paths: string[]) => {
    if (!found || !canReplace) return;
    const dirty = dirtyAmong(paths);
    if (dirty.length) { setProblems([tr('Zapisz lub zamknij pliki z niezapisanymi zmianami: {files}', { files: dirty.join(', ') })]); return; }
    setWorking(true); setProblems([]);
    let outcome: ReplaceResult;
    try { outcome = await window.mc.replaceInProject(projectId, { options: found.options, replacement, scope }); }
    catch (error) { outcome = { ok: false, error: String(error) }; }
    setWorking(false);
    if (!outcome.ok) { setProblems([outcome.error]); return; }
    for (const file of outcome.files) {
      const document = useFileStore.getState().documents.find((d) => d.projectId === projectId && d.relativePath === file.path);
      if (file.replaced && document) void retryFile(document.id);
    }
    setProblems(outcome.files.filter((f) => f.error).map((f) => `${f.path}: ${f.error}`));
    if (outcome.replaced) toast(tr('Zamieniono: {count}', { count: outcome.replaced }));
    setRerun((n) => n + 1);
  };

  const replaceAll = async () => {
    const choice = await askChoice(tr('Zamienić wszystkie wystąpienia?'), tr('Zamienić {matches} wystąpień w {files} plikach? Tej operacji nie można cofnąć.', { matches: total, files: files.length }), [
      { label: tr('Zamień wszystko'), value: 'replace', danger: true },
    ]);
    if (choice === 'replace') await apply({ kind: 'all' }, files.map((f) => f.path));
  };

  let budget = visible;
  const toggle = (path: string) => setClosed((previous) => { const next = new Set(previous); if (!next.delete(path)) next.add(path); return next; });

  // Esc closes the window also with text in the find field (a SearchField alone would clear it first): this runs before the
  // field's own handler, and data-ui-own-escape leaves the key to it (ui/layers.ts). An Esc that
  // ends an IME composition stays with the field.
  const escapeCloses = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); closeModal(); } };

  return (
    <Dialog open onClose={closeModal} size="xl" title={`${tr('Znajdź i zamień w projekcie')} - ${project.name}`} testId="dialog-find-replace" className="find-replace" initialFocus={queryInput}>
      <div data-testid="find-replace" className="fr-controls">
        <div className="fr-row" data-ui-own-escape="" onKeyDownCapture={escapeCloses}>
          <SearchField ref={queryInput} data-testid="find-query" value={query} placeholder={tr('Znajdź')} aria-label={tr('Znajdź')} onChange={setQuery} onFocus={(e) => e.target.select()}
            trailing={<>
              <IconButton testId="find-toggle-case" size="sm" icon="match-case" label={tr('Uwzględnij wielkość liter')} pressed={caseSensitive} onClick={() => setCaseSensitive(!caseSensitive)} />
              <IconButton testId="find-toggle-word" size="sm" icon="whole-word" label={tr('Całe słowa')} pressed={wholeWord} onClick={() => setWholeWord(!wholeWord)} />
              <IconButton testId="find-toggle-regex" size="sm" icon="regex" label={tr('Wyrażenie regularne')} pressed={regex} onClick={() => setRegex(!regex)} />
            </>} />
          <Button testId="find-rerun" icon="refresh" loading={spinning} disabled={!query} title={tr('Szukaj ponownie')} onClick={() => setRerun((n) => n + 1)}>{tr('Szukaj')}</Button>
        </div>
        <div className="fr-row">
          <Input testId="find-replacement" value={replacement} placeholder={tr('Zamień na')} aria-label={tr('Zamień na')} onChange={setReplacement} />
          <Button testId="find-replace-all" variant="danger" onClick={() => void replaceAll()} disabled={!total || !canReplace}>{`${tr('Zamień wszystko')}${total && !searching ? ` (${total})` : ''}`}</Button>
        </div>
        <Button className="fr-filters-toggle" size="sm" variant="ghost" icon={filters ? 'chevron-down' : 'chevron-right'} aria-expanded={filters} onClick={() => setFilters(!filters)}>{tr('Filtry plików')}</Button>
        {filters && (
          <div className="fr-filters">
            <Input value={include} placeholder={tr('Pliki (np. *.ts, src/**)')} aria-label={tr('Pliki (np. *.ts, src/**)')} onChange={setInclude} />
            <Input value={exclude} placeholder={tr('Wyklucz (np. docs/, *.min.js)')} aria-label={tr('Wyklucz (np. docs/, *.min.js)')} onChange={setExclude} />
            <Checkbox checked={includeIgnored} label={tr('Szukaj też w node_modules, dist i podobnych')} onChange={setIncludeIgnored} />
          </div>
        )}
      </div>
      <div data-testid="find-status" className="fr-status" role="status">
        {isNothing ? <span className="sr-only">{tr('Brak wyników')}</span> : searching ? tr('Wyszukiwanie…')
          : result?.ok ? tr('Znaleziono {matches} w {files} plikach', { matches: total, files: files.length })
          : result && !result.ok ? <span data-testid="find-error" className="fr-error">{result.error}</span>
          : tr('Wpisz, czego szukać.')}
        {!searching && result?.ok && result.truncated && <span> · {tr('Wyniki ograniczono, zawęź wyszukiwanie.')}</span>}
        {!searching && result?.ok && result.skipped > 0 && <span> · {tr('Pominięto {count} plików (binarne lub duże).', { count: result.skipped })}</span>}
      </div>
      {problems.length > 0 && <Callout tone="danger" className="fr-problems"><ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul></Callout>}
      <div data-testid="find-results" className="fr-results">
        {isNothing && <EmptyState icon="search" title={tr('Brak wyników')} />}
        {files.map((file) => {
          if (budget <= 0) return null;
          const open = !closed.has(file.path);
          const shown = open ? file.matches.slice(0, budget) : [];
          budget -= open ? shown.length : 1;
          return (
            <section key={file.path} data-testid="find-file" data-path={file.path} className="fr-file">
              <header>
                <div className="fr-file-head">
                  <Button className="fr-file-name" size="sm" variant="ghost" icon={open ? 'chevron-down' : 'chevron-right'} title={file.path} aria-expanded={open} onClick={() => toggle(file.path)}>{file.path}</Button>
                  <Badge>{file.matches.length}</Badge>
                </div>
                <Button size="sm" variant="ghost" onClick={() => { leaveSettings(); void openFile(projectId, file.path, 'preview'); closeModal(); }}>{tr('Otwórz plik')}</Button>
                <Button testId="find-file-replace" size="sm" variant="ghost" disabled={!canReplace} onClick={() => void apply({ kind: 'file', path: file.path }, [file.path])}>{tr('Zamień w pliku')}</Button>
              </header>
              {shown.map((match) => (
                <div key={`${match.line}:${match.column}`} data-testid="find-match" className="ui-row fr-match">
                  <span className="fr-lineno">{match.line}</span>
                  <MatchLine match={match} options={found?.options ?? options} replacement={replacement} />
                  <Button testId="find-match-replace" size="sm" disabled={!canReplace} onClick={() => void apply({ kind: 'match', path: file.path, line: match.line, column: match.column, text: match.text }, [file.path])}>{tr('Zamień')}</Button>
                </div>
              ))}
            </section>
          );
        })}
        {budget <= 0 && total > visible && <Button onClick={() => setVisible(visible + PAGE)}>{tr('Pokaż więcej')}</Button>}
      </div>
    </Dialog>
  );
}
