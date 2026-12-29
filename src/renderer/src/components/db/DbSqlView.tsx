// A SQL editor (1.0.0) with what its statements returned. The editor has the whole work until something ran. One button runs
// the statement under the cursor or the selection and, while it works, stops it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { SQLNamespace } from '@codemirror/lang-sql';
import { errorSpan, splitSql, statementAt } from '../../../../shared/dbSql';
import { txEnding, type DbTabRef } from '../../../../shared/dbTabs';
import { countOf } from '../../../../shared/dbCounts';
import { useDbStore } from '../../db/dbClient';
import { cancelSql, connectionOf, dialectOf, loadMore, runSql, setManual, sqlTransaction, tabState, useDbTabs, type SqlResult, type SqlTabState } from '../../db/tabs';
import { dropStaleValue, openValue } from '../../db/valueViewer';
import { editFile, type FileDocument } from '../../files';
import { useI18n } from '../../i18n';
import { HistorySlot } from '../../shell/DetailSlot';
import { isTabShown, toggleRightTab, useFrame } from '../../shell/rightPanelStore';
import { askChoice } from '../../store';
import { Badge, Button, WindowTabs } from '../../ui';
import { FootBar } from '../../ui/FootBar';
import { Problem } from '../../ui/Problem';
import { DbGrid, type GridCell, type GridColumn } from './DbGrid';
import { DbLogin } from './DbLogin';
import { DbTabHead } from './DbTabHead';
import { exportItem } from './exportRows';
import { SqlEditor, type SqlEditorApi, type SqlEditorDialect, type SqlRunRequest } from './SqlEditor';
import { SqlHistoryPanel } from './SqlHistoryPanel';

/** A result by its run: the object is a new one with every row that comes. */
const resultSource = (queryId: string | null, { index }: SqlResult): string => `${queryId}:${index}`;
const columnsOf = (result: SqlResult): GridColumn[] => (result.columns ?? []).map((c) => ({ name: c.name, typeName: c.typeName, kind: c.kind }));
/** The smallest and the largest share of the editor above its results. */
const SPLIT = { min: 0.15, max: 0.85, step: 0.05 } as const;
/** A press this soon after a run has ended was still meant for "Anuluj". */
const LATE_PRESS_MS = 500;
const clampSplit = (share: number): number => Math.max(SPLIT.min, Math.min(SPLIT.max, share));

export function DbSqlView({ doc, tab }: { doc: FileDocument; tab: Extract<DbTabRef, { kind: 'sql' }> }) {
  const { tr, language } = useI18n();
  const { id } = doc;
  const st = useDbTabs((s) => s[id] as SqlTabState | undefined) ?? tabState<SqlTabState>(id, 'sql');
  const session = useDbStore((s) => (st.sessionId ? s.sessions[st.sessionId] : undefined));
  const prompt = useDbStore((s) => { const own = s.tabSessions[id]; return own && s.prompts[own] ? own : null; });
  const tx = session?.tx ?? 'idle';
  const api = useRef<SqlEditorApi | null>(null);
  const loads = useDbStore((s) => s.loads);
  const schema = useMemo<SQLNamespace | undefined>(() => {
    const ns: Record<string, Record<string, string[]>> = {};
    for (const [key, load] of Object.entries(loads)) {
      const k = JSON.parse(key) as string[];
      if (k[0] !== 'objects' || k[1] !== tab.connectionId || k[2] !== tab.database || load.status !== 'ready') continue;
      ns[k[3]] = Object.fromEntries((load.value as Array<{ name: string }>).map((o) => [o.name, []]));
    }
    return Object.keys(ns).length ? ns : undefined;
  }, [loads, tab.connectionId, tab.database]);
  const [split, setSplit] = useState(0.5);
  const body = useRef<HTMLDivElement>(null);

  const isBusy = st.running || st.connecting;
  const endedAt = useRef(0);
  useLayoutEffect(() => { if (isBusy) return () => { endedAt.current = Date.now(); }; }, [isBusy]);
  /** "Uruchom" and "Anuluj" are one button: a press on the one must never do the other. */
  const pressRun = (e: MouseEvent) => {
    if (e.detail > 1 || Date.now() - endedAt.current < LATE_PRESS_MS || !api.current) return;
    run(api.current.request('auto'));
  };
  const run = (req: SqlRunRequest) => {
    if (req.kind === 'script') { void runSql(id, req.text, 0); return; }
    if (req.to > req.from) { void runSql(id, req.text.slice(req.from, req.to), req.from); return; }
    const span = statementAt(req.text, req.cursor, dialectOf(tab.connectionId));
    if (!span) return;
    api.current?.select(span.start, span.end);
    void runSql(id, span.text, span.start);
  };
  /** Where the server found the error, in the text of the editor. */
  const errorAt = (r: SqlResult): number | null => (r.position ? Math.min(st.runOffset + r.start + r.position - 1, st.runOffset + r.end) : null);
  const showError = (r: SqlResult) => {
    const at = errorAt(r);
    if (at === null) return;
    // The word the server names (MySQL's "near '...'", SQLite's 'near "..."', Postgres's position) is underlined, within the statement.
    const span = errorSpan(doc.text, at);
    api.current?.markError(Math.max(span.from, st.runOffset + r.start), Math.max(Math.min(span.to, st.runOffset + r.end), Math.max(span.from, st.runOffset + r.start) + 1));
  };
  useEffect(() => { const err = st.results.find((r) => r.error && r.position); if (err && !st.running) showError(err); }, [st.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const overrideRun = async () => {
    // Nothing of the refused run ran (read-only is checked before the first statement): the whole run goes again, shown here.
    const statements = splitSql(st.runText, dialectOf(tab.connectionId));
    const listed = statements.slice(0, 8).map((s, i) => `${i + 1}. ${s.text.replace(/\s+/g, ' ').slice(0, 160)}`);
    const more = statements.length > listed.length ? `\n${tr('…i jeszcze {count}', { count: statements.length - listed.length })}` : '';
    const text = `${tr('To połączenie jest tylko do odczytu. Ten jeden raz zapytanie może zmienić dane.')}\n\n${tr('Instrukcje do uruchomienia: {count}', { count: statements.length })}\n${listed.join('\n')}${more}`;
    const choice = await askChoice(tr('Uruchomić z zapisem?'), text, [{ label: tr('Uruchom z zapisem'), value: 'run', danger: true }]);
    if (choice === 'run') void runSql(id, st.runText, st.runOffset, { readWrite: true });
  };
  const isManual = st.isManual === true;
  const toggleManual = async () => {
    const ending = isManual ? txEnding(tx) : null;
    if (ending !== 'ask') {
      setManual(id, !isManual);
      if (ending) void sqlTransaction(id, ending);
      return;
    }
    const choice = await askChoice(tr('Zakończyć transakcję?'), tr('Zatwierdź zmiany (COMMIT) albo je wycofaj (ROLLBACK).'), [
      { label: tr('Zatwierdź zmiany'), value: 'commit', primary: true },
      { label: tr('Wycofaj'), value: 'rollback', danger: true },
    ]);
    if (choice !== 'commit' && choice !== 'rollback') return;
    setManual(id, false);
    void sqlTransaction(id, choice);
  };
  const isHistoryOpen = useFrame((frame) => isTabShown(frame, 'history'));
  useEffect(() => dropStaleValue(id, st.results.map((r) => resultSource(st.queryId, r))), [id, st.queryId, st.results]);
  /** History: a click puts the statement at the cursor; a double click puts it there and runs it. */
  const insertHistory = (sql: string, isRun: boolean) => {
    const e = api.current;
    if (!e) return;
    // A double click: its first click already put the statement there (it is selected), so it runs from there.
    const cur = e.request('auto');
    const at = isRun && cur.text.slice(cur.from, cur.to) === sql ? { from: cur.from } : e.insert(sql);
    if (isRun && !st.running) void runSql(id, sql, at.from);
  };
  const connection = connectionOf(tab);
  const dialect: SqlEditorDialect = connection?.kind === 'mysql' ? (connection.flavor === 'mariadb' ? 'mariadb' : 'mysql') : connection?.kind === 'sqlite' ? 'sqlite' : 'postgres';
  const dragSplit = (e: MouseEvent) => {
    e.preventDefault();
    const box = body.current!.getBoundingClientRect();
    const move = (ev: globalThis.MouseEvent) => setSplit(clampSplit((ev.clientY - box.top) / box.height));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const splitByKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    setSplit((now) => clampSplit(now + (e.key === 'ArrowUp' ? -SPLIT.step : SPLIT.step)));
  };

  // What the run says besides rows is a list of its own, once there is more than the one answer to show.
  const hasMessages = st.notices.length > 0 || st.cancelled || st.results.some((r) => r.error || !r.columns);
  const isTabbed = st.results.length > 1 || (st.results.length === 1 && (st.notices.length > 0 || (st.cancelled && !st.results[0].error)));
  const shown = isTabbed && st.shown === 'messages' ? null : st.results.find((r) => r.index === st.shown) ?? st.results[0] ?? null;
  const showResult = (key: string) => {
    const result = st.results.find((r) => String(r.index) === key);
    useDbTabs.setState((s) => ({ ...s, [id]: { ...(s[id] as SqlTabState), shown: result ? result.index : 'messages' } }));
    if (result?.error) showError(result);
  };
  const outcome = (r: SqlResult): string => [r.command, r.rowCount !== null && countOf({ tr, language }, 'rows', r.rowCount)].filter(Boolean).join(' · ');
  const failure = (r: SqlResult): ReactNode => {
    // What the user did is no error.
    if (r.stopped) return <div key={r.index} data-testid="db-msg" data-state="notice" className="db-msg">{r.error}</div>;
    const at = errorAt(r);
    const before = at === null ? null : doc.text.slice(0, at).split('\n');
    return (
      <Problem key={r.index} testId="db-result-error" action={r.readOnly ? { id: 'run-writing', label: tr('Uruchom z zapisem (jednorazowo)'), onClick: () => void overrideRun() } : undefined}>
        {r.error}
        {before && <span className="db-error-place">{tr('Wiersz {line}, znak {column}', { line: before.length, column: before[before.length - 1].length + 1 })}</span>}
      </Problem>
    );
  };

  const hasRun = st.queryId !== null;
  const count = [
    tx === 'failed' ? tr('Transakcja przerwana') : tx !== 'idle' && tr('Transakcja otwarta'),
    st.connecting ? tr('Łączenie…') : st.running ? tr('Wykonywanie…') : st.cancelled ? tr('Zapytanie anulowano') : null,
    !st.running && shown?.columns && !shown.error && countOf({ tr, language }, 'rows', shown.rows.length, shown.hasMore && !shown.closed),
    !st.running && st.timeMs !== null && `${shown?.timeMs ?? st.timeMs} ms`,
  ].filter(Boolean);
  const limit = !shown || st.running ? null
    : shown.capped ? tr('Więcej wierszy nie mieści się w tym widoku')
      : shown.truncated ? tr('Dalsze wiersze pominięto')
        : shown.hasMore && shown.closed ? tr('Uruchom ponownie, aby wczytać więcej') : null;
  const canLoadMore = !!shown?.columns && shown.hasMore && !shown.closed && !shown.capped;

  return (
    <section data-testid={`db-tab-${id}`} data-kind="sql" className="db-tab" aria-label={doc.name}>
      <DbTabHead
        tab={tab} name={doc.name} sessionId={st.sessionId} timeMs={st.timeMs}
        action={isBusy
          // The second click of a double one is no "Anuluj".
          ? { id: 'cancel', label: tr('Anuluj'), icon: 'stop', primary: true, disabled: st.connecting, onClick: (e) => { if (e.detail < 2) void cancelSql(id); } }
          : { id: 'run', label: tr('Uruchom'), icon: 'play', primary: true, title: tr('Uruchom instrukcję pod kursorem lub zaznaczenie (Ctrl+Enter)'), onClick: pressRun }}
        more={[
          { id: 'run-script', label: tr('Uruchom cały skrypt'), shortcut: 'Ctrl+Shift+Enter', disabled: st.running, onSelect: () => { if (api.current) run(api.current.request('script')); } },
          { id: 'txmode', label: tr('Zapisuj dopiero po zatwierdzeniu'), checked: isManual, disabled: st.running, onSelect: () => void toggleManual() },
          { id: 'history', label: tr('Historia'), checked: isHistoryOpen, onSelect: () => toggleRightTab('history') },
          ...(shown?.columns ? [exportItem(doc.name, columnsOf(shown), shown.rows)] : []),
        ]}
      />
      {prompt && <div className="db-tab-login"><DbLogin sessionId={prompt} /></div>}
      {st.error && <Problem testId="db-field-error" className="db-problem">{st.error}</Problem>}
      <div className="db-sql-body" ref={body}>
        <div className="db-sql-top" style={hasRun ? { flex: `0 0 ${split * 100}%` } : undefined}>
          <SqlEditor text={doc.text} label={doc.name} schema={schema} dialect={dialect} onApi={(a) => { api.current = a; }} onChange={(text) => editFile(id, text)} onRun={run} />
        </div>
        {hasRun && <>
          <div className="db-split" role="separator" aria-orientation="horizontal" aria-label={tr('Wyniki')} tabIndex={0}
            aria-valuemin={SPLIT.min * 100} aria-valuemax={SPLIT.max * 100} aria-valuenow={Math.round(split * 100)} onMouseDown={dragSplit} onKeyDown={splitByKey} />
          <div className="db-results" data-testid="db-results">
            {isTabbed && (
              // A click on the shown result of a failed statement marks its error in the editor again.
              <div className="db-result-tabs" onClick={(e) => { if (shown?.error && (e.target as HTMLElement).closest('[role=tab][aria-selected=true]')) showError(shown); }}>
                <WindowTabs ariaLabel={tr('Wyniki')} value={shown ? String(shown.index) : 'messages'} onChange={showResult} tabs={[
                  ...st.results.map((r, i) => ({
                    id: String(r.index), label: tr('Wynik {n}', { n: i + 1 }), testId: 'db-result-tab',
                    badge: r.error && !r.stopped ? <Badge tone="danger">{tr('błąd')}</Badge> : r.set ? <span className="db-meta" title={tr('Kolejny zestaw wyników tej samej instrukcji')}>#{r.set}</span> : undefined,
                  })),
                  ...(hasMessages ? [{ id: 'messages', label: tr('Wiadomości'), testId: 'db-result-tab' }] : []),
                ]} />
              </div>
            )}
            {!shown ? (
              <div className="db-messages" data-testid="db-field-messages">
                {st.results.map((r, i) => (r.error ? failure(r) : (
                  <div key={r.index} data-testid="db-msg" className="db-msg">
                    <span className="db-msg-n">{i + 1}</span>
                    <span className="db-msg-sql">{r.set ? `#${r.set} ` : ''}{st.runText.slice(r.start, r.end).replace(/\s+/g, ' ').slice(0, 160)}</span>
                    <span className="db-msg-res">{[outcome(r), r.timeMs !== null && `${r.timeMs} ms`].filter(Boolean).join(' · ')}</span>
                  </div>
                )))}
                {st.notices.map((notice, i) => <div key={`n${i}`} data-testid="db-msg" data-state="notice" className="db-msg">{notice}</div>)}
              </div>
            ) : shown.error ? <div className="db-messages">{failure(shown)}</div>
              : shown.columns ? <ResultGrid key={resultSource(st.queryId, shown)} id={id} source={resultSource(st.queryId, shown)} result={shown} name={doc.name} />
                : <div className="db-messages"><div data-testid="db-field-affected" className="db-msg">{outcome(shown)}</div></div>}
          </div>
        </>}
      </div>
      {(count.length > 0 || limit) && (
        <FootBar testId="db-foot" count={<>
          <span data-testid={tx === 'idle' ? undefined : 'db-field-tx'} data-state={tx}><span data-testid="db-field-result-rows">{count.join(' · ')}</span></span>
          {limit && <span data-testid="db-field-limit">{count.length > 0 && ' · '}{limit}</span>}
        </>}>
          {canLoadMore && !st.running && <Button variant="ghost" size="sm" data-action="load-more" loading={shown.loadingMore} onClick={() => void loadMore(id, shown.index)}>{tr('Wczytaj więcej')}</Button>}
          {tx !== 'idle' && <>
            <Button variant="ghost" size="sm" title="ROLLBACK" data-action="rollback" disabled={st.running} onClick={() => void sqlTransaction(id, 'rollback')}>{tr('Wycofaj')}</Button>
            {tx !== 'failed' && <Button size="sm" title="COMMIT" data-action="commit" disabled={st.running} onClick={() => void sqlTransaction(id, 'commit')}>{tr('Zatwierdź zmiany')}</Button>}
          </>}
        </FootBar>
      )}
      <HistorySlot><SqlHistoryPanel connectionId={tab.connectionId} onInsert={(sql) => insertHistory(sql, false)} onRun={(sql) => insertHistory(sql, true)} /></HistorySlot>
    </section>
  );
}

function ResultGrid({ id, source, result, name }: { id: string; source: string; result: SqlResult; name: string }) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const columns = columnsOf(result);
  const cell = (r: number, c: number): GridCell => ({ value: result.rows[r]?.[c] ?? null });
  return (
    <div data-testid="db-result" className="db-tab-body">
      <DbGrid label={name} columns={columns} rowCount={result.rows.length} cell={cell} widths={widths} onWidths={setWidths}
        onOpenValue={(r, c, isByKey) => void openValue(id, { title: columns[c].name, kind: columns[c].kind, typeName: columns[c].typeName, value: result.rows[r][c] }, { source, isByKey })} />
    </div>
  );
}
