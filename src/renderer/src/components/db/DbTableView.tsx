// The rows of a table or a view (1.0.0): paged, sorted, filtered, and edited through staged changes that wait for "Zapisz
// zmiany". The rows live in db/tabs.ts and the changes in the draft of the tab, so switching tabs keeps them.
import { useEffect, useMemo, useState } from 'react';
import { DB_LIMITS, isTruncated, type DbSort } from '../../../../shared/db';
import { addInsert, conflictRowIndex, isDeleted, parseStaged, removeInserts, rowKey, rowOriginal, sameKey, setInsertValue, stageCell, stagedCell, stagedCount, toggleDeletes, type DbRowKey, type DbStaged, type DbTabRef } from '../../../../shared/dbTabs';
import { isNumericKind, quoteIdent } from '../../../../shared/dbSql';
import { uid } from '../../../../shared/state';
import { countOf } from '../../../../shared/dbCounts';
import { ensureShared, resultError, useDbStore } from '../../db/dbClient';
import { applyStaged, dialectOf, loadPage, openDdlTab, previewStaged, readOnlyReason, setStaged, stagedOf, tabState, useDbTabs, type TableTabState } from '../../db/tabs';
import { openValue } from '../../db/valueViewer';
import type { FileDocument } from '../../files';
import { useI18n } from '../../i18n';
import { askChoice, toast, useStore } from '../../store';
import { Button, Dialog, Icon, IconButton, SearchField } from '../../ui';
import { FootBar } from '../../ui/FootBar';
import { Problem } from '../../ui/Problem';
import { DbGrid, type GridCell, type GridColumn, type RowState } from './DbGrid';
import { DbLogin } from './DbLogin';
import { DbTabHead } from './DbTabHead';
import { exportItem } from './exportRows';

function SqlPreview({ sql, onClose, onSave }: { sql: string; onClose: () => void; onSave?: () => void }) {
  const { tr } = useI18n();
  return (
    <Dialog open onClose={onClose} title={tr('SQL zmian')} size="lg" testId="dialog-db-preview" footer={<>
      <Button testId="dialog-db-preview-copy" className="db-foot-start" variant="ghost" icon="copy" onClick={() => window.mc.clipboardWrite(sql)}>{tr('Kopiuj')}</Button>
      <Button testId="dialog-db-preview-cancel" autoFocus onClick={onClose}>{tr('Zamknij')}</Button>
      {onSave && <Button testId="dialog-db-preview-save" variant="primary" data-action="preview-save" onClick={onSave}>{tr('Zapisz zmiany')}</Button>}
    </>}>
      <pre data-testid="db-preview-sql" className="db-preview-sql">{sql}</pre>
    </Dialog>
  );
}

/** No connection and no rows of before: one sentence in the middle, and the way to try again. */
function NoConnection({ name, error, onRetry }: { name: string; error: string; onRetry: () => void }) {
  const { tr } = useI18n();
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="db-middle" role="alert" data-testid="db-field-error">
      <Icon name="danger" size={20} className="is-danger" />
      <h2>{tr('Nie udało się połączyć z {name}', { name })}</h2>
      <Button variant="primary" data-action="retry" onClick={onRetry}>{tr('Spróbuj ponownie')}</Button>
      <Button variant="ghost" icon={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>{tr('Szczegóły')}</Button>
      {isOpen && <p className="db-middle__details">{error}</p>}
    </div>
  );
}

export function DbTableView({ doc, tab }: { doc: FileDocument; tab: Extract<DbTabRef, { kind: 'table' }> }) {
  const { tr, language } = useI18n();
  const { id } = doc;
  const st = useDbTabs((s) => s[id] as TableTabState | undefined) ?? tabState<TableTabState>(id, 'table');
  const prompt = useDbStore((s) => Object.values(s.sessions).find((x) => x.connectionId === tab.connectionId && s.prompts[x.id] && !x.test)?.id ?? null);
  const staged: DbStaged = useMemo(() => parseStaged(doc.text), [doc.text]);
  const [filter, setFilter] = useState(st.filter);
  const [preview, setPreview] = useState<{ sql: string; staged: string } | null>(null);
  const sessionReadOnly = useDbStore((s) => (st.sessionId ? s.sessions[st.sessionId]?.readOnly : undefined));
  const connectionName = useStore((s) => s.s.dbConnections.find((c) => c.id === tab.connectionId)?.name ?? '?');
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [reveal, setReveal] = useState<{ row: number; seq: number } | null>(null);
  useEffect(() => { if (!st.columns.length && !st.loading && !st.error) void loadPage(id); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const readOnly = readOnlyReason(tab, st.info, sessionReadOnly);
  const locked = !!readOnly || st.saving;
  const info = st.info;
  const keyCols = info?.editKey ?? null;
  const columns: GridColumn[] = useMemo(() => (st.columns.length ? st.columns : (info?.columns ?? []).map((c) => ({ name: c.name, typeName: c.typeName, kind: c.kind, typeOid: c.typeOid })))
    .map((c) => ({ name: c.name, typeName: c.typeName, kind: c.kind, key: !!keyCols?.includes(c.name) })), [st.columns, info, keyCols]);
  const fixed = useMemo(() => new Set((info?.columns ?? []).filter((c) => c.generated || c.identity).map((c) => c.name)), [info]);
  const generated = useMemo(() => new Set((info?.columns ?? []).filter((c) => c.generated).map((c) => c.name)), [info]);
  const keys = useMemo(() => st.rows.map((row) => rowKey(row, st.columns, keyCols)), [st.rows, st.columns, keyCols]);
  const rowCount = st.rows.length + staged.inserts.length;
  const insertAt = (r: number) => staged.inserts[r - st.rows.length];

  const cell = (r: number, c: number): GridCell => {
    const name = columns[c].name;
    if (r >= st.rows.length) { const ins = insertAt(r); return { value: ins && Object.hasOwn(ins.values, name) ? ins.values[name] : undefined, changed: !!ins && Object.hasOwn(ins.values, name) }; }
    const key = keys[r];
    const s = key ? stagedCell(staged, key, name) : null;
    return s ? { value: s.value, changed: true } : { value: st.rows[r][c] ?? null };
  };
  const conflictRow = conflictRowIndex(st.conflict, keys, staged, st.rows.length);
  const rowState = (r: number): RowState => {
    if (r === conflictRow) return 'conflict';
    if (r >= st.rows.length) return 'inserted';
    const key = keys[r];
    if (!key) return null;
    return isDeleted(staged, key) ? 'deleted' : staged.updates.some((u) => sameKey(u.key, key)) ? 'changed' : null;
  };
  useEffect(() => { if (conflictRow !== null) setReveal((v) => ({ row: conflictRow, seq: (v?.seq ?? 0) + 1 })); }, [st.conflict]); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = (r: number, c: number) => {
    if (locked) return false;
    const name = columns[c].name;
    if (r >= st.rows.length) return !generated.has(name);
    return !!keys[r] && !fixed.has(name) && !isDeleted(staged, keys[r]!);
  };
  const onEdit = (r: number, c: number, value: string | null) => {
    const name = columns[c].name;
    if (r >= st.rows.length) { setStaged(id, setInsertValue(staged, insertAt(r).id, name, value)); return; }
    const key = keys[r];
    if (!key) return;
    const original = st.rows[r][c];
    setStaged(id, stageCell(staged, key, name, value, original === null ? null : isTruncated(original) ? undefined : original));
  };
  const showValue = (r: number, c: number, isByKey?: boolean) => {
    const col = columns[c];
    const value = cell(r, c).value;
    const key = r < st.rows.length ? keys[r] : null;
    // The edit is staged in the table as it is when it is applied: rows may have been edited, added or read again by then.
    const original = key ? st.rows[r][c] : null;
    const insertId = r >= st.rows.length ? insertAt(r)?.id : undefined;
    const apply = (next: string | null): string | null => {
      const now = tabState<TableTabState>(id, 'table');
      // What is staged into a row that is being saved goes with what was sent.
      if (now.saving) return tr('Trwa zapisywanie zmian. Spróbuj za chwilę.');
      const waiting = stagedOf(id);
      if (insertId !== undefined ? !waiting.inserts.some((row) => row.id === insertId) : !key || isDeleted(waiting, key)) return tr('Tego wiersza nie ma już wśród zmian: został zapisany albo usunięty. Skopiuj tekst, jeśli go potrzebujesz.');
      if (insertId !== undefined) { setStaged(id, setInsertValue(waiting, insertId, col.name, next)); return null; }
      // The value in the table may be another one since a save.
      const at = now.rows.find((row) => { const other = rowKey(row, now.columns, now.info?.editKey ?? null); return other !== null && sameKey(other, key!); });
      const known = at ? at[now.columns.findIndex((x) => x.name === col.name)] ?? null : original;
      setStaged(id, stageCell(waiting, key!, col.name, next, known === null ? null : isTruncated(known) ? undefined : known));
      return null;
    };
    void openValue(id, {
      title: col.name, kind: col.kind, typeName: col.typeName, value,
      ...(key && value !== undefined && value !== null && isTruncated(value) ? {
        load: async () => {
          // The session of now: the one the page came from may have ended.
          const session = await ensureShared(tab.connectionId, tab.database);
          if (!session.ok) return { ok: false as const, error: session.error };
          const res = await window.mc.db.pg.cellValue(session.sessionId, { schema: tab.schema, table: tab.table, key, column: col.name });
          return res.ok ? { ok: true as const, value: res.value } : { ok: false as const, error: resultError(res, tab.connectionId) };
        },
      } : {}),
      ...(canEdit(r, c) ? { onApply: apply } : {}),
    }, { isByKey });
  };
  const changeSort = (column: string, add: boolean) => {
    const cur = st.sort.find((s) => s.column === column);
    const next: DbSort | null = !cur ? { column, desc: false } : !cur.desc ? { column, desc: true } : null;
    const others = add ? st.sort.filter((s) => s.column !== column) : [];
    void loadPage(id, { sort: next ? [...others, next] : others, offset: 0 });
  };
  const keysOf = (rows: number[]): Array<{ key: DbRowKey; original: Record<string, string | null> }> => rows.filter((r) => r < st.rows.length && keys[r])
    .map((r) => ({ key: keys[r]!, original: rowOriginal(st.rows[r], st.columns) }));
  const deleteRows = (rows: number[]) => {
    if (locked) return;
    const inserts = rows.filter((r) => r >= st.rows.length).map((r) => insertAt(r)?.id).filter(Boolean) as string[];
    setStaged(id, toggleDeletes(removeInserts(staged, inserts), keysOf(rows)));
  };
  const duplicateRows = (rows: number[]) => {
    if (locked) return;
    let next = staged;
    for (const r of rows) {
      const values: Record<string, string | null> = {};
      columns.forEach((col, c) => {
        const ci = info?.columns.find((x) => x.name === col.name);
        // Generated and identity columns, and key columns with a default (serial ids), are left to the server.
        if (fixed.has(col.name) || (col.key && ci?.default !== null && ci?.default !== undefined)) return;
        const v = cell(r, c).value;
        if (v === undefined || (v !== null && isTruncated(v))) return;
        values[col.name] = v;
      });
      next = addInsert(next, uid(), values);
    }
    setStaged(id, next);
  };
  const addRow = () => { setStaged(id, addInsert(staged, uid())); setReveal((r) => ({ row: rowCount, seq: (r?.seq ?? 0) + 1 })); };
  const showSql = async () => {
    const r = await previewStaged(id);
    if (r.ok) setPreview({ sql: r.sql, staged: r.staged }); else toast(r.error, 'error');
  };
  const discard = async () => {
    const choice = await askChoice(tr('Cofnąć zmiany?'), tr('Zmiany czekające na zapis: {count}.', { count: stagedCount(staged) }), [{ label: tr('Cofnij zmiany'), value: 'discard', danger: true }]);
    if (choice === 'discard') setStaged(id, { updates: [], inserts: [], deletes: [] });
  };
  // An example that works in this table: a number that is no key says something about the row.
  const example = useMemo(() => {
    const column = [...columns].sort((a, b) => Number(a.key) - Number(b.key)).find((c) => isNumericKind(c.kind));
    if (!column) return null;
    return `${/^[a-z_][a-z0-9_]*$/.test(column.name) ? column.name : quoteIdent(column.name, dialectOf(tab.connectionId))} > 100`;
  }, [columns, tab.connectionId]);
  const applyFilter = (text: string) => { setFilter(text); void loadPage(id, { filter: text, offset: 0 }); };

  const pending = stagedCount(staged);
  const nf = new Intl.NumberFormat(language);
  const range = { from: nf.format(st.rowsOffset + 1), to: nf.format(st.rowsOffset + st.rows.length) };
  const isPaged = st.rowsOffset > 0 || st.hasMore;
  // The estimate of the server is of the whole table, and it may be older than the rows on the screen.
  const estimate = !st.filter && info?.rowEstimate != null && info.rowEstimate > st.rowsOffset + st.rows.length ? info.rowEstimate : null;
  const rowsText = !st.rows.length ? null : !isPaged ? countOf({ tr, language }, 'rows', st.rows.length)
    : !st.hasMore ? tr('{from}-{to} z {count}', { ...range, count: range.to })
      : estimate !== null ? tr('{from}-{to} z około {count}', { ...range, count: nf.format(Math.round(estimate)) }) : `${range.from}-${range.to}`;
  const pager = isPaged && <>
    <IconButton size="sm" icon="chevron-left" label={tr('Poprzednia strona')} disabled={st.rowsOffset === 0 || st.loading} data-action="prev-page" onClick={() => void loadPage(id, { offset: Math.max(0, st.rowsOffset - st.pageSize) })} />
    <IconButton size="sm" icon="chevron-right" label={tr('Następna strona')} disabled={!st.hasMore || st.loading} data-action="next-page" onClick={() => void loadPage(id, { offset: st.rowsOffset + st.pageSize })} />
  </>;
  const isOffline = !!st.error && !!st.offline && !st.rows.length;

  return (
    <section data-testid={`db-tab-${id}`} data-kind="table" className="db-tab" aria-label={doc.name}
      onKeyDown={(e) => { if (e.key === 'F5') { e.preventDefault(); void loadPage(id); } }}>
      <DbTabHead
        tab={tab} name={doc.name} sessionId={st.sessionId} readOnly={readOnly} readAt={st.readAt} timeMs={st.timeMs}
        filter={isOffline ? undefined : {
          label: tr('Filtr'), isSet: st.filter !== '',
          field: <SearchField data-testid="db-field-where" className="db-where" value={filter} placeholder={example ? tr('Filtr: {example}', { example }) : tr('Filtr')} aria-label={tr('Filtr')} maxLength={DB_LIMITS.filter}
            title={tr('Warunek działa w transakcji tylko do odczytu, ale nie jest piaskownicą: wpisuj tylko warunki, którym ufasz.')}
            onChange={setFilter} onClear={() => { if (st.filter) applyFilter(''); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyFilter(filter); } }} />,
        }}
        action={readOnly || isOffline ? undefined : { id: 'add-row', label: tr('Wiersz'), title: tr('Dodaj wiersz'), icon: 'plus', disabled: st.saving || !columns.length, onClick: addRow }}
        more={[
          { id: 'refresh', label: tr('Odśwież'), shortcut: 'F5', onSelect: () => void loadPage(id) },
          { id: 'page-size', label: tr('Wierszy na stronę'), submenu: DB_LIMITS.pageSizes.map((n) => ({ id: `page-size-${n}`, label: String(n), checked: st.pageSize === n, onSelect: () => void loadPage(id, { pageSize: n, offset: 0 }) })) },
          exportItem(tab.table, columns, st.rows),
          { id: 'show-ddl', label: tr('Pokaż DDL'), onSelect: () => openDdlTab(tab.connectionId, tab.database, tab.schema, tab.table, tab.objectKind) },
        ]}
      />
      {prompt && <div className="db-tab-login"><DbLogin sessionId={prompt} /></div>}
      {st.error && !isOffline && (
        <Problem testId="db-field-error" className="db-problem" action={st.isFilterWrong
          ? { label: tr('Wyczyść filtr'), onClick: () => applyFilter('') }
          : { label: st.conflict ? tr('Odśwież') : tr('Spróbuj ponownie'), onClick: () => void loadPage(id) }}>{st.error}</Problem>
      )}
      <div className="db-tab-body">
        {isOffline ? <NoConnection name={connectionName} error={st.error!} onRetry={() => void loadPage(id)} /> : (
          <DbGrid label={doc.name} columns={columns} rowCount={rowCount} cell={cell} rowState={rowState} firstNumber={st.rowsOffset + 1} sort={st.sort}
            onSort={changeSort} canEdit={canEdit} onEdit={onEdit} onOpenValue={showValue} onDeleteKey={locked ? undefined : deleteRows}
            resetKey={st.loads} widths={widths} onWidths={setWidths} isReading={st.loading} reveal={reveal}
            empty={st.error || !columns.length ? null : <div className="db-middle">
              <h2>{st.filter ? tr('Nic nie pasuje') : tr('Tabela jest pusta')}</h2>
              {st.filter ? <Button onClick={() => applyFilter('')}>{tr('Wyczyść filtr')}</Button> : !locked && <Button onClick={addRow}>{tr('Dodaj wiersz')}</Button>}
            </div>}
            menuItems={(rows) => locked ? [] : [
              { id: 'duplicate-rows', label: tr(rows.length > 1 ? 'Duplikuj wiersze' : 'Duplikuj wiersz'), onSelect: () => duplicateRows(rows) },
              { id: 'delete-rows', label: rows.every((r) => rowState(r) === 'deleted') ? tr(rows.length > 1 ? 'Przywróć wiersze' : 'Przywróć wiersz') : tr(rows.length > 1 ? 'Usuń wiersze' : 'Usuń wiersz'), danger: true, onSelect: () => deleteRows(rows) },
            ]} />
        )}
      </div>
      {pending > 0 ? (
        <FootBar tall testId="db-save-bar" count={<span data-testid="db-field-pending">{countOf({ tr, language }, 'changes', pending)}</span>}>
          {pager}
          <Button variant="ghost" data-action="show-sql" onClick={() => void showSql()}>{tr('Pokaż SQL')}</Button>
          <Button variant="ghost" data-action="discard" disabled={st.saving} onClick={() => void discard()}>{tr('Cofnij zmiany')}</Button>
          <Button variant="primary" data-action="save" loading={st.saving} disabled={!!readOnly} onClick={() => void applyStaged(id)}>{tr('Zapisz zmiany')}</Button>
        </FootBar>
      ) : !isOffline && (
        <FootBar testId="db-foot" count={st.loading && !st.rows.length ? tr('Wczytywanie…') : <>
          <span data-testid="db-field-pageinfo">{rowsText}</span>
          {st.notice && <span role="status" data-testid="db-notice">{rowsText && ' · '}{st.notice}</span>}
        </>}>{pager}</FootBar>
      )}
      {preview !== null && <SqlPreview sql={preview.sql} onClose={() => setPreview(null)}
        onSave={readOnly || st.saving ? undefined : () => { const expect = preview.staged; setPreview(null); void applyStaged(id, expect); }} />}
    </section>
  );
}
