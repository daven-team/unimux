// The keys of one DB of a Redis (1.0.0): SCAN with a pattern and a type (never KEYS), page by page ("load more" for millions of
// keys), as a tree of folders between the ":"; a search shows its keys flat. Several keys are chosen with Ctrl and Shift and
// deleted together; delete by pattern counts first, then asks with the count, and can be stopped. The value of a key is a
// detail of the right panel. Keyboard: arrows move and open, Left and Right fold, Enter goes into the value, Space chooses,
// Delete asks.
import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { create } from 'zustand';
import { countOf } from '../../../../shared/dbCounts';
import { isBinaryData, REDIS_EDITABLE_TYPES, redisDataDisplay, redisDataKey, type RedisData, type RedisEditableType, type RedisKeyInfo, type RedisNewValue } from '../../../../shared/dbRedis';
import { afterPatternCount, afterPatternDelete, folderPattern, formatBytes, formatTtl, mergeKeys, parseTtlInput, REDIS_KEY_SEPARATOR, redisKeyRows, scanPattern, validScore, type RedisKeyRow } from '../../../../shared/redisView';
import { noteRedisDbs } from '../../db/dbClient';
import { useI18n } from '../../i18n';
import { onCarryTab, onForgetTab, refOf, resultText, whereText, withTab } from '../../redis/redisClient';
import { DetailSlot } from '../../shell/DetailSlot';
import { fileKey, hasRoomBeside, raiseRight } from '../../shell/rightPanelStore';
import { askChoice, toast } from '../../store';
import { openMenu } from '../../ui/ContextMenu';
import { Button, Field, Input, SearchField, SegmentedControl, Textarea } from '../../ui';
import { FootBar } from '../../ui/FootBar';
import { Problem } from '../../ui/Problem';
import { TreeRow } from '../../ui/TreeRow';
import { RedisDialog, useOffline, VirtualList } from './common';
import { RedisHead } from './RedisHead';
import { RedisValuePanel } from './RedisValuePanel';
import type { RedisViewProps } from './RedisTabView';

interface BrowserState {
  pattern: string;
  /** The search text of the loaded keys (the field may hold an edit not applied yet). */
  applied: string;
  type: string;
  keys: RedisKeyInfo[];
  /** null: nothing loaded yet; '0': the scan is complete. */
  cursor: string | null;
  loading: boolean;
  error: string | null;
  open: string[];
  /** The keys chosen to be deleted together. */
  selected: string[];
  /** Where a choice with Shift starts. */
  anchor: string | null;
  /** The key whose value shows. */
  current: RedisKeyInfo | null;
  /** The row the keyboard is on (a folder or a key), by row id. */
  active: string | null;
}

const fresh = (): BrowserState => ({ pattern: '', applied: '', type: '', keys: [], cursor: null, loading: false, error: null, open: [], selected: [], anchor: null, current: null, active: null });
/** Per tab (the view unmounts when another tab is in front; what was loaded stays until the tab closes). */
const useBrowsers = create<Record<string, BrowserState>>(() => ({}));
const getB = (tabId: string): BrowserState => useBrowsers.getState()[tabId] ?? fresh();
const patchB = (tabId: string, patch: Partial<BrowserState> | ((b: BrowserState) => Partial<BrowserState>)) =>
  useBrowsers.setState((st) => { const b = st[tabId] ?? fresh(); return { [tabId]: { ...b, ...(typeof patch === 'function' ? patch(b) : patch) } }; });
onForgetTab((tabId) => { loadTokens.delete(tabId); useBrowsers.setState((st) => { const next = { ...st }; delete next[tabId]; return next; }, true); });
// 1.0.8: what the browser loaded and had open goes along when the tab moves to another window.
onCarryTab('keys', {
  take: (tabId) => useBrowsers.getState()[tabId],
  give: (tabId, data) => { if (data && typeof data === 'object') useBrowsers.setState({ [tabId]: { ...fresh(), ...(data as Partial<BrowserState>), loading: false } }); },
});

const PAGE_KEYS = 500;
const loadTokens = new Map<string, number>();

/** A search shows its keys with their whole names: in a tree they would hide in closed folders. */
const rowsOf = (b: Pick<BrowserState, 'keys' | 'applied' | 'open'>): RedisKeyRow[] => redisKeyRows(b.keys, b.applied.trim() ? 'flat' : 'tree', new Set(b.open));

async function loadKeys(tabId: string, reset: boolean): Promise<void> {
  const b = getB(tabId);
  const token = (loadTokens.get(tabId) ?? 0) + 1;
  loadTokens.set(tabId, token);
  const cursor = reset ? '0' : b.cursor ?? '0';
  patchB(tabId, reset ? { loading: true, error: null, keys: [], cursor: null, selected: [], applied: b.pattern } : { loading: true, error: null });
  const match = scanPattern(reset ? b.pattern : b.applied);
  const r = await withTab(tabId, (sid) => window.mc.db.redis.scan(sid, { cursor, match, type: b.type || undefined, limit: PAGE_KEYS, count: 250, details: true }));
  if (loadTokens.get(tabId) !== token) return;
  if (!r.ok) { patchB(tabId, { loading: false, error: resultText(r) }); return; }
  patchB(tabId, (cur) => ({ loading: false, keys: mergeKeys(cur.keys, r.value.keys.filter((k) => k.type !== undefined)), cursor: r.value.cursor }));
}

/** How many keys each DB has, for the tree on the left. */
async function countDbs(tabId: string): Promise<void> {
  const ref = refOf(tabId);
  const r = await withTab(tabId, (sid) => window.mc.db.redis.databases(sid));
  if (r.ok && ref) noteRedisDbs(ref.connectionId, r.value);
}

/** The state without some keys; the keyboard stays where the first of them was. */
function without(b: BrowserState, ids: ReadonlySet<string>): Partial<BrowserState> {
  const at = rowsOf(b).findIndex((r) => ids.has(r.id));
  const keys = b.keys.filter((k) => !ids.has(redisDataKey(k.key)));
  const rows = rowsOf({ ...b, keys });
  return {
    keys, selected: b.selected.filter((id) => !ids.has(id)),
    ...(b.current && ids.has(redisDataKey(b.current.key)) && { current: null }),
    ...((b.active === null || ids.has(b.active)) && at >= 0 && { active: rows[Math.min(at, rows.length - 1)]?.id ?? null }),
  };
}

/** Details of one key again (after an edit in the value panel: TTL, length, or gone). */
export async function refreshKey(tabId: string, key: RedisData): Promise<void> {
  const r = await withTab(tabId, (sid) => window.mc.db.redis.keyInfo(sid, [key]));
  if (!r.ok) return;
  const info = r.value[0];
  const id = redisDataKey(key);
  patchB(tabId, (b) => {
    if (!info?.type) return without(b, new Set([id]));
    const known = b.keys.some((k) => redisDataKey(k.key) === id);
    return { keys: known ? b.keys.map((k) => (redisDataKey(k.key) === id ? info : k)) : [...b.keys, info], current: b.current && redisDataKey(b.current.key) === id ? info : b.current };
  });
}

/** A key that is new or has another name: read, shown, and the folders over it open. */
async function showKey(tabId: string, key: RedisData): Promise<void> {
  await refreshKey(tabId, key);
  const id = redisDataKey(key);
  const parts = isBinaryData(key) ? [] : redisDataDisplay(key).split(REDIS_KEY_SEPARATOR).slice(0, -1);
  const folders = parts.map((_, i) => `${parts.slice(0, i + 1).join(REDIS_KEY_SEPARATOR)}${REDIS_KEY_SEPARATOR}`);
  patchB(tabId, (b) => { const info = b.keys.find((k) => redisDataKey(k.key) === id); return info ? { open: [...new Set([...b.open, ...folders])], active: id, current: info } : { current: null }; });
}

/** A key the value panel renamed or deleted. */
export function keyGone(tabId: string, key: RedisData, renamedTo?: RedisData): void {
  patchB(tabId, (b) => without(b, new Set([redisDataKey(key)])));
  if (renamedTo !== undefined) void showKey(tabId, renamedTo);
  else void countDbs(tabId);
}

export default function RedisKeyBrowser({ tabId, ref, readOnly }: RedisViewProps) {
  const { tr, language } = useI18n();
  const offline = useOffline();
  const b = useBrowsers((st) => st[tabId]) ?? fresh();
  const [dialog, setDialog] = useState<null | 'new' | { pattern: string }>(null);
  useEffect(() => { if (b.cursor === null && !b.loading && !b.error) void loadKeys(tabId, true); }, [tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => rowsOf(b), [b.keys, b.applied, b.open]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = useMemo(() => new Set(b.selected), [b.selected]);
  const currentId = b.current ? redisDataKey(b.current.key) : null;
  const activeId = b.active ?? currentId;
  const activeIndex = activeId ? rows.findIndex((r) => r.id === activeId) : -1;
  const done = b.cursor === '0';
  const where = whereText(tabId);

  const refresh = () => { void loadKeys(tabId, true); void countDbs(tabId); };
  const search = (pattern: string) => { patchB(tabId, { pattern }); void loadKeys(tabId, true); };
  const showType = (type: string) => { patchB(tabId, { type }); void loadKeys(tabId, true); };
  const toggleSelect = (id: string) => patchB(tabId, (cur) => {
    // The key that shows is part of the choice that starts with another one.
    const before = cur.selected.length || !currentId || currentId === id || !rows.some((r) => r.id === currentId) ? cur.selected : [currentId];
    return { anchor: id, active: id, selected: before.includes(id) ? before.filter((s) => s !== id) : [...before, id] };
  });
  const selectTo = (id: string) => patchB(tabId, (cur) => {
    const at = rows.findIndex((r) => r.id === id);
    const from = Math.max(0, rows.findIndex((r) => r.id === (cur.anchor ?? cur.active ?? currentId ?? id)));
    const range = rows.slice(Math.min(at, from), Math.max(at, from) + 1);
    return { anchor: rows[from].id, active: id, selected: range.filter((r) => r.kind === 'key').map((r) => r.id) };
  });
  const toggleFolder = (path: string, to?: boolean) => patchB(tabId, (cur) => {
    const isOpen = cur.open.includes(path);
    if (to === isOpen) return {};
    return { open: isOpen ? cur.open.filter((p) => p !== path) : [...cur.open, path] };
  });
  const deleteKeys = async (keys: RedisData[]) => {
    if (!keys.length || readOnly) return;
    const body = keys.length === 1
      ? `${redisDataDisplay(keys[0])}\n${where}`
      : `${tr('Zostanie usuniętych kluczy: {count}. Tego nie można cofnąć.', { count: keys.length })}\n${where}`;
    const choice = await askChoice(keys.length === 1 ? tr('Usunąć klucz?') : tr('Usunąć zaznaczone klucze?'), body, [
      { label: keys.length === 1 ? tr('Usuń') : tr('Usuń ({count})', { count: keys.length }), value: 'delete', danger: true },
    ]);
    if (choice !== 'delete') return;
    const r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, { op: 'delete', keys }));
    if (!r.ok) { toast(resultText(r), 'error'); return; }
    toast(tr('Usunięto kluczy: {count}', { count: r.value.changed }));
    patchB(tabId, (cur) => without(cur, new Set(keys.map(redisDataKey))));
    void countDbs(tabId);
  };
  const deleteSelected = () => deleteKeys(b.keys.filter((k) => selected.has(redisDataKey(k.key))).map((k) => k.key));
  const folderMenu = (x: number, y: number, path: string) => openMenu(x, y, [
    { header: path },
    { id: 'search-folder', label: tr('Szukaj w tym folderze'), onSelect: () => search(folderPattern(path)) },
    { id: 'copy-prefix', label: tr('Kopiuj prefiks'), onSelect: () => window.mc.clipboardWrite(path) },
    ...(readOnly ? [] : [{ separator: true as const }, { id: 'delete-keys', label: tr('Usuń klucze pasujące do {pattern}…', { pattern: folderPattern(path) }), danger: true, onSelect: () => setDialog({ pattern: folderPattern(path) }) }]),
  ]);
  const keyMenu = (x: number, y: number, info: RedisKeyInfo) => {
    if (b.selected.length > 1 && selected.has(redisDataKey(info.key))) {
      openMenu(x, y, [{ id: 'delete-selected', label: tr('Usuń ({count})', { count: b.selected.length }), danger: true, disabled: offline, onSelect: () => void deleteSelected() }]);
      return;
    }
    openMenu(x, y, [
      { header: redisDataDisplay(info.key) },
      { id: 'copy-name', label: tr('Kopiuj nazwę klucza'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(info.key)) },
      ...(readOnly ? [] : [{ separator: true as const }, { id: 'delete-key', label: tr('Usuń…'), danger: true, disabled: offline, onSelect: () => void deleteKeys([info.key]) }]),
    ]);
  };
  const activate = (row: RedisKeyRow, isByKey = false) => {
    if (row.kind === 'folder') patchB(tabId, { active: row.id, anchor: row.id, selected: [] });
    else {
      patchB(tabId, { active: row.id, anchor: row.id, selected: [], current: row.info });
      raiseRight(isByKey);
    }
  };
  const onRowClick = (e: MouseEvent, row: RedisKeyRow) => {
    if (!readOnly && e.shiftKey) selectTo(row.id);
    else if (!readOnly && (e.ctrlKey || e.metaKey) && row.kind === 'key') toggleSelect(row.id);
    else { activate(row); if (row.kind === 'folder') toggleFolder(row.id.slice(2)); }
  };
  /** The arrows show each key they pass, but not where its value would lie over the list. */
  const moveTo = (row: RedisKeyRow, isExtending: boolean) => {
    if (isExtending && !readOnly) selectTo(row.id);
    // While something is chosen the arrows only walk: Space adds the next one, Escape lets all of it go.
    else if (b.selected.length) patchB(tabId, { active: row.id });
    else if (hasRoomBeside()) activate(row);
    else patchB(tabId, { active: row.id, anchor: row.id, selected: [] });
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    const row = rows[index];
    if (!row) return;
    if (e.key === 'Escape' && b.selected.length) { e.preventDefault(); e.stopPropagation(); patchB(tabId, { selected: [] }); return; }
    if (e.key === 'Delete' && !readOnly && !offline && (b.selected.length || row.kind === 'key')) { e.preventDefault(); void (b.selected.length ? deleteSelected() : row.kind === 'key' && deleteKeys([row.info.key])); return; }
    if (row.kind === 'folder') {
      const path = row.id.slice(2);
      if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); toggleFolder(path, e.key === 'Enter' ? undefined : true); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); toggleFolder(path, false); }
      return;
    }
    if (e.key === 'ArrowLeft' && row.depth > 0) {
      // To the folder this key is in.
      for (let i = index - 1; i >= 0; i--) { const r = rows[i]; if (r.kind === 'folder' && r.depth === row.depth - 1) { e.preventDefault(); patchB(tabId, { active: r.id }); return; } }
    }
    if (e.key === 'Enter') { e.preventDefault(); activate(row, true); }
    else if (e.key === ' ' && !readOnly) { e.preventDefault(); toggleSelect(row.id); }
  };

  const isEmpty = !rows.length && !b.loading && !b.error && b.cursor !== null;
  const isNarrowed = b.applied !== '' || b.type !== '';
  return (
    <div data-testid="redis-browser" className="redis-browser" onKeyDown={(e) => { if (e.key === 'F5') { e.preventDefault(); refresh(); } }}>
      <RedisHead
        filter={{
          label: tr('Szukaj'), isSet: b.applied !== '',
          field: <SearchField data-testid="redis-search" value={b.pattern} placeholder={tr('Szukaj: {example}', { example: 'user:*' })} aria-label={tr('Wzorzec kluczy')}
            onChange={(v) => patchB(tabId, { pattern: v })} onClear={() => { if (b.applied) search(''); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(b.pattern); } }} />,
        }}
        action={readOnly ? undefined : { testId: 'redis-new-key', label: tr('Klucz'), title: tr('Nowy klucz'), icon: 'plus', disabled: offline, onClick: () => setDialog('new') }}
        more={[
          { id: 'refresh', label: tr('Odśwież'), shortcut: 'F5', onSelect: refresh },
          { id: 'redis-type', label: tr('Typ klucza'), submenu: ['', ...REDIS_EDITABLE_TYPES].map((type) => ({ id: `redis-type-${type || 'all'}`, label: type || tr('Wszystkie typy'), checked: b.type === type, onSelect: () => showType(type) })) },
          ...(readOnly ? [] : [{ id: 'redis-pattern-delete', label: tr('Usuń wg wzorca…'), danger: true, disabled: offline, onSelect: () => setDialog({ pattern: scanPattern(b.applied) ?? '*' }) }]),
        ]}
      />
      {b.error && <Problem className="db-problem" action={{ id: 'retry', label: tr('Spróbuj ponownie'), onClick: () => void loadKeys(tabId, b.cursor === null) }}>{b.error}</Problem>}
      {isEmpty ? (
        <div className="db-middle" data-testid="redis-empty">
          <h2>{isNarrowed ? tr('Nic nie pasuje') : tr('Brak kluczy')}</h2>
          {isNarrowed ? <Button onClick={() => { patchB(tabId, { type: '' }); search(''); }}>{tr('Wyczyść filtr')}</Button> : !readOnly && <Button disabled={offline} onClick={() => setDialog('new')}>{tr('Nowy klucz')}</Button>}
        </div>
      ) : (
        <VirtualList testId="redis-keys-list" className="redis-key-list" label={tr('Klucze')} isTree count={rows.length} active={activeIndex}
          onMove={(i, isExtending) => { if (rows[i]) moveTo(rows[i], isExtending); }} onKey={onListKey}
          row={(i, id) => {
            const r = rows[i];
            if (r.kind === 'folder') {
              const path = r.id.slice(2);
              return (
                <TreeRow id={id} testId={`redis-folder-${path}`} name={<span data-testid="redis-row-name">{r.name}</span>} depth={r.depth} open={r.open} state={r.count.toLocaleString(language)}
                  onClick={(e) => onRowClick(e, r)} onContextMenu={(e) => { e.preventDefault(); folderMenu(e.clientX, e.clientY, path); }} />
              );
            }
            const name = redisDataDisplay(r.info.key);
            const ttl = formatTtl(r.info.ttlMs);
            return (
              <TreeRow id={id} testId={`redis-key-${name}`} data-key={name}
                name={<span data-testid="redis-row-name" title={ttl ? `${name}\n${tr('Wygasa za {ttl}', { ttl })}` : name}>{r.name}</span>} depth={r.depth} remark={<span data-testid="redis-row-type">{r.info.type}</span>} state={r.info.memory !== undefined ? formatBytes(r.info.memory) : undefined}
                selected={b.selected.length ? selected.has(r.id) : r.id === currentId}
                onClick={(e) => onRowClick(e, r)} onContextMenu={(e) => { e.preventDefault(); keyMenu(e.clientX, e.clientY, r.info); }} />
            );
          }}
          end={!done && b.cursor !== null && <Button testId="redis-load-more" className="redis-load-more" variant="ghost" size="sm" loading={b.loading} onClick={() => void loadKeys(tabId, false)}>{tr('Wczytaj więcej')}</Button>}
        />
      )}
      <FootBar testId="redis-foot" count={<span data-testid="redis-loaded">{b.loading && !rows.length ? tr('Wczytywanie…') : !isEmpty && countOf({ tr, language }, 'keys', b.keys.length, !done)}</span>}>
        {b.selected.length ? <>
          <span role="status">{tr('Zaznaczono: {count}', { count: b.selected.length.toLocaleString(language) })}</span>
          <Button variant="ghost" size="sm" onClick={() => patchB(tabId, { selected: [] })}>{tr('Odznacz')}</Button>
          <Button testId="redis-delete-selected" variant="danger" size="sm" disabled={offline} onClick={() => void deleteSelected()}>{tr('Usuń')}</Button>
        </> : b.type !== '' && <Button testId="redis-type-shown" variant="ghost" size="sm" icon="close" title={tr('Wszystkie typy')} onClick={() => showType('')}>{b.type}</Button>}
      </FootBar>
      {b.current && (
        <DetailSlot owner={fileKey(tabId)} kind="redisKey" id={`${ref.db}:${currentId}`} title={redisDataDisplay(b.current.key)} onClose={() => patchB(tabId, { current: null })}>
          <RedisValuePanel key={`${ref.db}:${currentId}`} tabId={tabId} info={b.current} readOnly={readOnly} onChanged={(k) => void refreshKey(tabId, k)} onGone={(k, to) => keyGone(tabId, k, to)} />
        </DetailSlot>
      )}
      {dialog === 'new' && <NewKeyDialog tabId={tabId} onClose={() => setDialog(null)} onCreated={(k) => { setDialog(null); void showKey(tabId, k).then(() => raiseRight()); void countDbs(tabId); }} />}
      {dialog && dialog !== 'new' && <PatternDeleteDialog tabId={tabId} initial={dialog.pattern} type={b.type} where={where} onClose={() => setDialog(null)} onDeleted={() => { setDialog(null); refresh(); }} />}
    </div>
  );
}

// ── new key ─────────────────────────────────────────────────────────────────

function NewKeyDialog({ tabId, onClose, onCreated }: { tabId: string; onClose: () => void; onCreated: (key: RedisData) => void }) {
  const { tr } = useI18n();
  const [key, setKey] = useState('');
  const [type, setType] = useState<RedisEditableType>('string');
  const [a, setA] = useState('');
  const [v, setV] = useState('');
  const [ttl, setTtl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsField = type === 'hash' || type === 'zset' || type === 'stream';
  const firstLabel = type === 'hash' || type === 'stream' ? tr('Pole') : type === 'zset' ? tr('Element') : type === 'string' ? tr('Wartość') : tr('Element');
  const create = async () => {
    if (!key) { setError(tr('Podaj nazwę klucza')); return; }
    const ttlMs = ttl.trim() ? parseTtlInput(ttl) : undefined;
    if (ttlMs === null) { setError(tr('Nieprawidłowy czas wygaśnięcia')); return; }
    if (type === 'zset' && !validScore(v)) { setError(tr('Nieprawidłowy wynik')); return; }
    if (needsField && !a) { setError(tr('Podaj nazwę pola')); return; }
    const value: RedisNewValue = type === 'string' ? { type, value: a }
      : type === 'hash' ? { type, entries: [[a, v]] }
        : type === 'list' ? { type, items: [a] }
          : type === 'set' ? { type, members: [a] }
            : type === 'zset' ? { type, entries: [[a, v.trim()]] }
              : { type, fields: [[a, v]] };
    setBusy(true);
    const r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, { op: 'create', key, value, ...(ttlMs ? { ttlMs } : {}) }));
    setBusy(false);
    if (!r.ok) { setError(resultText(r)); return; }
    onCreated(key);
  };
  return (
    <RedisDialog title={tr('Nowy klucz')} onClose={onClose} actions={<>
      <Button size="sm" onClick={onClose}>{tr('Anuluj')}</Button>
      <Button testId="redis-create" variant="primary" size="sm" disabled={busy} onClick={() => void create()}>{tr('Utwórz')}</Button>
    </>}>
      <Field label={tr('Nazwa klucza')}><Input testId="redis-new-name" autoFocus value={key} onChange={setKey} /></Field>
      <div className="redis-form-row"><span className="redis-form-label">{tr('Typ')}</span>
        <SegmentedControl testId="redis-seg" size="sm" ariaLabel={tr('Typ')} value={type} onChange={setType} options={REDIS_EDITABLE_TYPES.map((t) => ({ value: t, label: t }))} />
      </div>
      {type === 'string' || type === 'list' || type === 'set'
        ? <Field label={firstLabel}><Textarea testId="redis-new-value" rows={4} value={a} spellCheck={false} onChange={setA} /></Field>
        : <div className="redis-two">
          <Field label={firstLabel}><Input value={a} onChange={setA} /></Field>
          <Field label={type === 'zset' ? tr('Wynik') : tr('Wartość')}><Input testId="redis-new-value" value={v} onChange={setV} /></Field>
        </div>}
      <Field label={tr('Czas wygaśnięcia (opcjonalnie)')}><Input value={ttl} placeholder={tr('np. 60, 5m, 2h, 1d')} onChange={setTtl} /></Field>
      {error && <p className="redis-error-text" role="alert">{error}</p>}
    </RedisDialog>
  );
}

// ── delete by pattern ───────────────────────────────────────────────────────

/**
 * Count, then delete with the count's token after a confirmation that names the count, the pattern (shown as "*" for every key)
 * and where it runs. The steps come from afterPatternCount / afterPatternDelete: `more` counts again and asks again; an expired
 * or used token (staleToken) needs a new count.
 */
function PatternDeleteDialog({ tabId, initial, type, where, onClose, onDeleted }: { tabId: string; initial: string; type: string; where: string; onClose: () => void; onDeleted: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  const [pattern, setPattern] = useState(initial);
  const [count, setCount] = useState<{ token: string; count: number; complete: boolean; pattern: string } | null>(null);
  const [empty, setEmpty] = useState<string | null>(null);
  const [step, setStep] = useState<'idle' | 'counting' | 'deleting'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [deletedSoFar, setDeletedSoFar] = useState(0);
  const effective = pattern.trim() || '*';
  const countNow = async () => {
    setStep('counting');
    const r = await withTab(tabId, (sid) => window.mc.db.redis.countPattern(sid, effective, type || undefined));
    setStep('idle');
    const next = afterPatternCount(r);
    if (next.kind === 'confirm') { setCount({ token: next.token, count: next.count, complete: next.complete, pattern: effective }); setEmpty(null); }
    else if (next.kind === 'empty') { setCount(null); setEmpty(effective); }
    else if (!r.ok) setError(resultText(r));
  };
  const run = async () => {
    setError(null);
    if (!count || count.pattern !== effective) { await countNow(); return; }
    setStep('deleting');
    const r = await withTab(tabId, (sid) => window.mc.db.redis.deletePattern(sid, count.token));
    setStep('idle');
    const next = afterPatternDelete(r, deletedSoFar);
    if (next.kind === 'error') { if (!r.ok) setError(resultText(r)); setCount(null); if (next.recount) await countNow(); return; }
    if (next.kind === 'done') {
      toast(next.cancelled ? tr('Przerwano. Usunięto kluczy: {count}', { count: next.deleted }) : tr('Usunięto kluczy: {count}', { count: next.deleted }));
      onDeleted();
      return;
    }
    if (next.kind === 'recount') { setDeletedSoFar(next.deleted); setCount(null); await countNow(); }
  };
  const cancel = () => { if (step !== 'idle') void withTab(tabId, (sid) => window.mc.db.redis.cancel(sid)); else onClose(); };
  const ready = !!count && count.pattern === effective;
  const countText = ready ? (count.complete ? String(count.count) : tr('co najmniej {count}', { count: count.count })) : '';
  return (
    <RedisDialog title={tr('Usuń klucze wg wzorca')} onClose={cancel} actions={<>
      <Button size="sm" onClick={cancel}>{step === 'idle' ? tr('Anuluj') : tr('Przerwij')}</Button>
      <Button testId="redis-pattern-run" variant={ready ? 'danger' : 'primary'} size="sm" disabled={step !== 'idle' || offline || empty === effective} onClick={() => void run()}>
        {!ready ? tr('Policz klucze') : tr('Usuń {count} kluczy', { count: countText })}
      </Button>
    </>}>
      <p data-testid="redis-where" className="redis-dim">{where}</p>
      <Field label={tr('Wzorzec')}><Input testId="redis-pattern-input" className="redis-mono" autoFocus value={pattern} placeholder="*" disabled={step !== 'idle'} onChange={setPattern} /></Field>
      {!pattern.trim() && <p className="redis-warn-text">{tr('Pusty wzorzec oznacza wszystkie klucze (*).')}</p>}
      {type && <p className="redis-dim">{tr('Tylko klucze typu {type}', { type })}</p>}
      {step === 'counting' && <p className="redis-dim" role="status">{tr('Liczenie kluczy…')}</p>}
      {step === 'deleting' && <p className="redis-dim" role="status">{tr('Usuwanie kluczy…')}</p>}
      {deletedSoFar > 0 && step === 'idle' && <p className="redis-dim" role="status">{tr('Usunięto już kluczy: {count}. Część pasujących kluczy wciąż istnieje.', { count: deletedSoFar })}</p>}
      {ready && step === 'idle' && <p className="redis-warn-text" role="status">{tr('Pasujące do {pattern}: {count}. Usunięcia nie można cofnąć.', { pattern: effective, count: countText })}</p>}
      {empty === effective && step === 'idle' && <p className="redis-dim" role="status">{tr('Żaden klucz nie pasuje do wzorca')}</p>}
      {error && <p className="redis-error-text" role="alert">{error}</p>}
    </RedisDialog>
  );
}
