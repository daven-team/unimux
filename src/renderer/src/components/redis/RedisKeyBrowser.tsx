// The key browser of a Redis tab (1.0.0): DB switcher with key counts, SCAN with a pattern and a type filter (never KEYS),
// keys as a ":"-tree or a flat list loaded page by page ("load more" for millions of keys), type, TTL and size per key,
// multi-select with delete, delete by pattern (count first, then confirmed with the count, cancellable), a new key of any type,
// and the value panel of the chosen key. Keyboard: the list is a listbox (arrows move and open, Left/Right fold folders,
// Space selects, Delete deletes after a confirmation). In a narrow view the value lies over the keys: Enter or a click opens it,
// the close button or Esc goes back.
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { isBinaryData, REDIS_EDITABLE_TYPES, redisDataDisplay, redisDataKey, type RedisData, type RedisDbList, type RedisEditableType, type RedisKeyInfo, type RedisNewValue } from '../../../../shared/dbRedis';
import { afterPatternCount, afterPatternDelete, folderPattern, formatBytes, formatTtl, mergeKeys, parseTtlInput, REDIS_KEY_SEPARATOR, redisKeyRows, scanPattern, validScore, type RedisKeyRow } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { askChoice, toast } from '../../store';
import { moveTabToDb, onCarryTab, onForgetTab, resultText, takeKeyFocus, useKeyFocus, whereText, withTab } from '../../redis/redisClient';
import { openMenu } from '../../ui/ContextMenu';
import { isCovering, useCoveringPane } from '../../ui/coveringPane';
import { Button, Callout, Checkbox, EmptyState, Field, Icon, Input, RefreshIcon, SearchField, SegmentedControl, Select, Textarea } from '../../ui';
import { RedisDialog, TypeBadge, useOffline, VirtualList } from './common';
import { RedisValuePanel } from './RedisValuePanel';
import type { RedisViewProps } from './RedisTabView';

interface BrowserState {
  pattern: string;
  /** The search text of the loaded keys (the field may hold an edit not applied yet). */
  applied: string;
  type: string;
  mode: 'tree' | 'flat';
  keys: RedisKeyInfo[];
  /** null: nothing loaded yet; '0': the scan is complete. */
  cursor: string | null;
  loading: boolean;
  error: string | null;
  open: string[];
  selected: string[];
  current: RedisKeyInfo | null;
  /** The row the keyboard is on (a folder or a key), by row id. */
  active: string | null;
  dbs: RedisDbList | null;
}

const fresh = (): BrowserState => ({ pattern: '', applied: '', type: '', mode: 'tree', keys: [], cursor: null, loading: false, error: null, open: [], selected: [], current: null, active: null, dbs: null });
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
const ROW = 26;
const loadTokens = new Map<string, number>();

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

async function loadDbs(tabId: string): Promise<void> {
  const r = await withTab(tabId, (sid) => window.mc.db.redis.databases(sid));
  if (r.ok) patchB(tabId, { dbs: r.value });
}

/** Details of one key again (after an edit in the value panel: TTL, length, or gone). */
export async function refreshKey(tabId: string, key: RedisData): Promise<void> {
  const r = await withTab(tabId, (sid) => window.mc.db.redis.keyInfo(sid, [key]));
  if (!r.ok) return;
  const info = r.value[0];
  const id = redisDataKey(key);
  patchB(tabId, (b) => {
    if (!info?.type) return { keys: b.keys.filter((k) => redisDataKey(k.key) !== id), current: b.current && redisDataKey(b.current.key) === id ? null : b.current };
    const known = b.keys.some((k) => redisDataKey(k.key) === id);
    return { keys: known ? b.keys.map((k) => (redisDataKey(k.key) === id ? info : k)) : [...b.keys, info], current: b.current && redisDataKey(b.current.key) === id ? info : b.current };
  });
}

/** Shows a key the panel's tree picked: the folders above it open, it becomes the current key (details read again). */
async function showKey(tabId: string, key: RedisData): Promise<void> {
  const id = redisDataKey(key);
  const parts = isBinaryData(key) ? [] : redisDataDisplay(key).split(REDIS_KEY_SEPARATOR).slice(0, -1);
  const folders = parts.map((_, i) => `${parts.slice(0, i + 1).join(REDIS_KEY_SEPARATOR)}${REDIS_KEY_SEPARATOR}`);
  patchB(tabId, (b) => ({ mode: 'tree', open: [...new Set([...b.open, ...folders])], active: id }));
  await refreshKey(tabId, key);
  patchB(tabId, (b) => ({ current: b.keys.find((k) => redisDataKey(k.key) === id) ?? b.current }));
}

/** A key the value panel renamed or deleted. */
export function keyGone(tabId: string, key: RedisData, renamedTo?: RedisData): void {
  const id = redisDataKey(key);
  patchB(tabId, (b) => ({ keys: b.keys.filter((k) => redisDataKey(k.key) !== id), selected: b.selected.filter((s) => s !== id), current: b.current && redisDataKey(b.current.key) === id ? null : b.current }));
  if (renamedTo !== undefined) {
    void refreshKey(tabId, renamedTo).then(() => patchB(tabId, (b) => ({ current: b.keys.find((k) => redisDataKey(k.key) === redisDataKey(renamedTo)) ?? null })));
  }
}

export default function RedisKeyBrowser({ tabId, ref, readOnly }: RedisViewProps) {
  const { tr } = useI18n();
  const offline = useOffline();
  const b = useBrowsers((st) => st[tabId]) ?? fresh();
  const [dialog, setDialog] = useState<null | 'new' | { pattern: string }>(null);
  useEffect(() => { if (b.cursor === null && !b.loading && !b.error) void loadKeys(tabId, true); }, [tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!b.dbs) void loadDbs(tabId); }, [tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  const focus = useKeyFocus((st) => st[tabId]);
  useEffect(() => { if (focus === undefined) return; takeKeyFocus(tabId); void showKey(tabId, focus); }, [focus, tabId]);
  const open = useMemo(() => new Set(b.open), [b.open]);
  const rows = useMemo(() => redisKeyRows(b.keys, b.mode, open), [b.keys, b.mode, open]);
  const selected = useMemo(() => new Set(b.selected), [b.selected]);
  const currentId = b.current ? redisDataKey(b.current.key) : null;
  const activeIndex = (() => { const id = b.active ?? currentId; return id ? rows.findIndex((r) => r.id === id) : -1; })();
  const dbCount = b.dbs?.count ?? 16;
  const dbKeys = (i: number) => b.dbs?.dbs.find((d) => d.index === i)?.keys ?? 0;
  const done = b.cursor === '0';
  const where = whereText(tabId);

  const switchDb = (index: number) => {
    // The DB's own session (shared with other views of that DB, or a new one); this one stays with its other tabs.
    moveTabToDb(tabId, index);
    patchB(tabId, { current: null, selected: [], open: [], active: null, dbs: null });
    void loadKeys(tabId, true);
    void loadDbs(tabId);
  };
  const refresh = () => { void loadKeys(tabId, true); void loadDbs(tabId); };
  const toggleSelect = (id: string) => patchB(tabId, (cur) => ({ selected: cur.selected.includes(id) ? cur.selected.filter((s) => s !== id) : [...cur.selected, id] }));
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
    for (const k of keys) keyGone(tabId, k);
    void loadDbs(tabId);
  };
  const deleteSelected = () => deleteKeys(b.keys.filter((k) => selected.has(redisDataKey(k.key))).map((k) => k.key));
  const folderMenu = (x: number, y: number, path: string) => openMenu(x, y, [
    { header: path },
    { id: 'search-folder', label: tr('Szukaj w tym folderze'), onSelect: () => { patchB(tabId, { pattern: folderPattern(path) }); void loadKeys(tabId, true); } },
    { id: 'copy-prefix', label: tr('Kopiuj prefiks'), onSelect: () => window.mc.clipboardWrite(path) },
    ...(readOnly ? [] : [{ separator: true as const }, { id: 'delete-keys', label: tr('Usuń klucze pasujące do {pattern}…', { pattern: folderPattern(path) }), danger: true, onSelect: () => setDialog({ pattern: folderPattern(path) }) }]),
  ]);
  const keyMenu = (x: number, y: number, info: RedisKeyInfo) => openMenu(x, y, [
    { header: redisDataDisplay(info.key) },
    { id: 'copy-name', label: tr('Kopiuj nazwę klucza'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(info.key)) },
    ...(readOnly ? [] : [{ id: 'toggle-select', label: selected.has(redisDataKey(info.key)) ? tr('Odznacz') : tr('Zaznacz'), onSelect: () => toggleSelect(redisDataKey(info.key)) }]),
  ]);
  const list = useRef<HTMLElement>(null);
  const pane = useRef<HTMLElement>(null);
  // The value that covered the list is gone (closed, deleted, expired) and the focus with it: it goes to the list.
  useCoveringPane(pane, currentId, (isCovered) => {
    if (isCovered || currentId !== null || (document.activeElement && document.activeElement !== document.body)) return;
    list.current?.querySelector<HTMLElement>('.redis-vlist')?.focus({ preventScroll: true });
  });
  const closeValue = () => patchB(tabId, { current: null });
  const onPaneKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !isCovering(pane.current)) return;
    e.preventDefault();
    e.stopPropagation();
    closeValue();
  };
  /** The arrows show each key they pass, but not where its value would cover the list (redis.css hides the empty pane there). */
  const moveTo = (row: RedisKeyRow) => {
    if (pane.current && getComputedStyle(pane.current).display === 'none') patchB(tabId, { active: row.id });
    else activate(row);
  };
  const activate = (row: RedisKeyRow) => {
    if (row.kind === 'folder') patchB(tabId, { active: row.id });
    else patchB(tabId, { active: row.id, current: row.info });
  };
  const onListKey = (e: React.KeyboardEvent<HTMLDivElement>, index: number) => {
    const row = rows[index];
    if (!row) return;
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
    if (e.key === 'Enter') { e.preventDefault(); activate(row); }
    else if (e.key === ' ' && !readOnly) { e.preventDefault(); toggleSelect(row.id); }
    else if (e.key === 'Delete' && !readOnly) { e.preventDefault(); void (b.selected.length ? deleteSelected() : deleteKeys([row.info.key])); }
  };

  return (
    <div data-testid="redis-browser" className="redis-browser">
      <section ref={list} data-testid="redis-keys-pane" className="redis-keys-pane" aria-label={tr('Przeglądarka kluczy')}>
        <div className="redis-toolbar">
          <Select testId="redis-db-select" className="redis-db-select" value={String(ref.db)} title={tr('Baza danych')} onChange={(e) => switchDb(Number(e.target.value))}>
            {Array.from({ length: Math.max(dbCount, ref.db + 1) }, (_, i) => <option key={i} value={String(i)}>{`DB ${i}${dbKeys(i) ? ` (${dbKeys(i).toLocaleString()})` : ''}`}</option>)}
          </Select>
          <Select testId="redis-type-select" className="redis-type-select" value={b.type} title={tr('Typ')} onChange={(e) => { patchB(tabId, { type: e.target.value }); void loadKeys(tabId, true); }}>
            <option value="">{tr('Wszystkie typy')}</option>
            {REDIS_EDITABLE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
          <span className="redis-grow" />
          <Button variant="ghost" size="sm" title={tr('Odśwież')} aria-label={tr('Odśwież')} onClick={refresh}><RefreshIcon spinning={b.loading} /></Button>
        </div>
        <div className="redis-toolbar sub">
          <form data-testid="redis-search" className="redis-search" onSubmit={(e) => { e.preventDefault(); void loadKeys(tabId, true); }}>
            <SearchField value={b.pattern} placeholder={tr('Szukaj kluczy lub wzorzec, np. user:*')} aria-label={tr('Wzorzec kluczy')}
              onChange={(v) => patchB(tabId, { pattern: v })} onClear={() => void loadKeys(tabId, true)} />
          </form>
        </div>
        <div className="redis-toolbar sub">
          <SegmentedControl testId="redis-seg" size="sm" ariaLabel={tr('Widok kluczy')} value={b.mode} onChange={(mode) => patchB(tabId, { mode })}
            options={[{ value: 'tree', label: tr('Drzewo') }, { value: 'flat', label: tr('Lista') }]} />
          <span className="redis-grow" />
          {!readOnly && <Button testId="redis-pattern-delete" size="sm" disabled={offline} onClick={() => setDialog({ pattern: scanPattern(b.applied) ?? '*' })}>{tr('Usuń wg wzorca…')}</Button>}
          {!readOnly && <Button testId="redis-new-key" variant="primary" size="sm" icon="plus" disabled={offline} onClick={() => setDialog('new')}>{tr('Nowy klucz')}</Button>}
        </div>
        {b.error && <Callout tone="danger" className="redis-notice">{b.error}</Callout>}
        <VirtualList testId="redis-keys-list" className="redis-key-list" label={tr('Przeglądarka kluczy')} count={rows.length} rowHeight={ROW} active={activeIndex}
          onMove={(i) => { if (rows[i]) moveTo(rows[i]); }} onKey={onListKey}
          row={(i) => {
            const r = rows[i];
            if (r.kind === 'folder') {
              const path = r.id.slice(2);
              return (
                <div data-testid={`redis-folder-${path}`} className="redis-key-row folder" style={{ paddingLeft: 8 + r.depth * 14 }} onClick={() => { patchB(tabId, { active: r.id }); toggleFolder(path); }}
                  onContextMenu={(e) => { e.preventDefault(); folderMenu(e.clientX, e.clientY, path); }}>
                  <span className={`redis-chev ${r.open ? 'open' : ''}`}><Icon name="chevron-down" size={12} /></span>
                  <span data-testid="redis-row-name" className="redis-key-name">{r.name}</span>
                  <span className="redis-count">{r.count.toLocaleString()}</span>
                </div>
              );
            }
            const id = r.id;
            const ttl = formatTtl(r.info.ttlMs);
            return (
              <div data-testid={`redis-key-${redisDataDisplay(r.info.key)}`} className={`redis-key-row ${id === currentId ? 'current' : ''} ${selected.has(id) ? 'selected' : ''}`} title={redisDataDisplay(r.info.key)}
                style={{ paddingLeft: 8 + r.depth * 14 }} onClick={() => activate(r)}
                onContextMenu={(e) => { e.preventDefault(); keyMenu(e.clientX, e.clientY, r.info); }}>
                {!readOnly && <span className="redis-key-check" onClick={(e) => e.stopPropagation()}><Checkbox testId="redis-row-check" tabIndex={-1} checked={selected.has(id)} aria-label={tr('Zaznacz')} onChange={() => toggleSelect(id)} /></span>}
                <TypeBadge type={r.info.type} />
                <span data-testid="redis-row-name" className="redis-key-name">{r.name}</span>
                <span className={`redis-ttl ${ttl ? '' : 'none'}`} title={ttl ? tr('Wygasa za {ttl}', { ttl }) : tr('Bez wygaśnięcia')}>{ttl ?? ''}</span>
                <span className="redis-size">{r.info.memory !== undefined ? formatBytes(r.info.memory) : ''}</span>
              </div>
            );
          }}
          end={!done && b.cursor !== null ? (
            <div className="redis-more"><Button testId="redis-load-more" size="sm" disabled={b.loading} onClick={() => void loadKeys(tabId, false)}>{b.loading ? tr('Wczytywanie…') : tr('Wczytaj więcej')}</Button></div>
          ) : rows.length === 0 && !b.loading && b.cursor !== null ? <div className="redis-empty redis-dim">{tr('Brak kluczy')}</div> : null}
        />
        <footer data-testid="redis-foot" className="redis-foot">
          <span data-testid="redis-loaded" className="redis-dim redis-loaded">{done ? tr('Kluczy: {count}', { count: b.keys.length.toLocaleString() }) : tr('Wczytano kluczy: {count}', { count: b.keys.length.toLocaleString() })}</span>
          <span className="redis-grow" />
          {b.selected.length > 0 && <>
            <span className="redis-dim">{tr('Zaznaczono: {count}', { count: b.selected.length })}</span>
            <Button variant="ghost" size="sm" onClick={() => patchB(tabId, { selected: [] })}>{tr('Odznacz')}</Button>
            {!readOnly && <Button testId="redis-delete-selected" variant="danger" size="sm" disabled={offline} onClick={() => void deleteSelected()}>{tr('Usuń zaznaczone')}</Button>}
          </>}
        </footer>
      </section>
      <section ref={pane} className="redis-value-pane" onKeyDown={onPaneKeyDown}>
        {b.current
          ? <RedisValuePanel key={`${ref.db}:${redisDataKey(b.current.key)}`} tabId={tabId} info={b.current} readOnly={readOnly} onChanged={(k) => void refreshKey(tabId, k)} onGone={(k, to) => keyGone(tabId, k, to)} onClose={closeValue} />
          : <EmptyState className="redis-fill" icon="key" title={tr('Wybierz klucz, aby zobaczyć jego wartość')} />}
      </section>
      {dialog === 'new' && <NewKeyDialog tabId={tabId} onClose={() => setDialog(null)} onCreated={(k) => { setDialog(null); void refreshKey(tabId, k).then(() => patchB(tabId, (cur) => ({ current: cur.keys.find((x) => redisDataKey(x.key) === redisDataKey(k)) ?? null }))); void loadDbs(tabId); }} />}
      {dialog && dialog !== 'new' && <PatternDeleteDialog tabId={tabId} initial={dialog.pattern} type={b.type} where={where} onClose={() => setDialog(null)} onDeleted={() => { setDialog(null); void loadKeys(tabId, true); void loadDbs(tabId); }} />}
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
      <p data-testid="redis-where" className="redis-dim redis-where">{where}</p>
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
