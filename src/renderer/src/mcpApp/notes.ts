// 1.2.8 MCP app tools, group `notes` (Task 5): the Notes panel through src/shared/notes.ts. projectId "current" = the caller's
// project; `append` adds a line break and the text, capped by NOTE_LIMITS.text (result `truncated: true` when cut); `open` shows the note.
import type { Note } from '../../../shared/types';
import { NOTE_LIMITS, notePreview } from '../../../shared/notes';
import { CODE_LANGUAGES, resolveCodeLanguage } from '../../../shared/codeLanguages';
import { editNote, removeNote, upsertNote } from '../../../shared/state';
import { addNote, openNoteInPanel } from '../notesUi';
import { tr } from '../i18n';
import { isRightTaken } from '../shell/rightPanelStore';
import { getS, update } from '../store';
import { leaveSettings } from '../settings/openSettings';
import { toast as showToast } from '../ui/Toast';
import type { GroupHandlers, McpAppContext } from './types';

const PREVIEW_MAX = 160;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function noteOf(id: unknown): Note {
  const note = getS().notes.find((n) => n.id === id);
  if (!note) throw new Error(`Note not found: ${String(id)}. Note IDs come from notes list.`);
  return note;
}

/** A project argument: "current" = the caller's project, else a known project ID. */
function projectOf(value: string, ctx: McpAppContext): string {
  if (value === 'current') {
    if (!ctx.projectId) throw new Error('Your cell has no project; leave projectId out for a global note.');
    return ctx.projectId;
  }
  if (!getS().projects.some((p) => p.id === value)) throw new Error(`Project not found: ${value}. Project IDs come from projects list.`);
  return value;
}

/** A language argument as the note editor keeps it: Markdown (the default) is no field, an alias (`ts`, `bash`) is resolved. */
function languageOf(value: string): string | null {
  const id = resolveCodeLanguage(value);
  if (!id) throw new Error(`Unknown language "${value}". Use one of: ${CODE_LANGUAGES.map((l) => l.id).join(', ')}.`);
  return id === 'markdown' ? null : id;
}

/** The fields an agent sees of a note (`text` only when asked for one note). */
function shown(n: Note, withText: boolean): Record<string, unknown> {
  const preview = notePreview(n.text);
  return {
    noteId: n.id,
    name: n.name,
    ...(n.projectId ? { projectId: n.projectId } : {}),
    ...(n.color ? { color: n.color } : {}),
    ...(n.language ? { language: n.language } : {}),
    ...(n.pinned ? { pinned: true } : {}),
    updatedAt: n.updatedAt,
    ...(withText ? { text: n.text } : { chars: n.text.length, ...(preview ? { preview: preview.slice(0, PREVIEW_MAX) } : {}) }),
  };
}

/** A copy without the optional fields set to "" or null in a patch (the note menu's "Bez koloru", the editor's Markdown). */
function patched(n: Note, patch: { projectId?: string | null; color?: string | null; language?: string | null }): Note {
  const next: Note = { ...n };
  for (const key of ['projectId', 'color', 'language'] as const) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (value) (next as unknown as Record<string, unknown>)[key] = value;
    else delete next[key];
  }
  return next;
}

const noteLimitError = (): Error => new Error(`The note limit (${NOTE_LIMITS.count}) is reached. Remove notes first.`);

export const notesActions: GroupHandlers = {
  // The panel's view: without projectId every note, with one the global notes and that project's.
  list: async (args, ctx) => {
    const project = str(args.projectId);
    const scope = project === undefined || project === '' ? null : projectOf(project, ctx);
    const notes = getS().notes.filter((n) => scope === null || !n.projectId || n.projectId === scope);
    return { notes: notes.map((n) => shown(n, false)) };
  },

  get: async (args) => shown(noteOf(args.noteId), true),

  // Like "Nowa notatka" of the panel (addNote: first in the list), without taking the user's focus; `open` shows it.
  create: async (args, ctx) => {
    if (getS().notes.length >= NOTE_LIMITS.count) throw noteLimitError();
    const text = str(args.text) ?? '';
    const project = str(args.projectId);
    const projectId = project ? projectOf(project, ctx) : undefined;
    const color = str(args.color);
    const language = str(args.language) ? languageOf(str(args.language)!) : null;
    const note = addNote({
      name: str(args.name) ?? '',
      text,
      ...(projectId ? { projectId } : {}),
      ...(color ? { color } : {}),
      ...(language ? { language } : {}),
    });
    if (!note) throw noteLimitError();
    return { noteId: note.id, name: note.name, ...(projectId ? { projectId } : {}), ...(text.length > NOTE_LIMITS.text ? { truncated: true } : {}) };
  },

  // Name and text as the editor saves them (editNote), project, colour and language as the note menu and editor set them.
  update: async (args, ctx) => {
    const note = noteOf(args.noteId);
    const patch: Parameters<typeof patched>[1] = {};
    const project = str(args.projectId);
    if (project !== undefined) patch.projectId = project === '' ? null : projectOf(project, ctx);
    if (str(args.color) !== undefined) patch.color = str(args.color) || null;
    if (str(args.language) !== undefined) patch.language = str(args.language) ? languageOf(str(args.language)!) : null;
    const name = str(args.name);
    const text = str(args.text);
    update((s) => {
      const edited = name !== undefined || text !== undefined ? editNote(s, note.id, { ...(name !== undefined ? { name } : {}), ...(text !== undefined ? { text } : {}) }) : s;
      const current = edited.notes.find((n) => n.id === note.id);
      if (!current || !Object.keys(patch).length) return edited;
      return upsertNote(edited, patched(current, patch));
    });
    const after = noteOf(note.id);
    return { ...shown(after, false), ...(text !== undefined && text.length > NOTE_LIMITS.text ? { truncated: true } : {}) };
  },

  append: async (args) => {
    const note = noteOf(args.noteId);
    const added = str(args.text) ?? '';
    const joined = note.text && !note.text.endsWith('\n') ? `${note.text}\n${added}` : `${note.text}${added}`;
    update((s) => editNote(s, note.id, { text: joined }));
    const after = noteOf(note.id);
    return { noteId: note.id, chars: after.text.length, ...(joined.length > NOTE_LIMITS.text ? { truncated: true } : {}) };
  },

  // The note menu's "Usuń notatkę" without its own question: unimux already asked the user (gate Confirm).
  remove: async (args) => {
    const note = noteOf(args.noteId);
    update((s) => removeNote(s, note.id));
    return { removed: true, noteId: note.id, name: note.name };
  },

  // Shown in the panel; a note of another project brings that project to the front first (the panel lists the active one's).
  open: async (args) => {
    const note = noteOf(args.noteId);
    const show = (): void => {
      if (note.projectId && note.projectId !== getS().activeProjectId && getS().projects.some((p) => p.id === note.projectId)) {
        update((s) => ({ ...s, activeProjectId: note.projectId! }));
      }
      openNoteInPanel(note.id);
    };
    // The user has something in the panel the note opens in: then it waits behind a button.
    if (isRightTaken()) {
      showToast({ tone: 'neutral', text: tr('Agent chce pokazać notatkę: {name}', { name: note.name }), action: { label: tr('Pokaż'), onClick: () => { leaveSettings(); show(); } } });
      return { opened: false, noteId: note.id, reason: 'The user is working in the right panel. unimux shows them a message with a button that opens the note; it is not open yet.' };
    }
    show();
    return { opened: true, noteId: note.id };
  },
};
