// Search across every Claude Code and Codex conversation of every project (1.0.9): a query box with filters, the matching
// conversations newest first with highlighted snippets, and a read-only transcript of the selected one. Enter resumes it in a
// new cell of its project's grid, Ctrl+Enter in the focused cell when that one is free. The index lives in a worker thread
// of main (src/convsearch); this view only asks it.
import { memo, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { markText, normalizeFolder, parseTerms, type ConvHit, type ConvQuery, type ConvSearchResult, type ConvTranscript } from '../../../shared/convSearch';
import { CLI_NAMES } from '../../../shared/cliStatus';
import type { MessageKey } from '../../../shared/i18n';
import { formatAgo } from '../../../shared/i18n';
import { isMachineText } from '../../../shared/machineText';
import { modelNameOf } from '../models/modelNames';
import { machineLine, shownTitle } from '../agent/machineLine';
import { copySessionId, focusedCellUse, openCellOf, resumeConversation, type FocusedUse } from '../conversationSearch';
import { useI18n } from '../i18n';
import { closeModal, setUi, useStore } from '../store';
import { Button, Dialog, EmptyState, Input, PanelList, Select, Spinner } from '../ui';
import { ProviderIcon } from './ProviderIcons';
import './conversationSearch.css';

type Range = 'any' | '1d' | '7d' | '30d' | '90d' | 'custom';
const DAY = 86_400_000;
const RANGE_DAYS: Record<Exclude<Range, 'any' | 'custom'>, number> = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 };
const DEBOUNCE_MS = 160;
const MOD = window.mc.platform === 'darwin' ? 'Cmd' : 'Ctrl';
const POLL_MS = 700;

/** Text with highlighted ranges. */
function Marked({ text, marks }: { text: string; marks: Array<[number, number]> }) {
  if (!marks.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  marks.forEach(([a, b], i) => {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

interface Said { role: 'user' | 'assistant'; text: string; cut?: boolean }

const isMachine = ({ role, text, cut }: Said): boolean => role === 'user' && isMachineText(text, cut);

function Role({ role, text, cut }: Said) {
  const { tr } = useI18n();
  const isByUser = role === 'user' && !isMachine({ role, text, cut });
  return <span className={`conv-role ${isByUser ? 'user' : 'assistant'}`}>{isByUser ? tr('Ty') : role === 'user' ? 'unimux' : tr('Agent')}</span>;
}

/** Kept while the search leads to another message: every answer can change that. */
const MessageText = memo(function MessageText({ message: { text, cut }, terms }: { message: ConvTranscript['messages'][number]; terms: ReturnType<typeof parseTerms> }) {
  return <div className="conv-msg-text"><Marked text={text} marks={markText(text, terms)} />{cut ? ' …' : ''}</div>;
});

/** The messages of a conversation, up to millions of characters: typing in the query and what else changes in the app leave them alone. */
const Transcript = memo(function Transcript({ messages, terms, target }: { messages: ConvTranscript['messages']; terms: ReturnType<typeof parseTerms>; target: number | null }) {
  const { language } = useI18n();
  return messages.map((m, i) => (
    <div key={i} data-testid="conv-msg" data-state={i === target ? 'target' : undefined} data-msg={i} className={`conv-msg ${m.role} ${i === target ? 'target' : ''}`}>
      <div className="conv-msg-head">
        <Role role={m.role} text={m.text} cut={m.cut} />
        {m.ts > 0 && <span>{new Date(m.ts).toLocaleString(language)}</span>}
      </div>
      {isMachine(m)
        ? <details className="conv-machine" open={i === target}><summary>{machineLine(m.text)}</summary><MessageText message={m} terms={terms} /></details>
        : <MessageText message={m} terms={terms} />}
    </div>
  ));
});

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const dayStart = (value: string) => (value ? new Date(`${value}T00:00:00`).getTime() : undefined);
const dayEnd = (value: string) => (value ? new Date(`${value}T23:59:59.999`).getTime() : undefined);

const FOCUSED_REASON: Record<Exclude<FocusedUse, { ok: true }>['reason'], MessageKey> = {
  none: 'Najpierw zaznacz komórkę w siatce.',
  project: 'Aktywna komórka należy do innego projektu niż ta rozmowa.',
  folder: 'Aktywna komórka pracuje w innym folderze niż ta rozmowa.',
  busy: 'Aktywna komórka jest zajęta (agent pracuje albo czeka na odpowiedź).',
  ssh: 'Aktywna komórka to sesja SSH.',
};

/** What the search showed last (1.1.1): coming back from the export of a result restores it. */
interface SearchView { q: string; cli: 'all' | 'claude' | 'codex'; role: 'all' | 'user' | 'assistant'; project: string; range: Range; from: string; to: string; sel: number }
let lastView: SearchView | null = null;

const NOTHING: ConvSearchResult = { hits: [], total: 0, conversations: 0, projects: [], indexing: null, tookMs: 0 };

export function ConversationSearch({ restore = false }: { restore?: boolean }) {
  const { tr, language } = useI18n();
  const [start] = useState(() => (restore ? lastView : null));
  const s = useStore((st) => st.s);
  const focusedId = useStore((st) => st.ui.focusedCellId);
  const statuses = useStore((st) => st.ui.statuses);
  const [q, setQ] = useState(start?.q ?? '');
  const [cli, setCli] = useState<'all' | 'claude' | 'codex'>(start?.cli ?? 'all');
  const [role, setRole] = useState<'all' | 'user' | 'assistant'>(start?.role ?? 'all');
  const [project, setProject] = useState(start?.project ?? '');
  const [range, setRange] = useState<Range>(start?.range ?? 'any');
  const [from, setFrom] = useState(start?.from ?? '');
  const [to, setTo] = useState(start?.to ?? '');
  /** The last answer, with the filters it was asked with. */
  const [shown, setShown] = useState<{ filters: string; result: ConvSearchResult } | null>(null);
  const [sel, setSel] = useState(start?.sel ?? 0);
  const keepSel = useRef(!!start);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [transcript, setTranscript] = useState<{ file: string; data: ConvTranscript } | null>(null);
  const seq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const previewRef = useRef<HTMLDivElement>(null);
  const [poll, setPoll] = useState(0);

  const query = useMemo<ConvQuery>(() => {
    const out: ConvQuery = { text: q, cli, role };
    if (project) out.project = project;
    if (range === 'custom') {
      const a = dayStart(from), b = dayEnd(to);
      if (a !== undefined) out.from = a;
      if (b !== undefined) out.to = b;
    } else if (range !== 'any') out.from = Date.now() - RANGE_DAYS[range] * DAY;
    return out;
  }, [q, cli, role, project, range, from, to]);

  // The choices beside the words. Their query is no measure: the days of a period are counted from the time of each letter.
  const filters = JSON.stringify([cli, role, project, range, from, to]);
  const result = shown?.result ?? null;
  // What other filters found is no answer to these ones: it is hidden and nothing acts on it. While the words are being typed
  // it stays, so nothing flickers.
  const isWaiting = !!shown && shown.filters !== filters;

  useEffect(() => {
    const id = ++seq.current;
    const timer = window.setTimeout(() => {
      window.mc.conversations.search(query).then((r) => {
        if (seq.current !== id) return; // a newer query replaced this one
        setShown({ filters, result: r });
        // While the index is being built the answer grows: ask again until it is complete.
        if (r.indexing) window.setTimeout(() => { if (seq.current === id) setPoll((n) => n + 1); }, POLL_MS);
      }, (e: unknown) => {
        if (seq.current !== id) return;
        // The results on the screen belong to another search; the projects can still be chosen.
        setShown((old) => ({ filters, result: { ...NOTHING, projects: old?.result.projects ?? [], error: e instanceof Error ? e.message : String(e) } }));
      });
    }, poll ? 0 : DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, poll]);

  useEffect(() => {
    // The first query of a restored view keeps its selection.
    if (keepSel.current) { keepSel.current = false; return; }
    setSel(0); setFocusIndex(null);
  }, [query]);
  useEffect(() => { lastView = { q, cli, role, project, range, from, to, sel }; }, [q, cli, role, project, range, from, to, sel]);

  const hits = result?.hits ?? [];
  const current: ConvHit | undefined = hits[Math.min(sel, hits.length - 1)];
  const terms = useMemo(() => parseTerms(q), [q]);
  // The letter first, its marks a moment later.
  const marked = useDeferredValue(terms);

  // The transcript of the selected conversation, read when the selection rests for a moment.
  useEffect(() => {
    if (!current) { setTranscript(null); return; }
    if (transcript?.file === current.file) return;
    const file = current.file;
    const timer = window.setTimeout(() => {
      void window.mc.conversations.transcript(file).then((data) => setTranscript((t) => (t?.file === file ? t : { file, data })));
    }, 140);
    return () => window.clearTimeout(timer);
  }, [current?.file]);

  const target = focusIndex ?? current?.snippets[0]?.index ?? null;
  useEffect(() => {
    if (!transcript || transcript.file !== current?.file) return;
    const box = previewRef.current;
    if (!box) return;
    const el = target !== null ? box.querySelector<HTMLElement>(`[data-msg="${target}"]`) : null;
    if (el) el.scrollIntoView({ block: 'start' }); else box.scrollTop = 0;
  }, [transcript, target, current?.file]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-hit="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const focused = current ? focusedCellUse(s, { focusedCellId: focusedId, statuses }, current) : null;
  const openCell = current ? openCellOf(s, current) : null;
  const resume = (hit: ConvHit | undefined, where: 'newCell' | 'cell') => { if (hit && !isWaiting) void resumeConversation(hit, where); };

  const onKey = (e: React.KeyboardEvent) => {
    // Keys in the filters (a list box, a date field) and on the buttons stay with them; the query box and the results drive the list.
    const el = e.target as HTMLElement;
    if (el.closest('button') || (el.closest('.conv-toolbar') && !el.classList.contains('conv-query'))) return;
    if (isWaiting) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!hits.length) return;
      setSel((i) => Math.max(0, Math.min(hits.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))));
      setFocusIndex(null);
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      setSel((i) => Math.max(0, Math.min(hits.length - 1, i + (e.key === 'PageDown' ? 8 : -8))));
      setFocusIndex(null);
    } else if (e.key === 'Enter' && current) {
      e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && focused?.ok) resume(current, 'cell');
      else if (!e.ctrlKey && !e.metaKey) resume(current, 'newCell');
    }
  };

  const projects = result?.projects ?? [];
  const projectLabel = (cwd: string) => {
    const known = s.projects.find((p) => normalizeFolder(p.path) === normalizeFolder(cwd));
    return known ? known.name : baseName(cwd);
  };

  const status = (() => {
    if (!result || isWaiting) return tr('Wczytywanie…');
    if (result.error) return tr('Wyszukiwanie nie powiodło się: {error}', { error: result.error });
    const parts = [tr('Rozmowy: {count} z {all}', { count: result.total, all: result.conversations })];
    if (result.indexing) parts.push(tr('Indeksowanie: {done} z {total} plików', { done: result.indexing.done, total: result.indexing.total }));
    if (result.total > hits.length) parts.push(tr('Pokazano najnowsze {count}', { count: hits.length }));
    return parts.join(' · ');
  })();

  return (
    <Dialog open onClose={closeModal} title={tr('Szukaj w rozmowach')} testId="dialog-conversation-search" className="conv-search" onKeyDown={onKey}>
      <div data-testid="conv-toolbar" className="conv-toolbar">
        <Input testId="conv-query" className="conv-query" autoFocus value={q} placeholder={tr('Szukaj słów lub "całej frazy"…')} onChange={setQ}
          role="combobox" aria-label={tr('Szukaj w rozmowach')} aria-expanded={hits.length > 0 && !isWaiting} aria-controls={hits.length ? listId : undefined}
          aria-activedescendant={current && !isWaiting ? `${listId}-${hits.indexOf(current)}` : undefined} />
        <Select className="conv-filter" value={cli} aria-label={tr('Agent')} onChange={(e) => setCli(e.target.value as typeof cli)}>
          <option value="all">{tr('Claude i Codex')}</option>
          <option value="claude">Claude Code</option>
          <option value="codex">Codex</option>
        </Select>
        <Select className="conv-filter" value={role} aria-label={tr('Wiadomości')} onChange={(e) => setRole(e.target.value as typeof role)}>
          <option value="all">{tr('Wszystkie wiadomości')}</option>
          <option value="user">{tr('Tylko moje prompty')}</option>
          <option value="assistant">{tr('Tylko odpowiedzi agenta')}</option>
        </Select>
        <Select className="conv-filter" value={project} aria-label={tr('Projekt')} onChange={(e) => setProject(e.target.value)}>
          <option value="">{tr('Wszystkie projekty')}</option>
          {projects.map((p) => <option key={p.key} value={p.key} title={p.cwd}>{`${projectLabel(p.cwd)} (${p.count})`}</option>)}
        </Select>
        <Select className="conv-filter" value={range} aria-label={tr('Okres')} onChange={(e) => setRange(e.target.value as Range)}>
          <option value="any">{tr('Dowolny czas')}</option>
          <option value="1d">{tr('Ostatnie 24 godziny')}</option>
          <option value="7d">{tr('Ostatnie 7 dni')}</option>
          <option value="30d">{tr('Ostatnie 30 dni')}</option>
          <option value="90d">{tr('Ostatnie 90 dni')}</option>
          <option value="custom">{tr('Zakres dat…')}</option>
        </Select>
        {range === 'custom' && (
          <span className="conv-dates">
            <input type="date" className="ui-input ui-input--md" aria-label={tr('Od dnia')} value={from} onChange={(e) => setFrom(e.target.value)} />
            <span>-</span>
            <input type="date" className="ui-input ui-input--md" aria-label={tr('Do dnia')} value={to} onChange={(e) => setTo(e.target.value)} />
          </span>
        )}
      </div>
      <div className="conv-info">
        <span data-testid="conv-status" role="status">{status}</span>
      </div>
      <div data-testid="conv-search" className="conv-body" inert={isWaiting} data-waiting={isWaiting ? '' : undefined}>
        <div className="conv-results">
          {result && !isWaiting && !hits.length && !result.indexing && !result.error && (
            <EmptyState icon="search" title={result.conversations ? tr('Żadna rozmowa nie pasuje do zapytania.') : tr('Nie znaleziono jeszcze żadnych rozmów Claude Code ani Codex.')} />
          )}
          {hits.length > 0 && <PanelList ref={listRef} id={listId} role="listbox" ariaLabel={tr('Wyniki')} className="conv-list">
            {hits.map((h, i) => (
              <div key={`${h.cli}:${h.id}`} id={`${listId}-${i}`} data-testid={`conv-search-result-${i}`} data-hit={i} role="option" aria-selected={h === current} className="ui-row conv-hit"
                onMouseDown={() => { setSel(i); setFocusIndex(null); }} onDoubleClick={() => resume(h, 'newCell')}>
                <div className="conv-hit-head">
                  <span className="conv-who" title={CLI_NAMES[h.cli]}><ProviderIcon provider={h.cli} size={14} /><span className="sr-only">{CLI_NAMES[h.cli]}</span></span>
                  <span data-testid="conv-title" className="conv-title" title={shownTitle(h.title)}>{shownTitle(h.title) === h.title ? <Marked text={h.title} marks={h.titleMarks} /> : shownTitle(h.title)}</span>
                  <span className="conv-time" title={new Date(h.updatedAt).toLocaleString(language)}>{formatAgo(language, h.updatedAt)}</span>
                </div>
                <div className="conv-hit-meta">
                  <span title={h.cwd}>{projectLabel(h.cwd)}</span>
                  {h.hits > 0 && <span>{tr('Trafienia w wiadomościach: {count}', { count: h.hits })}</span>}
                </div>
                {h.snippets.map((sn) => (
                  <div key={sn.index} className="conv-snippet"
                    onMouseDown={(e) => { e.stopPropagation(); setSel(i); setFocusIndex(sn.index); }}>
                    <Role role={sn.role} text={sn.text} cut={!sn.before && sn.after} />
                    <span className="conv-snippet-text">{sn.before ? '… ' : ''}<Marked text={sn.text} marks={sn.marks} />{sn.after ? ' …' : ''}</span>
                  </div>
                ))}
              </div>
            ))}
          </PanelList>}
        </div>
        <div className="conv-preview">
          {current ? (
            <>
              <div className="conv-preview-head">
                <div className="conv-preview-title" title={shownTitle(current.title)}>{shownTitle(current.title)}</div>
                <div className="conv-preview-meta">
                  <span>{CLI_NAMES[current.cli]}</span>
                  {current.model && <span title={current.model}>{modelNameOf(current.model)}</span>}
                  <span title={current.cwd}>{current.cwd}</span>
                  <span>{tr('Wiadomości: {count}', { count: current.messages })}</span>
                  <span title={new Date(current.startedAt).toLocaleString(language)}>{tr('Rozpoczęta {when}', { when: formatAgo(language, current.startedAt) })}</span>
                </div>
                <div data-testid="conv-actions" className="conv-actions">
                  {openCell ? (
                    <Button testId="conv-resume" size="sm" variant="primary" onClick={() => resume(current, 'newCell')}>{tr('Pokaż otwartą komórkę')}</Button>
                  ) : (
                    <>
                      <Button testId="conv-resume" size="sm" variant="primary" title="Enter" onClick={() => resume(current, 'newCell')}>{tr('Wznów w nowej komórce')}</Button>
                      <Button testId="conv-resume-focused" size="sm" disabled={!focused?.ok} title={focused && !focused.ok ? tr(FOCUSED_REASON[focused.reason]) : `${MOD}+Enter`}
                        onClick={() => resume(current, 'cell')}>{tr('Wznów w aktywnej komórce')}</Button>
                    </>
                  )}
                  <Button testId="conv-copy-id" size="sm" variant="ghost" title={current.id} onClick={() => copySessionId(current)}>{tr('Kopiuj ID')}</Button>
                  <Button testId="conv-export" size="sm" variant="ghost" onClick={() => setUi({ modal: { kind: 'convExport', source: { file: current.file }, back: 'conversations' } })}>{tr('Eksportuj do Markdown…')}</Button>
                </div>
              </div>
              <div data-testid="conv-transcript" className="conv-transcript" ref={previewRef}>
                {transcript?.file !== current.file && <Spinner label={tr('Wczytywanie…')} />}
                {transcript?.file === current.file && !transcript.data.ok && <div className="conv-note">{tr('Nie udało się odczytać tej rozmowy.')}</div>}
                {transcript?.file === current.file && <Transcript messages={transcript.data.messages} terms={marked} target={target} />}
                {transcript?.file === current.file && transcript.data.capped && <div className="conv-note">{tr('Dalsza część rozmowy jest za długa, żeby ją tu pokazać.')}</div>}
              </div>
            </>
          ) : <EmptyState icon="chat" title={tr('Wybierz rozmowę, żeby zobaczyć jej przebieg.')} />}
        </div>
      </div>
      <div className="conv-foot">{tr('↑↓ wybór · Enter wznawia w nowej komórce · {mod}+Enter w aktywnej komórce · Esc zamyka', { mod: MOD })}</div>
    </Dialog>
  );
}
