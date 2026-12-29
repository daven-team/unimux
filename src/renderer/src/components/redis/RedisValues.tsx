// The value views of the six Redis types (1.0.0), each paged and editable (read-only connections show no edit controls):
// string (text, JSON pretty view with validation, hex for binary, save keeping the TTL), hash (fields, search, add, edit,
// delete), list (indexed, push left/right, set by index, remove by value), set (members, search, add, remove), sorted set
// (member and score, sortable by score, add, edit score, remove) and stream (entries newest first, add, delete, trim). The rows
// are the panel; what is chosen or added opens under them, and everything else is in the "..." of the panel.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DbResult } from '../../../../shared/db';
import {
  isBinaryData, redisDataDisplay, redisDataFromHex, redisDataHex, redisDataKey, type RedisBlob, type RedisData, type RedisHashEntry, type RedisReadRequest,
  type RedisReadResult, type RedisStreamEntry, type RedisWrite, type RedisZsetEntry,
} from '../../../../shared/dbRedis';
import {
  containsPattern, editorText, formatBytes, formatJson, hexDump, isJsonText, jsonError, jsonSaveText, lineEndings, savedText, validNewStreamId, validScore, writeOutcome,
  type LineEndings,
} from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { askChoice, toast } from '../../store';
import { refOf, resultText, withTab } from '../../redis/redisClient';
import { draftSlot, getDraft, putDraft, recall, remember } from '../../redis/redisDrafts';
import { Button, Checkbox, Field, Icon, IconButton, Input, SearchField, SegmentedControl, Skeleton, Textarea } from '../../ui';
import { cx } from '../../ui/cx';
import '../../ui/Facts.css';
import { MoreButton } from '../../ui/MoreButton';
import { Problem } from '../../ui/Problem';
import type { MenuItem } from '../../ui/types';
import { ValueText } from '../db/ValueDetail';
import { DataText, preview, RedisDialog, useOffline, VirtualList } from './common';
import { LONG, type ValueProps } from './RedisValuePanel';
import { ValueFrame } from './ValueFrame';

const PAGE = 200;
/** Binary strings up to this size can be edited as hex (bigger ones show a read-only dump). */
const HEX_EDIT_BYTES = 256 * 1024;

type Tr = ReturnType<typeof useI18n>['tr'];

// ── calls ───────────────────────────────────────────────────────────────────

async function read<T extends RedisReadResult['type']>(tabId: string, req: RedisReadRequest & { type: T }): Promise<DbResult<Extract<RedisReadResult, { type: T }>>> {
  const r = await withTab(tabId, (sid) => window.mc.db.redis.read(sid, req));
  return r as DbResult<Extract<RedisReadResult, { type: T }>>;
}

/**
 * Runs a write and reports the outcome in one place: true when it went through. A key that vanished or holds another type now
 * reloads the panel (`reload`); a refusal shows its text. Writes are never retried by themselves.
 */
async function write(tabId: string, w: RedisWrite, p: Pick<ValueProps, 'onChanged' | 'onReload'>, tr: Tr): Promise<{ changed: number; id?: string } | null> {
  const r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, w));
  const outcome = writeOutcome(r);
  switch (outcome.kind) {
    case 'done': p.onChanged(); return r.ok ? r.value : null;
    case 'reload':
      toast(outcome.why === 'notFound' ? tr('Klucz już nie istnieje') : outcome.why === 'wrongType' ? tr('Klucz zmienił typ - wczytano go ponownie') : tr('Element zmienił się w międzyczasie - wczytano listę ponownie'), 'error');
      p.onReload();
      return null;
    // A deadline passed (the write did not start) or a hang was cut: never retried by itself; a refresh shows what the key holds.
    case 'timeout': toast(tr('Serwer nie odpowiedział na czas. Odśwież, aby sprawdzić stan klucza, i spróbuj ponownie.'), 'error'); return null;
    case 'error': if (!r.ok) toast(resultText(r), 'error'); return null;
  }
}

async function readWhole(tabId: string, req: Parameters<typeof window.mc.db.redis.readItem>[1]): Promise<RedisBlob | null> {
  const r = await withTab(tabId, (sid) => window.mc.db.redis.readItem(sid, req));
  if (r.ok) return r.value;
  toast(resultText(r), 'error');
  return null;
}

/** A confirmed delete; the body ends with where it runs ("local redis · DB 3"). */
const confirmDelete = async (tr: Tr, title: string, body: string, where: string): Promise<boolean> =>
  (await askChoice(title, `${body}\n${where}`, [{ label: tr('Usuń'), value: 'delete', danger: true }])) === 'delete';

/** Items of a further SCAN page added to the loaded ones (a scan may return an item twice). */
function dedupe<T>(loaded: T[], page: T[], id: (t: T) => RedisData): T[] {
  const seen = new Set(loaded.map((t) => redisDataKey(id(t))));
  return [...loaded, ...page.filter((t) => { const k = redisDataKey(id(t)); if (seen.has(k)) return false; seen.add(k); return true; })];
}

/** Text typed into an editor as data (a binary value shown escaped cannot be typed back: hex is used for it). */
const asData = (text: string): RedisData => text;

// ── drafts ──────────────────────────────────────────────────────────────────
// What is typed survives the view unmounting (another tab in front, another key chosen): it is kept per tab in redisDrafts
// until it is saved, undone or the tab closes (which asks first).

/** The draft slot of a part of this key's view (the DB, the type and the key bytes are part of it). */
const slotOf = (p: ValueProps, type: string, part: string): string => draftSlot(refOf(p.tabId)?.db ?? 0, type, redisDataKey(p.keyName), part);

/** A state kept as a draft of the tab while `isDraft` says it holds something unsaved (an input of a new item: no save of its own). */
function useDraftState<T>(tabId: string, slot: string, initial: T, isDraft: (v: T) => boolean): [T, (v: T) => void, () => void] {
  const [value, setValue] = useState<T>(() => getDraft<T>(tabId, slot) ?? initial);
  const set = (v: T) => { setValue(v); putDraft(tabId, slot, isDraft(v) ? { value: v, save: null } : null); };
  const clear = () => { setValue(initial); putDraft(tabId, slot, null); };
  return [value, set, clear];
}

/** Which item a list view had open (by its bytes or index), restored after the view comes back; written once the first page arrived. */
function useOpenItem(p: ValueProps, type: string, current: string | null, loaded: boolean): string | undefined {
  const slot = slotOf(p, type, 'open');
  const [wanted] = useState(() => recall<string>(p.tabId, slot));
  useEffect(() => { if (loaded) remember(p.tabId, slot, current); }, [loaded, current]); // eslint-disable-line react-hooks/exhaustive-deps
  return wanted;
}

// ── shared layout ───────────────────────────────────────────────────────────

/**
 * The rows of a value with what is chosen or added below; the keyboard moves the chosen row (`sel`) with the arrows. While
 * something is open there, its buttons are the foot of the panel.
 */
function Items({ p, menu, end, search, count, row, more, onMore, loading, error, onRetry, editor, empty, sel, onSel, label, className = '' }: {
  p: ValueProps; menu?: readonly MenuItem[]; end?: ReactNode; search?: ReactNode; count: number; row: (i: number) => ReactNode; more: boolean; onMore: () => void; loading: boolean;
  error: string | null; onRetry: () => void; editor?: ReactNode; empty: string; sel: number | null; onSel: (i: number) => void; label: string; className?: string;
}) {
  const { tr } = useI18n();
  return (
    <ValueFrame p={p} menu={menu} end={end} isFootless={!!editor}>
      <div data-testid="redis-items" className={`redis-items ${className}`}>
        {search}
        {error && <Problem className="db-problem" action={{ id: 'retry', label: tr('Spróbuj ponownie'), onClick: onRetry }}>{error}</Problem>}
        <VirtualList count={count} row={row} active={sel} onMove={onSel} label={label}
          end={more ? <Button testId="redis-load-more" className="redis-load-more" variant="ghost" size="sm" loading={loading} onClick={onMore}>{tr('Wczytaj więcej')}</Button>
            : !count && !loading && !error && <p className="redis-none">{empty}</p>} />
        {editor}
      </div>
    </ValueFrame>
  );
}

/** What adds a row, in the foot. */
function AddButton({ label, title, onClick }: { label: string; title: string; onClick: () => void }) {
  return <Button testId="redis-add" variant="ghost" size="sm" icon="plus" title={title} aria-label={title} disabled={useOffline()} onClick={onClick}>{label}</Button>;
}

/** The search of a long hash or set: Enter searches; clearing the field shows every item again. */
function ItemSearch({ value, onChange, onSubmit, label }: { value: string; onChange: (v: string) => void; onSubmit: (query: string) => void; label: string }) {
  return (
    <div className="redis-item-search">
      <SearchField data-testid="redis-item-search" value={value} placeholder={label} aria-label={label} onChange={onChange} onClear={() => onSubmit('')} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmit(value); } }} />
    </div>
  );
}

/** What is open under the rows: the chosen item or a new one. Its value, one button that saves, and the rest in "...". */
function Editor({ title, menu, children, actions, onClose }: { title: ReactNode; menu?: readonly MenuItem[]; children: ReactNode; actions?: ReactNode; onClose: () => void }) {
  const { tr } = useI18n();
  return (
    <div data-testid="redis-editor" className="redis-editor" onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <div className="redis-editor-head">{title}<span className="redis-grow" /><MoreButton items={menu} size="sm" testId="redis-editor-more" /><IconButton size="sm" icon="close" label={tr('Zamknij')} onClick={onClose} /></div>
      <div className="redis-editor-body">{children}</div>
      {actions && <div className="redis-editor-foot" data-keeps-clear="">{actions}</div>}
    </div>
  );
}

/** Undo and save of an open item: nothing to undo, no button for it. */
function SaveButtons({ isDirty, disabled, onUndo, onSave }: { isDirty: boolean; disabled?: boolean; onUndo: () => void; onSave: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  return <>
    {isDirty && <Button variant="ghost" size="sm" onClick={onUndo}>{tr('Cofnij')}</Button>}
    <Button testId="redis-save" variant="primary" size="sm" disabled={!isDirty || disabled || offline} onClick={onSave}>{tr('Zapisz')}</Button>
  </>;
}

/** A value of a page that may have arrived cut: the editor loads it whole first. */
function useWhole(blob: RedisBlob | null, load: () => Promise<RedisBlob | null>): { value: RedisBlob | null; loading: boolean } {
  const [whole, setWhole] = useState<RedisBlob | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setWhole(null);
    if (!blob?.truncated) return;
    let live = true;
    setLoading(true);
    void load().then((v) => { if (live) { setWhole(v); setLoading(false); } });
    return () => { live = false; };
  }, [blob]); // eslint-disable-line react-hooks/exhaustive-deps
  return { value: blob?.truncated ? whole : blob, loading };
}

/**
 * The text editor of an item value (hash field, list element). Binary data is shown escaped and read-only. Line endings are kept:
 * a CRLF value is edited with LF and saved with CRLF again; a value with mixed line endings cannot round-trip through a textarea,
 * so it is read-only here.
 */
function useItemText(blob: RedisBlob | null, draft: { tabId: string; slot: string; save: (value: RedisData) => Promise<boolean> }): { shown: string; text: string | null; setText: (t: string | null) => void; canEdit: boolean; save: () => RedisData | null; note: string | null } {
  const { tr } = useI18n();
  const [text, setText] = useState<string | null>(() => getDraft<string>(draft.tabId, draft.slot) ?? null);
  const display = blob ? redisDataDisplay(blob.data) : '';
  const binary = !!blob && isBinaryData(blob.data);
  const eol = binary ? 'lf' : lineEndings(display);
  const canEdit = !!blob && !binary && eol !== 'mixed';
  const original = canEdit ? editorText(display) : display;
  // The edit is a draft of the tab while it differs from the loaded value (saved without the editor when the tab closes).
  useEffect(() => {
    if (!blob) return;
    const value = text === null || !canEdit || text === original ? null : savedText(text, eol);
    putDraft(draft.tabId, draft.slot, value === null ? null : { value: text, save: () => draft.save(value) });
  }, [text, blob]); // eslint-disable-line react-hooks/exhaustive-deps
  const note = binary ? tr('Wartość binarna - pokazano bajty spoza tekstu jako \\xHH')
    : eol === 'mixed' ? tr('Wartość ma mieszane końce linii (CR, LF, CRLF) - edycja tekstowa jest wyłączona, żeby ich nie zmienić. Użyj konsoli.')
      : null;
  return { shown: text ?? original, text, setText, canEdit, save: () => (text === null ? null : savedText(text, eol)), note };
}

function ValueBox({ item, readOnly }: { item: ReturnType<typeof useItemText>; readOnly: boolean }) {
  const { tr } = useI18n();
  return (
    <>
      {item.note && <p className="redis-note">{item.note}</p>}
      <Textarea testId="redis-value-text" className="redis-value-text" value={item.shown} readOnly={readOnly || !item.canEdit} spellCheck={false} aria-label={tr('Wartość')} onChange={item.setText} />
    </>
  );
}

// ── string ──────────────────────────────────────────────────────────────────

type StringMode = 'text' | 'json' | 'hex';
/** A string edit kept while the view is away: the view it was typed in, the text, the TTL choice and how much was loaded. */
interface StringDraft { mode: StringMode; text: string; keepTtl: boolean; maxBytes?: number }

/** Saves a string edit (from the editor, or from the tab's close question without it): true when the write went through. */
async function saveString(p: ValueProps, tr: Tr, d: { mode: StringMode; text: string; keepTtl: boolean; stored: string; eol: LineEndings }): Promise<boolean> {
  // existing: a key that expired or was deleted while the editor was open is not created again (notFound reloads the panel).
  const store = async (value: RedisData) => !!await write(p.tabId, { op: 'set', key: p.keyName, value, keepTtl: d.keepTtl, existing: true }, p, tr);
  if (d.mode === 'hex') {
    const value = redisDataFromHex(d.text);
    if (value === null) { toast(tr('Nieprawidłowy zapis szesnastkowy'), 'error'); return false; }
    return store(value);
  }
  if (d.mode === 'json') {
    // The stored formatting is kept; one that cannot be kept to the letter is not rewritten without asking.
    const plan = jsonSaveText(d.stored, d.text);
    if (plan.kind === 'invalid') { toast(tr('Nieprawidłowy JSON: {error}', { error: jsonError(d.text) ?? '' }), 'error'); return false; }
    if (plan.kind === 'save') return store(plan.text);
    const choice = await askChoice(tr('Jak zapisać JSON?'), `${tr('Zapisana wartość ma własne formatowanie. Zapis z widoku JSON je zmieni.')}\n${p.where}`, [
      { label: tr('Sformatowany'), value: 'pretty', primary: true }, { label: tr('Kompaktowy'), value: 'compact' },
    ]);
    if (choice === 'pretty') return store(plan.pretty);
    if (choice === 'compact') return store(plan.compact);
    return false;
  }
  const value = savedText(d.text, d.eol);
  return value === null ? false : store(value);
}

export function StringView({ hasExpiry, ...p }: ValueProps & { hasExpiry: boolean }) {
  const { tr } = useI18n();
  const slot = slotOf(p, 'string', 'value');
  const [kept] = useState(() => getDraft<StringDraft>(p.tabId, slot));
  const [blob, setBlob] = useState<RedisBlob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<StringMode>(kept?.mode ?? 'text');
  const [draft, setDraft] = useState<string | null>(kept?.text ?? null);
  const [keepTtl, setKeepTtl] = useState(kept?.keepTtl ?? true);
  const [busy, setBusy] = useState(false);
  const loadedMax = useRef<number | undefined>(kept?.maxBytes);
  /** `keep`: the first load of a view that comes back keeps the draft from before (and the view it was typed in). */
  const load = async (maxBytes?: number, keep = false) => {
    setError(null);
    const r = await read(p.tabId, { type: 'string', key: p.keyName, ...(maxBytes ? { maxBytes } : {}) });
    if (!r.ok) { setError(resultText(r)); return; }
    const v = r.value.value;
    loadedMax.current = maxBytes;
    setBlob(v);
    if (keep && getDraft(p.tabId, slot)) return;
    setDraft(null);
    const t = isBinaryData(v.data) ? null : v.data;
    setMode(t === null ? 'hex' : isJsonText(t) && lineEndings(t) === 'lf' ? 'json' : 'text');
  };
  useEffect(() => { void load(kept?.maxBytes, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const binary = !!blob && isBinaryData(blob.data);
  const stored = blob && !binary ? (blob.data as string) : '';
  // A textarea turns CR and CRLF into LF: CRLF text is edited with LF and saved with CRLF; mixed line endings only as hex.
  const eol = binary ? 'lf' : lineEndings(stored);
  const sourceText = useMemo(() => {
    if (!blob) return '';
    if (mode === 'hex') return blob.bytes <= HEX_EDIT_BYTES ? redisDataHex(blob.data) : '';
    if (binary) return redisDataDisplay(blob.data);
    return mode === 'json' ? formatJson(stored) ?? stored : editorText(stored);
  }, [blob, mode, binary, stored]);
  const text = draft ?? sourceText;
  const dirty = draft !== null && draft !== sourceText;
  const truncated = !!blob?.truncated;
  const textBlocked = mode !== 'hex' && (binary || eol === 'mixed' || (mode === 'json' && eol !== 'lf'));
  const editable = !!blob && !p.readOnly && !truncated && !textBlocked && !(mode === 'hex' && blob.bytes > HEX_EDIT_BYTES);
  // An unsaved edit is a draft of the tab (kept while another tab is in front, asked about when the tab closes or the app quits).
  useEffect(() => {
    if (!blob) return;
    if (!dirty || !editable || draft === null) { putDraft(p.tabId, slot, null); return; }
    const d = { mode, text: draft, keepTtl, stored, eol };
    putDraft<StringDraft>(p.tabId, slot, { value: { mode, text: draft, keepTtl, maxBytes: loadedMax.current }, save: () => saveString(p, tr, d) });
  }, [blob, draft, mode, keepTtl, dirty, editable]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!blob) return (
    <ValueFrame p={p}>
      {error ? <Problem className="db-problem" action={{ id: 'retry', label: tr('Spróbuj ponownie'), onClick: () => void load(kept?.maxBytes, true) }}>{error}</Problem> : <Skeleton className="redis-value-wait" lines={4} />}
    </ValueFrame>
  );
  const jsonProblem = mode === 'json' ? jsonError(text) : null;
  const switchMode = (next: StringMode) => {
    if (next === mode) return;
    // An edit goes along to the other view when it can be expressed there; else the stored value is shown again.
    if (draft !== null && dirty && eol === 'lf') {
      if (next === 'hex' && mode !== 'hex') setDraft(redisDataHex(asData(draft)));
      else if (mode === 'hex') { const d = redisDataFromHex(draft); setDraft(d !== null && !isBinaryData(d) && lineEndings(d) === 'lf' ? (next === 'json' ? formatJson(d) ?? d : d) : null); }
      else if (next === 'json') setDraft(formatJson(draft) ?? draft);
    } else setDraft(null);
    setMode(next);
  };
  const save = async () => {
    setBusy(true);
    const ok = await saveString(p, tr, { mode, text, keepTtl, stored, eol });
    setBusy(false);
    if (ok) { putDraft(p.tabId, slot, null); toast(tr('Zapisano')); void load(loadedMax.current); }
  };
  return (
    <ValueFrame p={p}
      menu={[
        { id: 'copy-value', label: tr('Kopiuj wartość'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(blob.data)) },
        { separator: true },
        // Binary data has no JSON view.
        ...([['text', tr('Tekst')], ...(binary ? [] : [['json', 'JSON']]), ['hex', 'Hex']] as [StringMode, string][]).map(([id, label]) => ({ id: `redis-mode-${id}`, label, checked: mode === id, onSelect: () => switchMode(id) })),
      ]}
      end={editable && dirty && <>
        {hasExpiry && <Checkbox checked={keepTtl} onChange={setKeepTtl} label={tr('Zachowaj czas wygaśnięcia')} />}
        <SaveButtons isDirty disabled={busy} onUndo={() => setDraft(null)} onSave={() => void save()} />
      </>}>
      <div data-testid="redis-string" data-mode={mode} className="redis-string">
        {error && <Problem className="db-problem">{error}</Problem>}
        {truncated && (
          <Problem testId="redis-note" className="db-problem" mark={<Icon name="info" size={16} />} announce={false}
            action={blob.bytes <= 16 * 1024 * 1024 ? { id: 'load-whole', label: tr('Wczytaj całość'), onClick: () => void load(16 * 1024 * 1024) } : undefined}>
            {tr('Pokazano pierwsze {shown} z {total}. Edycja jest wyłączona.', { shown: formatBytes(redisDataHex(blob.data, '').length / 2), total: formatBytes(blob.bytes) })}
          </Problem>
        )}
        {!p.readOnly && !truncated && textBlocked && !binary && (
          <Problem testId="redis-note" className="db-problem" mark={<Icon name="info" size={16} />} announce={false} action={{ id: 'edit-hex', label: tr('Edytuj jako Hex'), onClick: () => switchMode('hex') }}>
            {eol === 'mixed' ? tr('Wartość ma mieszane końce linii (CR, LF, CRLF) - edytuj ją jako Hex, żeby ich nie zmienić.') : tr('Wartość z końcami linii CRLF edytuj w widoku Tekst lub Hex.')}
          </Problem>
        )}
        {mode === 'hex' && blob.bytes > HEX_EDIT_BYTES
          ? <pre className="redis-hexdump">{hexDump(blob.data).join('\n')}</pre>
          : <ValueText testId="redis-string-text" text={text} isJson={mode === 'json'} label={tr('Wartość')} onChange={editable ? setDraft : undefined} />}
        {jsonProblem && <p data-testid="redis-error-text" className="redis-note is-danger" role="status">{tr('Nieprawidłowy JSON')}</p>}
      </div>
    </ValueFrame>
  );
}

// ── hash ────────────────────────────────────────────────────────────────────

export function HashView(p: ValueProps) {
  const { tr } = useI18n();
  const [entries, setEntries] = useState<RedisHashEntry[]>([]);
  const [searched, setSearched] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const addSlot = slotOf(p, 'hash', 'add');
  const [adding, setAdding] = useState(() => getDraft(p.tabId, addSlot) !== undefined);
  const [loaded, setLoaded] = useState(false);
  const token = useRef(0);
  const current = sel !== null ? entries[sel] : undefined;
  const wanted = useOpenItem(p, 'hash', current ? redisDataKey(current.field) : null, loaded);
  const load = async (reset: boolean, first = false, query = search) => {
    const t = ++token.current;
    setLoading(true); setError(null);
    const r = await read(p.tabId, { type: 'hash', key: p.keyName, cursor: reset ? '0' : cursor ?? '0', count: PAGE, match: containsPattern(query) });
    if (t !== token.current) return;
    setLoading(false);
    if (!r.ok) { setError(resultText(r)); return; }
    setEntries((cur) => (reset ? r.value.entries : dedupe(cur, r.value.entries, (e) => e.field)));
    setSearched(query.trim() !== '');
    setCursor(r.value.cursor);
    // The field that was open before the view went away opens again (with its unsaved text).
    if (reset) { const i = first && wanted ? r.value.entries.findIndex((e) => redisDataKey(e.field) === wanted) : -1; setSel(i >= 0 && !adding ? i : null); }
    setLoaded(true);
  };
  useEffect(() => { void load(true, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const closeAdd = () => { setAdding(false); putDraft(p.tabId, addSlot, null); };
  /** What was typed for a new one waits behind its "+". */
  const pick = (i: number) => { setSel(i); setAdding(false); };
  return (
    <Items p={p} loading={loading} error={error} onRetry={() => void load(true)} count={entries.length} more={cursor !== null && cursor !== '0'} onMore={() => void load(false)} empty={tr(searched ? 'Nic nie pasuje' : 'Brak pól')}
      sel={sel} onSel={pick} label={tr('Pole')}
      search={(p.length >= LONG || search !== '') && <ItemSearch value={search} onChange={setSearch} onSubmit={(q) => void load(true, false, q)} label={tr('Szukaj pól')} />}
      end={!p.readOnly && <AddButton label={tr('Pole')} title={tr('Dodaj pole')} onClick={() => { setAdding(true); setSel(null); }} />}
      row={(i) => {
        const e = entries[i];
        return (
          <div data-testid={`redis-item-${i}`} className={cx('ui-row redis-item two', i === sel && 'is-selected')} onClick={() => pick(i)}>
            <DataText data={e.field} className="redis-item-field" />
            <span data-testid="redis-entry-value" className="redis-item-value">{preview(e.value.data)}{e.value.truncated ? <span className="redis-cut"> ({formatBytes(e.value.bytes)})</span> : null}</span>
          </div>
        );
      }}
      editor={adding ? <AddPair title={tr('Dodaj pole')} tabId={p.tabId} slot={addSlot} first={tr('Pole')} second={tr('Wartość')} onClose={closeAdd} onAdd={async (field, value) => {
        const r = await write(p.tabId, { op: 'hset', key: p.keyName, field, value, onlyNew: true, existing: true }, p, tr);
        if (!r) return false;
        if (r.changed === 0) { toast(tr('Takie pole już istnieje'), 'error'); return false; }
        void load(true); return true;
      }} />
        // Keyed by the field's bytes: two binary-named fields never share an editor (and its unsaved text).
        : current ? <HashEditor key={redisDataKey(current.field)} p={p} entry={current} onClose={() => setSel(null)} onDone={() => void load(true)} /> : undefined}
    />
  );
}

function HashEditor({ p, entry, onClose, onDone }: { p: ValueProps; entry: RedisHashEntry; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  const whole = useWhole(entry.value, () => readWhole(p.tabId, { type: 'hash', key: p.keyName, field: entry.field }));
  const slot = slotOf(p, 'hash', `f:${redisDataKey(entry.field)}`);
  const store = async (value: RedisData) => !!await write(p.tabId, { op: 'hset', key: p.keyName, field: entry.field, value, existing: true }, p, tr);
  const item = useItemText(whole.value, { tabId: p.tabId, slot, save: store });
  const save = async () => {
    const value = item.save();
    if (value === null) return;
    if (await store(value)) { putDraft(p.tabId, slot, null); item.setText(null); toast(tr('Zapisano')); onDone(); }
  };
  const remove = async () => {
    if (!await confirmDelete(tr, tr('Usunąć pole?'), redisDataDisplay(entry.field), p.where)) return;
    if (await write(p.tabId, { op: 'hdel', key: p.keyName, fields: [entry.field] }, p, tr)) onDone();
  };
  return (
    <Editor title={<DataText data={entry.field} className="redis-strong" />} onClose={onClose}
      menu={[
        { id: 'copy-value', label: tr('Kopiuj wartość'), disabled: !whole.value, onSelect: () => window.mc.clipboardWrite(redisDataDisplay(whole.value!.data)) },
        ...(p.readOnly ? [] : [{ id: 'redis-delete-item', label: tr('Usuń pole'), danger: true, disabled: offline, onSelect: () => void remove() }]),
      ]}
      actions={!p.readOnly && <SaveButtons isDirty={item.text !== null} disabled={whole.loading || !item.canEdit} onUndo={() => item.setText(null)} onSave={() => void save()} />}>
      {whole.loading ? <Skeleton lines={2} /> : <ValueBox item={item} readOnly={p.readOnly} />}
    </Editor>
  );
}

function AddPair({ title, tabId, slot, first, second, onAdd, onClose, secondCheck }: {
  title: string; tabId: string; slot: string; first: string; second: string; onAdd: (a: string, b: string) => Promise<boolean>; onClose: () => void; secondCheck?: (b: string) => string | null;
}) {
  const { tr } = useI18n();
  const offline = useOffline();
  // What is typed is a draft of the tab (an input of a new item: "Save" on closing the tab drops it).
  const [pair, setPair] = useDraftState<[string, string]>(tabId, slot, ['', ''], ([x, y]) => !!(x || y));
  const [a, b] = pair;
  const setA = (v: string) => setPair([v, b]);
  const setB = (v: string) => setPair([a, v]);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!a) { setError(tr('Podaj nazwę pola')); return; }
    const problem = secondCheck?.(b) ?? null;
    if (problem) { setError(problem); return; }
    if (await onAdd(a, b)) onClose();
  };
  return (
    <Editor title={<strong className="redis-strong">{title}</strong>} onClose={onClose} actions={<>
      {error && <span className="redis-error-text" role="alert">{error}</span>}
      <Button testId="redis-add-save" variant="primary" size="sm" disabled={offline} onClick={() => void submit()}>{tr('Dodaj')}</Button>
    </>}>
      <div className="redis-two">
        <Field label={first}><Input testId="redis-add-first" autoFocus value={a} onChange={setA} /></Field>
        <Field label={second}><Input testId="redis-add-second" value={b} onChange={setB} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} /></Field>
      </div>
    </Editor>
  );
}

// ── list ────────────────────────────────────────────────────────────────────

export function ListView(p: ValueProps) {
  const { tr } = useI18n();
  const offline = useOffline();
  const pushSlot = slotOf(p, 'list', 'push');
  const [items, setItems] = useState<RedisBlob[]>([]);
  const [length, setLength] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [push, setPush, clearPush] = useDraftState(p.tabId, pushSlot, '', (v) => v !== '');
  const [opened, setOpened] = useState<null | 'add' | 'remove'>(() => (getDraft(p.tabId, pushSlot) !== undefined ? 'add' : null));
  const [loaded, setLoaded] = useState(false);
  const token = useRef(0);
  const wanted = useOpenItem(p, 'list', sel !== null ? String(sel) : null, loaded);
  const load = async (reset: boolean, first = false) => {
    const t = ++token.current;
    setLoading(true); setError(null);
    const r = await read(p.tabId, { type: 'list', key: p.keyName, start: reset ? 0 : items.length, count: PAGE });
    if (t !== token.current) return;
    setLoading(false);
    if (!r.ok) { setError(resultText(r)); return; }
    setItems((cur) => (reset ? r.value.items : [...cur, ...r.value.items]));
    setLength(r.value.length);
    // The element that was open before the view went away opens again (with its unsaved text).
    if (reset) { const i = first && wanted !== undefined ? Number(wanted) : -1; setSel(i >= 0 && i < r.value.items.length && opened !== 'add' ? i : null); }
    setLoaded(true);
  };
  useEffect(() => { void load(true, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const doPush = async (op: 'lpush' | 'rpush') => {
    if (await write(p.tabId, { op, key: p.keyName, items: [push], existing: true }, p, tr)) { clearPush(); setOpened(null); void load(true); }
  };
  const current = sel !== null ? items[sel] : undefined;
  /** What was typed for a new one waits behind its "+": only the cross and a write let it go. */
  const pick = (i: number) => { setSel(i); setOpened(null); };
  return (
    <Items p={p} loading={loading} error={error} onRetry={() => void load(true)} count={items.length} more={items.length < length} onMore={() => void load(false)} empty={tr('Lista jest pusta')}
      sel={sel} onSel={pick} label={tr('Element')}
      menu={p.readOnly ? undefined : [{ id: 'redis-remove-value', label: tr('Usuń wg wartości…'), disabled: offline, onSelect: () => { setOpened('remove'); setSel(null); } }]}
      end={!p.readOnly && <AddButton label={tr('Element')} title={tr('Dodaj element')} onClick={() => { setOpened('add'); setSel(null); }} />}
      row={(i) => (
        <div data-testid={`redis-item-${i}`} className={cx('ui-row redis-item idx', i === sel && 'is-selected')} onClick={() => pick(i)}>
          <span className="redis-item-index">{i}</span>
          <span data-testid="redis-entry-value" className="redis-item-value">{preview(items[i].data)}{items[i].truncated ? <span className="redis-cut"> ({formatBytes(items[i].bytes)})</span> : null}</span>
        </div>
      )}
      editor={opened === 'remove' ? <RemoveByValue p={p} onClose={() => setOpened(null)} onDone={() => void load(true)} />
        : opened === 'add' ? (
          <Editor title={<strong className="redis-strong">{tr('Dodaj element')}</strong>} onClose={() => { clearPush(); setOpened(null); }} actions={<>
            <Button testId="redis-lpush" variant="ghost" size="sm" disabled={offline} onClick={() => void doPush('lpush')}>{tr('Dodaj na początek')}</Button>
            <Button testId="redis-rpush" variant="primary" size="sm" disabled={offline} onClick={() => void doPush('rpush')}>{tr('Dodaj na koniec')}</Button>
          </>}>
            <Input testId="redis-push-input" autoFocus value={push} aria-label={tr('Nowy element')} onChange={setPush} onKeyDown={(e) => { if (e.key === 'Enter') void doPush('rpush'); }} />
          </Editor>
        )
        : current && sel !== null ? <ListEditor key={sel} p={p} index={sel} blob={current} onClose={() => setSel(null)} onDone={() => void load(true)} /> : undefined}
    />
  );
}

function ListEditor({ p, index, blob, onClose, onDone }: { p: ValueProps; index: number; blob: RedisBlob; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  const whole = useWhole(blob, () => readWhole(p.tabId, { type: 'list', key: p.keyName, index }));
  // The element must still hold what was loaded (else someone changed the list meanwhile: conflict).
  const expected = whole.value && !whole.value.truncated ? whole.value.data : undefined;
  const slot = slotOf(p, 'list', `i:${index}`);
  const store = async (value: RedisData) => !!await write(p.tabId, { op: 'lset', key: p.keyName, index, value, ...(expected !== undefined ? { expected } : {}) }, p, tr);
  const item = useItemText(whole.value, { tabId: p.tabId, slot, save: store });
  const save = async () => {
    const value = item.save();
    if (value === null) return;
    if (await store(value)) { putDraft(p.tabId, slot, null); item.setText(null); toast(tr('Zapisano')); onDone(); }
  };
  const remove = async () => {
    if (expected === undefined || !await confirmDelete(tr, tr('Usunąć element {index}?', { index }), preview(expected, 200), p.where)) return;
    if (await write(p.tabId, { op: 'ldel', key: p.keyName, index, expected }, p, tr)) onDone();
  };
  return (
    <Editor title={<strong className="redis-strong">{tr('Element {index}', { index })}</strong>} onClose={onClose}
      menu={[
        { id: 'copy-value', label: tr('Kopiuj wartość'), disabled: !whole.value, onSelect: () => window.mc.clipboardWrite(redisDataDisplay(whole.value!.data)) },
        ...(p.readOnly ? [] : [{ id: 'redis-delete-item', label: tr('Usuń element'), danger: true, disabled: expected === undefined || offline, onSelect: () => void remove() }]),
      ]}
      actions={!p.readOnly && <SaveButtons isDirty={item.text !== null} disabled={whole.loading || !item.canEdit} onUndo={() => item.setText(null)} onSave={() => void save()} />}>
      {whole.loading ? <Skeleton lines={2} /> : <ValueBox item={item} readOnly={p.readOnly} />}
    </Editor>
  );
}

function RemoveByValue({ p, onClose, onDone }: { p: ValueProps; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  const [value, setValue] = useState('');
  const [which, setWhich] = useState<'all' | 'first' | 'last'>('all');
  const whichText = which === 'all' ? tr('Wszystkie') : which === 'first' ? tr('Pierwszy od początku') : tr('Pierwszy od końca');
  const submit = async () => {
    // LREM removes at once: asked first with the value and the direction.
    const ok = await askChoice(tr('Usunąć elementy o tej wartości?'), `${tr('Wartość: {value}', { value: preview(value, 200) || '""' })}\n${tr('Które: {which}', { which: whichText })}\n${p.where}`, [
      { label: tr('Usuń'), value: 'delete', danger: true },
    ]);
    if (ok !== 'delete') return;
    const count = which === 'all' ? 0 : which === 'first' ? 1 : -1;
    const r = await write(p.tabId, { op: 'lrem', key: p.keyName, count, value }, p, tr);
    if (r) { toast(tr('Usunięto elementów: {count}', { count: r.changed })); onDone(); onClose(); }
  };
  return (
    <Editor title={<strong className="redis-strong">{tr('Usuń elementy o wartości')}</strong>} onClose={onClose}
      actions={<Button variant="danger" size="sm" disabled={offline} onClick={() => void submit()}>{tr('Usuń…')}</Button>}>
      <Input autoFocus value={value} placeholder={tr('Wartość')} aria-label={tr('Wartość')} onChange={setValue} />
      <SegmentedControl testId="redis-seg" className="redis-seg" size="sm" wrap ariaLabel={tr('Usuń elementy o wartości')} value={which} onChange={setWhich}
        options={[{ value: 'all', label: tr('Wszystkie') }, { value: 'first', label: tr('Pierwszy od początku') }, { value: 'last', label: tr('Pierwszy od końca') }]} />
    </Editor>
  );
}

// ── set ─────────────────────────────────────────────────────────────────────

export function SetView(p: ValueProps) {
  const { tr } = useI18n();
  const offline = useOffline();
  const [members, setMembers] = useState<RedisData[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const addSlot = slotOf(p, 'set', 'add');
  const [add, setAdd, clearAdd] = useDraftState(p.tabId, addSlot, '', (v) => v !== '');
  const [adding, setAdding] = useState(() => getDraft(p.tabId, addSlot) !== undefined);
  const [searched, setSearched] = useState(false);
  const token = useRef(0);
  const load = async (reset: boolean, query = search) => {
    const t = ++token.current;
    setLoading(true); setError(null);
    const r = await read(p.tabId, { type: 'set', key: p.keyName, cursor: reset ? '0' : cursor ?? '0', count: PAGE, match: containsPattern(query) });
    if (t !== token.current) return;
    setLoading(false);
    if (!r.ok) { setError(resultText(r)); return; }
    setMembers((cur) => (reset ? r.value.members : dedupe(cur, r.value.members, (m) => m)));
    setSearched(query.trim() !== '');
    setCursor(r.value.cursor);
    if (reset) setSel(null);
  };
  useEffect(() => { void load(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const closeAdd = () => { clearAdd(); setAdding(false); };
  /** What was typed for a new one waits behind its "+". */
  const pick = (i: number) => { setSel(i); setAdding(false); };
  const doAdd = async () => {
    if (!add) return;
    const r = await write(p.tabId, { op: 'sadd', key: p.keyName, members: [add], existing: true }, p, tr);
    if (r) { if (r.changed === 0) toast(tr('Ten element już jest w zbiorze')); closeAdd(); void load(true); }
  };
  const remove = async (m: RedisData) => {
    if (!await confirmDelete(tr, tr('Usunąć element?'), preview(m, 200), p.where)) return;
    if (await write(p.tabId, { op: 'srem', key: p.keyName, members: [m] }, p, tr)) void load(true);
  };
  const current = sel !== null ? members[sel] : undefined;
  return (
    <Items p={p} loading={loading} error={error} onRetry={() => void load(true)} count={members.length} more={cursor !== null && cursor !== '0'} onMore={() => void load(false)} empty={tr(searched ? 'Nic nie pasuje' : 'Zbiór jest pusty')}
      sel={sel} onSel={pick} label={tr('Element')}
      search={(p.length >= LONG || search !== '') && <ItemSearch value={search} onChange={setSearch} onSubmit={(q) => void load(true, q)} label={tr('Szukaj elementów')} />}
      end={!p.readOnly && <AddButton label={tr('Element')} title={tr('Dodaj element')} onClick={() => { setAdding(true); setSel(null); }} />}
      row={(i) => (
        <div data-testid={`redis-item-${i}`} className={cx('ui-row redis-item', i === sel && 'is-selected')} onClick={() => pick(i)}>
          <DataText data={members[i]} testId="redis-entry-value" className="redis-item-value" />
        </div>
      )}
      editor={adding ? (
        <Editor title={<strong className="redis-strong">{tr('Dodaj element')}</strong>} onClose={closeAdd} actions={<Button testId="redis-add-save" variant="primary" size="sm" disabled={!add || offline} onClick={() => void doAdd()}>{tr('Dodaj')}</Button>}>
          <Input testId="redis-add-member" autoFocus value={add} aria-label={tr('Nowy element')} onChange={setAdd} onKeyDown={(e) => { if (e.key === 'Enter') void doAdd(); }} />
        </Editor>
      ) : current !== undefined ? (
        <Editor title={<DataText data={current} className="redis-strong" />} onClose={() => setSel(null)} menu={[
          { id: 'copy-value', label: tr('Kopiuj wartość'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(current)) },
          ...(p.readOnly ? [] : [{ id: 'redis-delete-item', label: tr('Usuń element'), danger: true, disabled: offline, onSelect: () => void remove(current) }]),
        ]}><Textarea testId="redis-value-text" className="redis-value-text" readOnly aria-label={tr('Wartość')} value={redisDataDisplay(current)} onChange={() => undefined} /></Editor>
      ) : undefined}
    />
  );
}

// ── sorted set ──────────────────────────────────────────────────────────────

export function ZsetView(p: ValueProps) {
  const { tr } = useI18n();
  const [entries, setEntries] = useState<RedisZsetEntry[]>([]);
  const [length, setLength] = useState(0);
  const [rev, setRev] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const addSlot = slotOf(p, 'zset', 'add');
  const [adding, setAdding] = useState(() => getDraft(p.tabId, addSlot) !== undefined);
  const [loaded, setLoaded] = useState(false);
  const token = useRef(0);
  const current = sel !== null ? entries[sel] : undefined;
  const wanted = useOpenItem(p, 'zset', current ? redisDataKey(current.member) : null, loaded);
  const load = async (reset: boolean, desc = rev, first = false) => {
    const t = ++token.current;
    setLoading(true); setError(null);
    const r = await read(p.tabId, { type: 'zset', key: p.keyName, start: reset ? 0 : entries.length, count: PAGE, rev: desc });
    if (t !== token.current) return;
    setLoading(false);
    if (!r.ok) { setError(resultText(r)); return; }
    setEntries((cur) => (reset ? r.value.entries : [...cur, ...r.value.entries]));
    setLength(r.value.length);
    // The member that was open before the view went away opens again (with its unsaved score).
    if (reset) { const i = first && wanted ? r.value.entries.findIndex((e) => redisDataKey(e.member) === wanted) : -1; setSel(i >= 0 && !adding ? i : null); }
    setLoaded(true);
  };
  useEffect(() => { void load(true, rev, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const closeAdd = () => { setAdding(false); putDraft(p.tabId, addSlot, null); };
  /** What was typed for a new one waits behind its "+". */
  const pick = (i: number) => { setSel(i); setAdding(false); };
  return (
    <Items p={p} loading={loading} error={error} onRetry={() => void load(true)} count={entries.length} more={entries.length < length} onMore={() => void load(false)} empty={tr('Zbiór jest pusty')}
      sel={sel} onSel={pick} label={tr('Element')}
      menu={[{ id: 'redis-sort', label: tr('Wynik: malejąco'), checked: rev, onSelect: () => { setRev(!rev); void load(true, !rev); } }]}
      end={!p.readOnly && <AddButton label={tr('Element')} title={tr('Dodaj element')} onClick={() => { setAdding(true); setSel(null); }} />}
      row={(i) => (
        <div data-testid={`redis-item-${i}`} data-kind="zset" className={cx('ui-row redis-item zset', i === sel && 'is-selected')} onClick={() => pick(i)}>
          <span className="redis-item-index">{rev ? length - 1 - i : i}</span>
          <DataText data={entries[i].member} testId="redis-entry-value" className="redis-item-value" />
          <span className="redis-item-score">{entries[i].score}</span>
        </div>
      )}
      editor={adding ? <AddPair title={tr('Dodaj element')} tabId={p.tabId} slot={addSlot} first={tr('Element')} second={tr('Wynik')} onClose={closeAdd} secondCheck={(s) => (validScore(s) ? null : tr('Nieprawidłowy wynik'))}
        onAdd={async (member, score) => {
          // nx: adding never overwrites the score of a member that is already there.
          const r = await write(p.tabId, { op: 'zadd', key: p.keyName, entries: [[member, score.trim()]], mode: 'nx', existing: true }, p, tr);
          if (!r) return false;
          if (r.changed === 0) { toast(tr('Ten element już istnieje'), 'error'); return false; }
          void load(true); return true;
        }} />
        : current ? <ZsetEditor key={`${sel}:${current.score}`} p={p} entry={current} onClose={() => setSel(null)} onDone={() => void load(true)} /> : undefined}
    />
  );
}

function ZsetEditor({ p, entry, onClose, onDone }: { p: ValueProps; entry: RedisZsetEntry; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  const slot = slotOf(p, 'zset', `m:${redisDataKey(entry.member)}`);
  const [score, setScoreState] = useState(() => getDraft<string>(p.tabId, slot) ?? entry.score);
  const store = async (value: string): Promise<boolean> => {
    if (!validScore(value)) { toast(tr('Nieprawidłowy wynik'), 'error'); return false; }
    return !!await write(p.tabId, { op: 'zadd', key: p.keyName, entries: [[entry.member, value.trim()]], mode: 'xx', existing: true }, p, tr);
  };
  // A changed score is a draft of the tab (saved without the editor when the tab closes and the user chooses Save).
  const setScore = (v: string) => { setScoreState(v); putDraft(p.tabId, slot, v !== entry.score ? { value: v, save: () => store(v) } : null); };
  const save = async () => {
    if (await store(score)) { putDraft(p.tabId, slot, null); toast(tr('Zapisano')); onDone(); }
  };
  const remove = async () => {
    if (!await confirmDelete(tr, tr('Usunąć element?'), preview(entry.member, 200), p.where)) return;
    if (await write(p.tabId, { op: 'zrem', key: p.keyName, members: [entry.member] }, p, tr)) onDone();
  };
  return (
    <Editor title={<DataText data={entry.member} className="redis-strong" />} onClose={onClose}
      menu={[
        { id: 'copy-value', label: tr('Kopiuj wartość'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(entry.member)) },
        ...(p.readOnly ? [] : [{ id: 'redis-delete-item', label: tr('Usuń element'), danger: true, disabled: offline, onSelect: () => void remove() }]),
      ]}
      actions={!p.readOnly && <SaveButtons isDirty={score !== entry.score} onUndo={() => setScore(entry.score)} onSave={() => void save()} />}>
      <Field label={tr('Wynik')}>
        <Input testId="redis-score-input" value={score} readOnly={p.readOnly} onChange={setScore} onKeyDown={(e) => { if (e.key === 'Enter' && !offline) void save(); }} />
      </Field>
    </Editor>
  );
}

// ── stream ──────────────────────────────────────────────────────────────────

export function StreamView(p: ValueProps) {
  const { tr } = useI18n();
  const offline = useOffline();
  const [entries, setEntries] = useState<RedisStreamEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [length, setLength] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const addSlot = slotOf(p, 'stream', 'add');
  const [dialog, setDialog] = useState<null | 'add' | 'trim'>(() => (getDraft(p.tabId, addSlot) !== undefined ? 'add' : null));
  const token = useRef(0);
  const load = async (reset: boolean) => {
    const t = ++token.current;
    setLoading(true); setError(null);
    // Newest first: XREVRANGE from the end ("+") down to the start ("-").
    const r = await read(p.tabId, { type: 'stream', key: p.keyName, start: reset ? '+' : next ?? '+', end: '-', count: 100, rev: true });
    if (t !== token.current) return;
    setLoading(false);
    if (!r.ok) { setError(resultText(r)); return; }
    setEntries((cur) => (reset ? r.value.entries : [...cur, ...r.value.entries]));
    setNext(r.value.next);
    setLength(r.value.length);
    if (reset) setSel(null);
  };
  useEffect(() => { void load(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const current = sel !== null ? entries[sel] : undefined;
  const remove = async (e: RedisStreamEntry) => {
    if (!await confirmDelete(tr, tr('Usunąć wpis?'), e.id, p.where)) return;
    if (await write(p.tabId, { op: 'xdel', key: p.keyName, ids: [e.id] }, p, tr)) void load(true);
  };
  return (
    <>
      <Items p={p} loading={loading} error={error} onRetry={() => void load(true)} count={entries.length} more={next !== null && entries.length < length} onMore={() => void load(false)} empty={tr('Strumień jest pusty')}
        sel={sel} onSel={setSel} label={tr('Wpis')} className="redis-stream"
        menu={p.readOnly ? undefined : [{ id: 'redis-trim', label: tr('Przytnij…'), disabled: offline, onSelect: () => setDialog('trim') }]}
        end={!p.readOnly && <AddButton label={tr('Wpis')} title={tr('Dodaj wpis')} onClick={() => setDialog('add')} />}
        row={(i) => {
          const e = entries[i];
          return (
            <div data-testid={`redis-item-${i}`} className={cx('ui-row redis-item two', i === sel && 'is-selected')} onClick={() => setSel(i)}>
              <span className="redis-item-field redis-mono">{e.id}</span>
              <span data-testid="redis-entry-value" className="redis-item-value">{e.fields.map((f) => `${redisDataDisplay(f.field)}=${preview(f.value.data, 80)}`).join('  ')}</span>
            </div>
          );
        }}
        editor={current ? (
          <Editor title={<span className="redis-mono redis-strong">{current.id}</span>} onClose={() => setSel(null)}
            menu={p.readOnly ? undefined : [{ id: 'redis-delete-item', label: tr('Usuń wpis'), danger: true, disabled: offline, onSelect: () => void remove(current) }]}>
            <dl className="ui-facts">
              {current.fields.map((f, i) => <Fragment key={i}><dt><DataText data={f.field} /></dt><dd><DataText data={f.value.data} />{f.value.truncated && <span className="redis-cut"> ({formatBytes(f.value.bytes)})</span>}</dd></Fragment>)}
            </dl>
          </Editor>
        ) : undefined}
      />
      {dialog === 'add' && <StreamAddDialog p={p} slot={addSlot} onClose={() => { putDraft(p.tabId, addSlot, null); setDialog(null); }} onDone={() => { putDraft(p.tabId, addSlot, null); setDialog(null); void load(true); }} />}
      {dialog === 'trim' && <StreamTrimDialog p={p} length={length} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void load(true); }} />}
    </>
  );
}

interface StreamAddDraft { id: string; fields: Array<[string, string]> }

function StreamAddDialog({ p, slot, onClose, onDone }: { p: ValueProps; slot: string; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  // The new entry being typed is a draft of the tab (an input of a new item: "Save" on closing the tab drops it).
  const [form, setForm] = useDraftState<StreamAddDraft>(p.tabId, slot, { id: '*', fields: [['', '']] }, (d) => d.id !== '*' || d.fields.some(([f, v]) => !!(f || v)));
  const { id, fields } = form;
  const setId = (v: string) => setForm({ id: v, fields });
  const setFields = (fn: (f: Array<[string, string]>) => Array<[string, string]>) => setForm({ id, fields: fn(fields) });
  const [error, setError] = useState<string | null>(null);
  const set = (i: number, j: 0 | 1, v: string) => setFields((f) => f.map((pair, k): [string, string] => (k === i ? (j === 0 ? [v, pair[1]] : [pair[0], v]) : pair)));
  const submit = async () => {
    const pairs = fields.filter(([f]) => f);
    if (!pairs.length) { setError(tr('Podaj nazwę pola')); return; }
    if (!validNewStreamId(id)) { setError(tr('Nieprawidłowy identyfikator wpisu')); return; }
    const r = await write(p.tabId, { op: 'xadd', key: p.keyName, id: id.trim(), fields: pairs, existing: true }, p, tr);
    if (r) { toast(tr('Dodano wpis {id}', { id: r.id ?? '' })); onDone(); }
  };
  return (
    <RedisDialog title={tr('Nowy wpis strumienia')} onClose={onClose} actions={<>
      <Button size="sm" onClick={onClose}>{tr('Anuluj')}</Button>
      <Button testId="redis-xadd" variant="primary" size="sm" disabled={offline} onClick={() => void submit()}>{tr('Dodaj')}</Button>
    </>}>
      <Field label={tr('Identyfikator (* = nadany przez serwer)')}><Input className="redis-mono" value={id} onChange={setId} /></Field>
      {fields.map(([f, v], i) => (
        <div className="redis-two" key={i}>
          <Input testId="redis-xadd-field" autoFocus={i === 0} value={f} placeholder={tr('Pole')} aria-label={tr('Pole')} onChange={(v) => set(i, 0, v)} />
          <Input testId="redis-xadd-value" value={v} placeholder={tr('Wartość')} aria-label={tr('Wartość')} onChange={(v) => set(i, 1, v)} />
        </div>
      ))}
      <Button variant="ghost" size="sm" className="redis-add-field" icon="plus" onClick={() => setFields((f) => [...f, ['', '']])}>{tr('Dodaj pole')}</Button>
      {error && <p className="redis-error-text" role="alert">{error}</p>}
    </RedisDialog>
  );
}

function StreamTrimDialog({ p, length, onClose, onDone }: { p: ValueProps; length: number; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const offline = useOffline();
  const [strategy, setStrategy] = useState<'maxlen' | 'minid'>('maxlen');
  const [threshold, setThreshold] = useState('');
  const [approx, setApprox] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const t = threshold.trim();
    if (strategy === 'maxlen' ? !/^\d+$/.test(t) : !validNewStreamId(t) || t.includes('*')) { setError(strategy === 'maxlen' ? tr('Podaj liczbę wpisów') : tr('Nieprawidłowy identyfikator wpisu')); return; }
    const body = strategy === 'maxlen' ? tr('Zostanie najwyżej {count} najnowszych wpisów (teraz: {length}).', { count: t, length }) : tr('Wpisy starsze niż {id} zostaną usunięte.', { id: t });
    if ((await askChoice(tr('Przyciąć strumień?'), `${body}\n${p.where}`, [{ label: tr('Przytnij'), value: 'trim', danger: true }])) !== 'trim') return;
    const r = await write(p.tabId, { op: 'xtrim', key: p.keyName, strategy, threshold: t, approx }, p, tr);
    if (r) { toast(tr('Usunięto wpisów: {count}', { count: r.changed })); onDone(); }
  };
  return (
    <RedisDialog title={tr('Przytnij strumień')} onClose={onClose} actions={<>
      <Button size="sm" onClick={onClose}>{tr('Anuluj')}</Button>
      <Button variant="danger" size="sm" disabled={offline} onClick={() => void submit()}>{tr('Przytnij…')}</Button>
    </>}>
      <SegmentedControl testId="redis-seg" className="redis-seg" size="sm" ariaLabel={tr('Przytnij strumień')} value={strategy} onChange={setStrategy}
        options={[{ value: 'maxlen', label: tr('Zostaw N najnowszych') }, { value: 'minid', label: tr('Usuń starsze niż id') }]} />
      <Input className="redis-mono" autoFocus value={threshold} placeholder={strategy === 'maxlen' ? '1000' : '1700000000000-0'} aria-label={tr('Próg')} onChange={setThreshold} />
      <Checkbox checked={approx} onChange={setApprox} label={tr('W przybliżeniu (~, szybciej)')} />
      {error && <p className="redis-error-text" role="alert">{error}</p>}
    </RedisDialog>
  );
}
