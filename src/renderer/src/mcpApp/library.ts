// 1.3.0 MCP app tools, group `library`: notes and prompts as the Library panel shows them (src/shared/library.ts), over the
// two arrays 1.2.8 has: a note is in `notes[]`, a prompt in `snippets[]`. projectId "current" = the caller's project. `send`
// puts the text into a cell's prompt queue or a thread's message queue; the app core already asked the user about that text and
// names it (unimux-app/src/mcp_app/guard.rs). The groups `notes` and `snippets` keep their own handlers.
import type { Snippet } from '../../../shared/types';
import {
  editLibraryItem, findLibraryItem, libraryFields, libraryItems, libraryMatches, parseLibraryQuery, removeLibraryItem, toggleLibraryPin,
  cleanSnippetTags, type LibraryItem, type LibraryPatch,
} from '../../../shared/library';
import { CODE_LANGUAGES, resolveCodeLanguage } from '../../../shared/codeLanguages';
import { NOTE_LIMITS, notePreview } from '../../../shared/notes';
import { codeLineFlags, noteTags } from '../../../shared/noteTools';
import { QUEUE_MAX_ITEMS, QUEUE_MAX_TEXT } from '../../../shared/promptQueue';
import { findCell, uid } from '../../../shared/state';
import { chatFailure } from '../agent/chatCall';
import { failureText } from '../agent/chatErrors';
import { tr } from '../i18n';
import { addNote } from '../notesUi';
import { addToQueue, queueCapable } from '../promptQueue';
import { snippetNeedsValues } from '../snippetSend';
import { getS, update } from '../store';
import type { GroupHandlers, McpAppContext } from './types';

const PREVIEW_MAX = 160;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);

function itemOf(id: unknown): LibraryItem {
  const item = findLibraryItem(getS(), String(id));
  if (!item) throw new Error(`Library item not found: ${String(id)}. Item IDs come from library list.`);
  return item;
}

/** A project argument: "current" = the caller's project, else a known project ID. */
function projectOf(value: string, ctx: McpAppContext): string {
  if (value === 'current') {
    if (!ctx.projectId) throw new Error('You have no project; leave projectId out for an item of every project.');
    return ctx.projectId;
  }
  if (!getS().projects.some((p) => p.id === value)) throw new Error(`Project not found: ${value}. Project IDs come from projects list.`);
  return value;
}

/** The language to store: resolved (`ts`, `bash`), nothing for the default of the kind. */
function languageOf(value: string | undefined, kind: LibraryItem['kind']): string | undefined {
  if (!value) return undefined;
  const id = resolveCodeLanguage(value);
  if (!id) throw new Error(`Unknown language "${value}". Use one of: ${CODE_LANGUAGES.map((l) => l.id).join(', ')}.`);
  return id === (kind === 'note' ? 'markdown' : 'shell') ? undefined : id;
}

const isNoteTag = (word: string): boolean => noteTags(`#${word}`)[0] === word.toLowerCase();

/**
 * The text of a note with these tags: they take the place of its last line when that line holds nothing but #tags, else they
 * are added as one. The words of the text (its other #tags too) stay as they are.
 */
function withTagLine(text: string, tags: readonly string[]): string {
  const words: string[] = [];
  for (const tag of tags) {
    const word = tag.trim().replace(/^#+/, '').trim().replace(/\s+/g, '-');
    if (!word || words.some((w) => w.toLowerCase() === word.toLowerCase())) continue;
    if (!isNoteTag(word)) throw new Error(`Not a note tag: "${word}". Use letters, digits, _, - and /, not only digits, at most 40 characters.`);
    words.push(word);
  }
  const body = text.trimEnd();
  const lines = body.split('\n');
  const last = lines[lines.length - 1].trim();
  const replaces = !!last && last.split(/\s+/).every((w) => w.startsWith('#') && isNoteTag(w.slice(1))) && !codeLineFlags(lines)[lines.length - 1];
  if (!words.length && !replaces) return text;
  const line = words.map((w) => `#${w}`).join(' ');
  const kept = replaces ? body.slice(0, body.lastIndexOf('\n') + 1) : body && `${body}\n`;
  return line ? kept + line : kept.trimEnd();
}

/** The fields an agent sees of an item (`text` only when asked for one item). */
function shown(item: LibraryItem, withText: boolean): Record<string, unknown> {
  const f = libraryFields(item);
  const preview = notePreview(f.text).slice(0, PREVIEW_MAX);
  return {
    itemId: f.id,
    kind: f.kind,
    name: f.name,
    ...(f.tags.length ? { tags: f.tags } : {}),
    ...(f.projectId ? { projectId: f.projectId } : {}),
    ...(f.pinned ? { pinned: true } : {}),
    ...(withText ? { text: f.text } : preview ? { preview } : {}),
  };
}

/** Why a cell cannot get the text (the queue itself drops what it cannot hold without a word), or null. */
function queueProblem(cellId: string, text: string): string | null {
  const cell = findCell(getS(), cellId)?.cell;
  if (!cell) return `Cell not found: ${cellId}. Cell IDs come from grids list.`;
  if (!queueCapable(getS(), cell)) return 'This cell has no prompt queue: only local agent cells have one.';
  if (text.length > QUEUE_MAX_TEXT) return `The text is too long for the prompt queue of a cell (at most ${QUEUE_MAX_TEXT} characters).`;
  if ((cell.promptQueue?.items.length ?? 0) >= QUEUE_MAX_ITEMS) return `The prompt queue of the cell is full (${QUEUE_MAX_ITEMS}).`;
  return null;
}

const noteLimitError = (): Error => new Error(`The note limit (${NOTE_LIMITS.count}) is reached. Delete notes first.`);

export const libraryActions: GroupHandlers = {
  // With a project: its items and the global ones, as the panel shows them. The query and the tag mean what they mean in the
  // panel's search field (every word in the name or the text, #ops also finds #ops/db).
  list: async (args, ctx) => {
    const project = str(args.projectId);
    const scope = project ? projectOf(project, ctx) : null;
    const query = parseLibraryQuery(str(args.query) ?? '');
    const tag = (str(args.tag) ?? '').trim().replace(/^#+/, '').toLowerCase();
    if (tag) query.tags.push(tag);
    const items = libraryItems(getS()).filter((item) => {
      const f = libraryFields(item);
      return (scope === null || !f.projectId || f.projectId === scope)
        && (args.kind === undefined || f.kind === args.kind)
        && (query.kind === null || f.kind === query.kind)
        && libraryMatches(f, query);
    });
    return { items: items.map((item) => shown(item, false)) };
  },

  read: async (args) => shown(itemOf(args.itemId), true),

  // First in its list like the panel's new items, without taking the user's focus. A prompt never sends itself (autoSend).
  create: async (args, ctx) => {
    const kind = args.kind === 'prompt' ? 'prompt' : 'note';
    const project = str(args.projectId);
    const projectId = project ? projectOf(project, ctx) : undefined;
    const language = languageOf(str(args.language), kind);
    const color = str(args.color);
    const scope = { ...(projectId ? { projectId } : {}), ...(color ? { color } : {}), ...(language ? { language } : {}) };
    const name = str(args.name) ?? '';
    if (kind === 'note') {
      if (getS().notes.length >= NOTE_LIMITS.count) throw noteLimitError();
      const text = withTagLine(str(args.text) ?? '', strings(args.tags) ?? []);
      const note = addNote({ name, text, ...scope });
      if (!note) throw noteLimitError();
      return { itemId: note.id, kind, name: note.name, ...(projectId ? { projectId } : {}), ...(text.length > NOTE_LIMITS.text ? { truncated: true } : {}) };
    }
    const tags = cleanSnippetTags(args.tags);
    const snippet: Snippet = { id: uid(), name, text: str(args.text) ?? '', autoSend: false, ...scope, ...(tags ? { tags } : {}), updatedAt: Date.now() };
    update((s) => ({ ...s, snippets: [snippet, ...s.snippets] }));
    return { itemId: snippet.id, kind, name, ...(projectId ? { projectId } : {}) };
  },

  // Saved as the Library editor saves (editLibraryItem); "" clears the colour and the project.
  update: async (args, ctx) => {
    const item = itemOf(args.itemId);
    const { id } = libraryFields(item);
    const patch: LibraryPatch = {};
    const name = str(args.name);
    if (name !== undefined) patch.name = name;
    let text = str(args.text);
    const tags = strings(args.tags);
    if (tags && item.kind === 'note') text = withTagLine(text ?? item.note.text, tags);
    else if (tags) patch.tags = tags;
    if (text !== undefined) patch.text = text;
    const color = str(args.color);
    if (color !== undefined) patch.color = color || null;
    const project = str(args.projectId);
    if (project !== undefined) patch.projectId = project ? projectOf(project, ctx) : null;
    update((s) => {
      const edited = editLibraryItem(s, id, patch);
      const now = findLibraryItem(edited, id);
      return now && typeof args.pinned === 'boolean' && libraryFields(now).pinned !== args.pinned ? toggleLibraryPin(edited, id) : edited;
    });
    const truncated = item.kind === 'note' && text !== undefined && text.length > NOTE_LIMITS.text;
    return { ...shown(itemOf(id), false), ...(truncated ? { truncated: true } : {}) };
  },

  // The card menu's delete without its own question: unimux already asked the user (gate Confirm).
  delete: async (args) => {
    const { id, name } = libraryFields(itemOf(args.itemId));
    update((s) => removeLibraryItem(s, id));
    return { deleted: true, itemId: id, name };
  },

  send: async (args) => {
    const cellId = str(args.cellId);
    const threadId = str(args.threadId);
    if ((cellId === undefined) === (threadId === undefined)) throw new Error('Give exactly one of cellId and threadId.');
    const item = itemOf(args.itemId);
    if (item.kind === 'prompt' && snippetNeedsValues(item.snippet)) throw new Error('This prompt has variables; fill them in unimux.');
    const { id, text } = libraryFields(item);
    if (!text.trim()) throw new Error('This item has no text to send.');
    // The user agreed to this text and to no other; without one the core did not ask. The core says the same (guard.rs).
    if (args.agreedText !== text) throw new Error('The item changed while the user was asked, so nothing was sent. Call it again: the user is then asked about the new text.');
    if (cellId !== undefined) {
      const problem = queueProblem(cellId, text);
      if (problem) throw new Error(problem);
      addToQueue(cellId, text);
      return { queued: true, itemId: id, cellId };
    }
    const failure = await chatFailure(() => window.mc.chat.send(threadId!, { text, attachments: [] }, 'queue', true));
    // A key stands for a text in the user's language that says what to do (a folder without trust); else the service's own words.
    if (failure) throw new Error(failure.key ? tr(failureText(failure)) : failure.message ?? failure.code);
    return { queued: true, itemId: id, threadId };
  },
};
