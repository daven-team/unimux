// The Library (1.3.0): one view over the two arrays 1.2.8 already writes, `snippets[]` (prompts) and `notes[]` (notes).
// Pure logic only: the item model, search, the visible list and every change of an item. The arrays keep the shape 1.2.8
// reads, so a downgrade loses nothing; nothing here touches the DOM.
import type { AppState, Note, Snippet } from './types';
import { NOTE_LIMITS } from './notes';
import { foldText, noteTagsOf, sortNotes, type NoteSort } from './noteTools';
import { normalizeCodeLanguage, type CodeLanguage } from './codeLanguages';
import { uid, type DropEdge } from './state';
import { fillSnippetVars, initialSnippetValues, isSnippetBuiltin, snippetUserVars, snippetVarMatches, type SnippetVar } from './snippetVars';

export type LibraryKind = 'note' | 'prompt';
export type LibraryItem = { kind: 'note'; note: Note } | { kind: 'prompt'; snippet: Snippet };

/** What the Library shows of an item, the same for both kinds. */
export interface LibraryFields {
  id: string;
  kind: LibraryKind;
  name: string;
  text: string;
  tags: string[];
  color?: string;
  pinned: boolean;
  projectId?: string;
  updatedAt: number;
  language: CodeLanguage;
}

const COLOR = /^#[0-9a-f]{6}$/i;
const DEFAULT_LANGUAGE: Record<LibraryKind, CodeLanguage> = { note: 'markdown', prompt: 'shell' };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A snippet entry the Library can show: an object with a non-empty string id and a string text (anything else stays on disk). */
const isShownSnippet = (v: unknown): v is Snippet => isRecord(v) && typeof v.id === 'string' && !!v.id && typeof v.text === 'string';
const isShownNote = (v: unknown): v is Note => isRecord(v) && typeof v.id === 'string' && !!v.id && typeof v.text === 'string';

// ── items ───────────────────────────────────────────────────────────────────

/** Every item of the Library: the prompts, then the notes, each in array order. Snippet entries it cannot show are skipped. */
export function libraryItems(s: Pick<AppState, 'notes' | 'snippets'>): LibraryItem[] {
  const out: LibraryItem[] = [];
  for (const snippet of (s.snippets ?? []) as unknown[]) if (isShownSnippet(snippet)) out.push({ kind: 'prompt', snippet });
  for (const note of (s.notes ?? []) as unknown[]) if (isShownNote(note)) out.push({ kind: 'note', note });
  return out;
}

/** The item with this id (a prompt wins over a note holding the same id), or null. */
export function findLibraryItem(s: Pick<AppState, 'notes' | 'snippets'>, id: string): LibraryItem | null {
  for (const snippet of (s.snippets ?? []) as unknown[]) if (isShownSnippet(snippet) && snippet.id === id) return { kind: 'prompt', snippet };
  for (const note of (s.notes ?? []) as unknown[]) if (isShownNote(note) && note.id === id) return { kind: 'note', note };
  return null;
}

const itemObject = (item: LibraryItem): Note | Snippet => (item.kind === 'note' ? item.note : item.snippet);
const fieldsCache = new WeakMap<object, LibraryFields>();

/** The fields of an item; computed once per stored note or snippet object (an unchanged item keeps its fields). */
export function libraryFields(item: LibraryItem): LibraryFields {
  const raw = itemObject(item);
  const cached = fieldsCache.get(raw);
  if (cached && cached.kind === item.kind) return cached;
  const r = raw as unknown as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name : '';
  const text = typeof r.text === 'string' ? r.text : '';
  const tags = item.kind === 'note'
    ? noteTagsOf({ name, text })
    : Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [];
  const fields: LibraryFields = {
    id: raw.id,
    kind: item.kind,
    name,
    text,
    tags,
    ...(typeof r.color === 'string' && r.color ? { color: r.color } : {}),
    pinned: r.pinned === true,
    ...(typeof r.projectId === 'string' && r.projectId ? { projectId: r.projectId } : {}),
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? r.updatedAt : 0,
    language: normalizeCodeLanguage(r.language) ?? DEFAULT_LANGUAGE[item.kind],
  };
  fieldsCache.set(raw, fields);
  return fields;
}

// ── search and the visible list ─────────────────────────────────────────────

/** The chips above the list. */
export type LibraryFilter = 'all' | 'notes' | 'prompts' | 'pinned' | 'project';
export interface LibraryQuery { terms: string[]; tags: string[]; kind: LibraryKind | null }

const KIND_WORDS: Record<string, LibraryKind> = {
  notatka: 'note', notatki: 'note', note: 'note', notes: 'note',
  prompt: 'prompt', prompty: 'prompt', prompts: 'prompt',
};
const KIND_PREFIX = /^(?:typ|type):(.*)$/i;

/**
 * Words of the search field: `#tag` filters by a tag (lowercased), `typ:` or `type:` with a kind in Polish or English filters
 * by kind, any other word (an unknown `typ:` value too) must appear in the name or the text, case and accents ignored.
 */
export function parseLibraryQuery(text: string): LibraryQuery {
  const terms: string[] = [];
  const tags: string[] = [];
  let kind: LibraryKind | null = null;
  for (const word of text.trim().split(/\s+/)) {
    if (!word) continue;
    if (word.startsWith('#')) {
      const tag = word.slice(1).toLowerCase();
      if (tag && !tags.includes(tag)) tags.push(tag);
      continue;
    }
    const prefixed = KIND_PREFIX.exec(word);
    const wanted = prefixed ? KIND_WORDS[prefixed[1].toLowerCase()] : undefined;
    if (wanted) { kind = wanted; continue; }
    const term = foldText(word);
    if (!terms.includes(term)) terms.push(term);
  }
  return { terms, tags, kind };
}

/** Does the item carry every wanted tag (#ops also matches #ops/db) and contain every word? The kind is not checked here. */
export function libraryMatches(f: LibraryFields, q: LibraryQuery): boolean {
  if (q.tags.length) {
    const tags = f.tags.map((tag) => tag.toLowerCase());
    if (!q.tags.every((wanted) => tags.some((tag) => tag === wanted || tag.startsWith(`${wanted}/`)))) return false;
  }
  if (!q.terms.length) return true;
  const hay = foldText(`${f.name}\n${f.text.slice(0, NOTE_LIMITS.text)}`);
  return q.terms.every((term) => hay.includes(term));
}

/**
 * The cards of the list: items of the active project or of none, narrowed by the chip and the search field, in the chosen
 * order (pinned first) and at most `max` (500 by default).
 */
export function visibleLibrary(
  items: LibraryItem[],
  o: { query: string; filter: LibraryFilter; sort: NoteSort; projectId: string | null; locale?: string; max?: number },
): LibraryFields[] {
  const q = parseLibraryQuery(o.query);
  const max = o.max ?? 500;
  const out: LibraryFields[] = [];
  for (const item of items) {
    const f = libraryFields(item);
    if (f.projectId && f.projectId !== o.projectId) continue;
    if (o.filter === 'notes' && f.kind !== 'note') continue;
    if (o.filter === 'prompts' && f.kind !== 'prompt') continue;
    if (o.filter === 'pinned' && !f.pinned) continue;
    if (o.filter === 'project' && (!o.projectId || f.projectId !== o.projectId)) continue;
    if (q.kind && f.kind !== q.kind) continue;
    if (!libraryMatches(f, q)) continue;
    out.push(f);
  }
  return sortNotes(out, o.sort, o.locale).slice(0, Math.max(0, max));
}

/** Every tag of these items, lowercased, with the number of items carrying it: the most used first, then by name. */
export function libraryTagCounts(fields: readonly LibraryFields[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const f of fields) {
    for (const tag of new Set(f.tags.map((t) => t.toLowerCase()))) if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

// ── prompt tags ─────────────────────────────────────────────────────────────

export const SNIPPET_TAG_LIMITS = { count: 20, length: 40 } as const;

/** The tags of a prompt as stored: trimmed strings without leading `#`s, each at most 40 long, no exact repeats, at most 20. */
export function cleanSnippetTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const value of raw) {
    if (out.length >= SNIPPET_TAG_LIMITS.count) break;
    if (typeof value !== 'string') continue;
    const tag = value.trim().replace(/^#+/, '').trim();
    if (!tag || tag.length > SNIPPET_TAG_LIMITS.length || out.includes(tag)) continue;
    out.push(tag);
  }
  return out.length ? out : undefined;
}

// ── changes ─────────────────────────────────────────────────────────────────

/** A change of an item from the editor, MCP or a menu; `null` removes the field. Notes ignore `tags`, `autoSend` and `icon`. */
export type LibraryPatch = Partial<{
  name: string; text: string; tags: string[]; color: string | null; projectId: string | null; language: string | null; autoSend: boolean; icon: string | null;
}>;

const replaceIn = <T>(list: readonly T[], old: T, next: T): T[] => list.map((x) => (x === old ? next : x));
const removeFrom = <T>(list: readonly T[], old: T): T[] => list.filter((x) => x !== old);

/** Sets (value) or removes (undefined) an optional field of a record copy. */
function setOptional(r: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete r[key];
  else r[key] = value;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}

function sameRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (!sameValue(a[key], b[key])) return false;
  return true;
}

/**
 * A change of an item by id whatever its kind. The same state when the id is unknown or nothing changes (so a pending save of
 * a deleted item never brings it back); notes keep the limits the next load applies; a language equal to the kind's default is
 * not stored; `updatedAt` becomes `now` on a change.
 */
export function editLibraryItem(s: AppState, id: string, patch: LibraryPatch, now = Date.now()): AppState {
  const item = findLibraryItem(s, id);
  if (!item) return s;
  const old = itemObject(item) as unknown as Record<string, unknown>;
  const next: Record<string, unknown> = { ...old };
  const note = item.kind === 'note';
  if (patch.name !== undefined) next.name = note ? patch.name.slice(0, NOTE_LIMITS.name) : patch.name;
  if (patch.text !== undefined) next.text = note ? patch.text.slice(0, NOTE_LIMITS.text) : patch.text;
  if (patch.color === null) delete next.color;
  else if (patch.color !== undefined && COLOR.test(patch.color)) next.color = patch.color;
  if (patch.projectId !== undefined) setOptional(next, 'projectId', patch.projectId || undefined);
  if (patch.language !== undefined) {
    const language = normalizeCodeLanguage(patch.language);
    setOptional(next, 'language', language && language !== DEFAULT_LANGUAGE[item.kind] ? language : undefined);
  }
  if (!note) {
    if (patch.tags !== undefined) setOptional(next, 'tags', cleanSnippetTags(patch.tags));
    if (patch.autoSend !== undefined) next.autoSend = patch.autoSend;
    if (patch.icon !== undefined) setOptional(next, 'icon', patch.icon || undefined);
  }
  if (sameRecord(old, next)) return s;
  next.updatedAt = now;
  return item.kind === 'note'
    ? { ...s, notes: replaceIn(s.notes, item.note, next as unknown as Note) }
    : { ...s, snippets: replaceIn(s.snippets, item.snippet, next as unknown as Snippet) };
}

/** The tags of a prompt that a note's text does not carry yet, as the line appended to the note (`#a #b`), or ''. */
function missingTagLine(tags: readonly string[], name: string, text: string): string {
  const have = new Set(noteTagsOf({ name, text }));
  const add: string[] = [];
  for (const tag of tags) {
    const word = tag.trim().replace(/^#+/, '').replace(/\s+/g, '-');
    const key = word.toLowerCase();
    if (!word || have.has(key)) continue;
    have.add(key);
    add.push(`#${word}`);
  }
  return add.join(' ');
}

/** The name and text a prompt gets as a note, whole: its tags the text lacks go in a line at the end. */
export function promptAsNote(p: Snippet): { name: string; text: string } {
  const { name: rawName, tags: rawTags } = p as unknown as Record<string, unknown>;
  const name = typeof rawName === 'string' ? rawName : '';
  const tagLine = missingTagLine(Array.isArray(rawTags) ? rawTags.filter((t): t is string => typeof t === 'string') : [], name, p.text);
  return { name, text: tagLine ? `${p.text}\n\n${tagLine}` : p.text };
}

/**
 * Moves an item to the other array keeping its id; the converted item goes first in its new array. The same state for an
 * unknown id or the same kind, and when a note would not survive the next load whole (500 notes already, a name or a text
 * over the note limits). A prompt id a note cannot hold (empty, longer than the note limit, or held by a note) gets `newId()`.
 */
export function convertLibraryItem(s: AppState, id: string, to: LibraryKind, now = Date.now(), newId: () => string = uid): AppState {
  const item = findLibraryItem(s, id);
  if (!item || item.kind === to) return s;
  if (item.kind === 'note') {
    const n = item.note;
    const language = normalizeCodeLanguage(n.language) ?? 'markdown';
    const tags = cleanSnippetTags(noteTagsOf(n));
    const snippet: Snippet = {
      id: n.id,
      name: n.name,
      text: n.text,
      autoSend: false,
      ...(n.projectId ? { projectId: n.projectId } : {}),
      ...(n.color ? { color: n.color } : {}),
      ...(language !== 'shell' ? { language } : {}),
      ...(n.pinned === true ? { pinned: true } : {}),
      ...(tags ? { tags } : {}),
      updatedAt: now,
    };
    return { ...s, notes: removeFrom(s.notes, n), snippets: [snippet, ...s.snippets] };
  }
  if (s.notes.length >= NOTE_LIMITS.count) return s;
  const p = item.snippet;
  const { name, text } = promptAsNote(p);
  if (name.length > NOTE_LIMITS.name || text.length > NOTE_LIMITS.text) return s;
  const r = p as unknown as Record<string, unknown>;
  const takenByNote = s.notes.some((x) => x.id === p.id);
  const noteId = !p.id || p.id.length > NOTE_LIMITS.id || takenByNote ? newId() : p.id;
  const language = normalizeCodeLanguage(r.language) ?? 'shell';
  const note: Note = {
    id: noteId,
    name,
    text,
    ...(typeof r.projectId === 'string' && r.projectId ? { projectId: r.projectId } : {}),
    ...(typeof r.color === 'string' && COLOR.test(r.color) ? { color: r.color } : {}),
    ...(language !== 'markdown' ? { language } : {}),
    ...(r.pinned === true ? { pinned: true } : {}),
    updatedAt: now,
  };
  return { ...s, snippets: removeFrom(s.snippets, p), notes: [note, ...s.notes] };
}

/** Pins or unpins an item (an unpinned item has no `pinned` field, as in 1.2.8). */
export function toggleLibraryPin(s: AppState, id: string): AppState {
  const item = findLibraryItem(s, id);
  if (!item) return s;
  const old = itemObject(item);
  const next = { ...old } as Record<string, unknown>;
  if (old.pinned === true) delete next.pinned;
  else next.pinned = true;
  return item.kind === 'note'
    ? { ...s, notes: replaceIn(s.notes, item.note, next as unknown as Note) }
    : { ...s, snippets: replaceIn(s.snippets, item.snippet, next as unknown as Snippet) };
}

export function removeLibraryItem(s: AppState, id: string): AppState {
  const item = findLibraryItem(s, id);
  if (!item) return s;
  return item.kind === 'note' ? { ...s, notes: removeFrom(s.notes, item.note) } : { ...s, snippets: removeFrom(s.snippets, item.snippet) };
}

/** Moves `moving` before or after `target` (null: to the end); entries the Library cannot show keep their places among the rest. */
function moveWithin<T>(list: readonly T[], moving: T, target: T | null, edge: DropEdge): T[] | null {
  if (moving === target) return null;
  const rest = list.filter((x) => x !== moving);
  const at = target === null ? rest.length : rest.indexOf(target);
  if (at < 0) return null;
  rest.splice(at + (target !== null && edge === 'after' ? 1 : 0), 0, moving);
  return rest.every((x, i) => x === list[i]) ? null : rest;
}

/** Drag and drop within one kind; a target of the other kind (or unknown) leaves the state as it is. */
export function moveLibraryItem(s: AppState, id: string, targetId: string | null, edge: DropEdge): AppState {
  const item = findLibraryItem(s, id);
  if (!item) return s;
  const target = targetId === null ? null : findLibraryItem(s, targetId);
  if (targetId !== null && (!target || target.kind !== item.kind)) return s;
  if (item.kind === 'note') {
    const notes = moveWithin(s.notes, item.note, target && target.kind === 'note' ? target.note : null, edge);
    return notes ? { ...s, notes } : s;
  }
  const snippets = moveWithin(s.snippets, item.snippet, target && target.kind === 'prompt' ? target.snippet : null, edge);
  return snippets ? { ...s, snippets } : s;
}

// ── load normalizers ────────────────────────────────────────────────────────

/**
 * The 1.3.0 fields of one saved snippet entry, cleaned on load (the Rust port is `normalize::library::normalize_snippet_fields`).
 * Anything that is not an object (null, numbers, arrays) comes back as it is, so 1.2.8 finds its junk where it left it; an
 * object comes back as a copy where an own `tags` key holds `cleanSnippetTags` (or is gone), an own `pinned` key stays only
 * when `true`, an own `updatedAt` key stays (rounded) only when a finite number above 0. Every other key stays in its place.
 */
export function normalizeSnippetLibraryFields(item: unknown): unknown {
  if (!isRecord(item)) return item;
  const out: Record<string, unknown> = { ...item };
  if (Object.hasOwn(out, 'tags')) setOptional(out, 'tags', cleanSnippetTags(out.tags));
  if (Object.hasOwn(out, 'pinned') && out.pinned !== true) delete out.pinned;
  if (Object.hasOwn(out, 'updatedAt')) {
    const v = out.updatedAt;
    setOptional(out, 'updatedAt', typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
  }
  return out;
}

/**
 * Ids unique across `snippets[]` and `notes[]` (the Library finds an item by id whatever its kind): walking the snippets in
 * order, an object whose string id a note or an earlier snippet already holds gets `newId()` in the same key position. Entries
 * without a string id are left alone. The Rust port is `normalize::library::fix_library_ids`.
 */
export function fixLibraryIds(snippets: readonly unknown[], notes: readonly Note[], newId: () => string = uid): unknown[] {
  const taken = new Set<string>();
  for (const note of notes) if (typeof note.id === 'string') taken.add(note.id);
  return snippets.map((item) => {
    if (!isRecord(item) || typeof item.id !== 'string') return item;
    if (!taken.has(item.id)) {
      taken.add(item.id);
      return item;
    }
    const id = newId();
    taken.add(id);
    return { ...item, id };
  });
}

/**
 * Is the Library open after this load? A saved `libraryOpen` wins; a file from 1.2.8 opens it when either of its panels was
 * open (an absent `snippetsOpen` counts as open, as 1.2.8's default did). The Rust port is `normalize_library_open`.
 */
export function libraryOpenOf(raw: Record<string, unknown>): boolean {
  if (typeof raw.libraryOpen === 'boolean') return raw.libraryOpen;
  return raw.snippetsOpen === undefined || raw.snippetsOpen === true || raw.notesOpen === true;
}

/** Opens or closes the Library and writes the 1.2.8 flags from it (its Notes panel follows, its Snippets panel stays shut). */
export function setLibraryOpen(s: AppState, open: boolean): AppState {
  if (s.libraryOpen === open && s.notesOpen === open && s.snippetsOpen === false) return s;
  return { ...s, libraryOpen: open, notesOpen: open, snippetsOpen: false };
}

// ── sending and the column ──────────────────────────────────────────────────

/**
 * What an item sends: a note its text as it is and never with Enter; a prompt its text with the variables filled from `values`
 * (a missing one takes its default, else '') and its own `autoSend`.
 */
export function libraryPayload(item: LibraryItem, values: Readonly<Record<string, string | undefined>>): { text: string; autoSend: boolean } {
  if (item.kind === 'note') return { text: item.note.text, autoSend: false };
  return { text: fillSnippetVars(item.snippet.text, values), autoSend: item.snippet.autoSend === true };
}

/**
 * The variables of a prompt the user fills (built-ins are worked out for the target), their values (what was entered, else the
 * last values used with this prompt, else the defaults) and the text with those values in place. The built-ins stay as written
 * in the preview: they are known only once the target is.
 */
export function promptVariables(snippet: Snippet, entered: Readonly<Record<string, string>>): { vars: SnippetVar[]; values: Record<string, string>; preview: string } {
  const text = typeof snippet.text === 'string' ? snippet.text : '';
  const vars = snippetUserVars(text);
  const values = initialSnippetValues(vars, snippet.values);
  for (const v of vars) {
    const typed = Object.hasOwn(entered, v.name) ? entered[v.name] : undefined;
    if (typeof typed === 'string') values[v.name] = typed;
  }
  let preview = '';
  let at = 0;
  for (const m of snippetVarMatches(text)) {
    if (isSnippetBuiltin(m.name) || !Object.hasOwn(values, m.name)) continue;
    preview += text.slice(at, m.from) + values[m.name];
    at = m.to;
  }
  return { vars, values, preview: preview + text.slice(at) };
}

/**
 * The column after a request: `null` (the Library key) opens or closes it as it is; a filter (the notes key) opens it on that
 * filter, or closes it when it is already open on it.
 */
export function nextLibraryView(open: boolean, filter: LibraryFilter, asked: LibraryFilter | null): { open: boolean; filter: LibraryFilter } {
  if (asked === null) return { open: !open, filter };
  if (open && filter === asked) return { open: false, filter };
  return { open: true, filter: asked };
}
