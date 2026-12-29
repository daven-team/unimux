/**
 * The file of an agent as the tab `Agent` edits it: each change is saved by itself, one after another, and changes only its own
 * key. What was typed stays until it is in the file, also while another chat is looked at.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { AgentEntry, CatalogErrorCode, CatalogResult } from '../../../shared/catalog';
import { agentModeSettingsOf } from '../../../shared/chat';
import { tr } from '../i18n';
import { markUnsaved } from '../shell/unsavedEdits';
import { getS } from '../store';
import { request } from './agentActions';
import { definitionFromForm, formFromEntry, nameOf, purposeOf, shownName, withPurpose, type AgentDefaults, type AgentForm } from './agentForm';

export type TypedField = 'name' | 'purpose' | 'instructions';
export type SaveFailure = Extract<CatalogResult<object>, { ok: false }>;

interface Typed {
  text: string;
  /** What the file said when the user began, in its own words. */
  before: string;
}

/** A first task as it is typed. `was`: what the file said in its place when the user began, in its own words. */
export interface TypedTask { text: string; was: string }

export interface AgentFile {
  /** `null` until it was read, and when it cannot be. */
  entry: AgentEntry | null;
  /** Why there is no entry. */
  missing: CatalogErrorCode | null;
  typed: Partial<Record<TypedField, Typed>>;
  /** The typed first tasks by their place. */
  tasks: Readonly<Record<number, TypedTask>>;
  /** What a field shows in the place of a text the user gave it: one of a ready agent is shown in the language of the app. */
  translated: Partial<Record<TypedField, string>>;
  /** Why the last change is not in the file. */
  failure: SaveFailure | null;
}

const NOTHING: AgentFile = { entry: null, missing: null, typed: {}, tasks: {}, translated: {}, failure: null };

const useFiles = create<{ files: Readonly<Record<string, AgentFile>> }>(() => ({ files: {} }));
const fileOf = (agentRef: string): AgentFile => useFiles.getState().files[agentRef] ?? NOTHING;

function patch(agentRef: string, part: Partial<AgentFile>): void {
  const next = { ...fileOf(agentRef), ...part };
  useFiles.setState(({ files }) => ({ files: { ...files, [agentRef]: next } }));
  if (part.typed || part.tasks) markUnsaved(`agent:${agentRef}`, Object.keys({ ...next.typed, ...next.tasks }).length > 0, tr('Niezapisane ustawienia agenta: {name}', { name: next.entry ? shownName(next.entry) : agentRef }));
}

/** What the file leaves open. */
export const agentDefaults = (): AgentDefaults => ({ provider: 'claude', permission: agentModeSettingsOf(getS().settings).defaultPermission });

const FIELDS: Record<TypedField, { of: (form: AgentForm) => string; put: (form: AgentForm, text: string) => AgentForm }> = {
  name: { of: nameOf, put: (form, text) => ({ ...form, displayName: text.trim() }) },
  purpose: { of: purposeOf, put: withPurpose },
  instructions: { of: (form) => form.instructions, put: (form, instructions) => ({ ...form, instructions }) },
};

const tails = new Map<string, Promise<unknown>>();

/** One request for a file at a time: the next one needs the hash that the last one left. */
function inTurn<T>(agentRef: string, work: () => Promise<T>): Promise<T> {
  const next = (tails.get(agentRef) ?? Promise.resolve()).then(work);
  tails.set(agentRef, next.catch(() => undefined));
  return next;
}

/** The form in the words of the file: what is compared with it and written into it. A text of the app in another language is neither. */
const writtenForm = (entry: AgentEntry): AgentForm => formFromEntry({ ...entry, shown: undefined }, agentDefaults());
const valueOf = (entry: AgentEntry, field: TypedField): string => FIELDS[field].of(writtenForm(entry));
const shownForm = (entry: AgentEntry): AgentForm => formFromEntry(entry, agentDefaults());
const shownOf = (entry: AgentEntry, field: TypedField): string => FIELDS[field].of(shownForm(entry));

/** The typed field that somebody else changed in the file meanwhile. */
export function conflictOf({ entry, typed }: AgentFile): TypedField | null {
  if (!entry?.editable) return null;
  return (Object.keys(typed) as TypedField[]).find((field) => ![typed[field]!.before, typed[field]!.text].includes(valueOf(entry, field))) ?? null;
}

async function read(agentRef: string): Promise<void> {
  const result = await request(() => window.mc.catalog.read(agentRef));
  if (result.ok) return patch(agentRef, { entry: result.entry, missing: null });
  const { entry, typed: { instructions } } = fileOf(agentRef);
  // A file may be away for a moment, and nobody types long instructions twice.
  if (result.code === 'notFound') patch(agentRef, { entry: null, missing: result.code, typed: instructions ? { instructions } : {}, tasks: {}, failure: null });
  // What was read before still counts when the disk does not answer.
  else if (!entry) patch(agentRef, { missing: result.code });
}

export const readAgentFile = (agentRef: string): Promise<void> => inTurn(agentRef, () => read(agentRef));

/**
 * Writes what `change` makes of the file as it is now; `null` from it: somebody else changed the same. `settled` is what becomes
 * of the rest once the file says it. Whether it does.
 */
async function write(agentRef: string, change: (form: AgentForm) => AgentForm | null, settled?: (entry: AgentEntry) => Partial<AgentFile>): Promise<boolean> {
  for (let isAgain = false; ; isAgain = true) {
    const { entry } = fileOf(agentRef);
    if (!entry?.editable) return false;
    const form = writtenForm(entry);
    const next = change(form);
    if (next === null) return false;
    const isSame = JSON.stringify(next) === JSON.stringify(form);
    const result = isSame ? { ok: true as const, entry } : await request(() => window.mc.catalog.save(agentRef, definitionFromForm(next, entry.def, agentDefaults()), entry.hash));
    if (result.ok) {
      patch(agentRef, { entry: result.entry, failure: null, ...settled?.(result.entry) });
      return true;
    }
    if (result.code !== 'conflict' || isAgain) {
      patch(agentRef, { failure: result });
      return false;
    }
    // Something in the file is newer. What the user did not touch is no reason to stop.
    await read(agentRef);
  }
}

/** Changes the file with what the user chose; whether it says so now. */
export const changeAgent = (agentRef: string, change: (form: AgentForm) => AgentForm): Promise<boolean> => inTurn(agentRef, () => write(agentRef, change));

export function typeInto(agentRef: string, field: TypedField, text: string): void {
  const { entry, translated, typed: { [field]: own, ...others } } = fileOf(agentRef);
  const now = entry && valueOf(entry, field);
  const before = own?.before ?? now;
  if (before === null) return;
  // The words of the file are typed like any others while the field would show them in another language.
  const isSaid = entry !== null && text === shownOf(entry, field) || text === before && now !== before;
  patch(agentRef, { typed: isSaid ? others : { ...others, [field]: { text, before } }, translated: { ...translated, [field]: undefined } });
}

/** Puts a field back to what the file says; whether anything was typed. */
export function dropTyped(agentRef: string, field: TypedField): boolean {
  const { [field]: dropped, ...typed } = fileOf(agentRef).typed;
  if (dropped) patch(agentRef, { typed, failure: null });
  return dropped !== undefined;
}

/** The user let the agent go: nobody asks about what was typed for it any more. */
export const forgetTyped = (agentRef: string): void => patch(agentRef, { typed: {}, tasks: {}, translated: {}, failure: null });

/** Saves what was typed into a field; whether nothing is left of it. An empty name or purpose is put back to what it was. */
export const saveTyped = (agentRef: string, field: TypedField): Promise<boolean> => inTurn(agentRef, async () => {
  const typed = fileOf(agentRef).typed[field];
  if (!typed) return true;
  const { text, before } = typed;
  if (field !== 'instructions' && !text.trim()) return dropTyped(agentRef, field);
  const { of, put } = FIELDS[field];
  await write(agentRef, (form) => ([before, text].includes(of(form)) ? put(form, text) : null), (entry) => {
    const { translated, typed: { [field]: now, ...others } } = fileOf(agentRef);
    const shown = shownOf(entry, field);
    const isTranslated = entry.def.unimux?.from !== undefined && shown !== of(put(writtenForm(entry), text));
    // The user may have typed on meanwhile.
    return { translated: { ...translated, [field]: isTranslated ? shown : undefined }, typed: !now || now.text === text ? others : { ...others, [field]: { text: now.text, before: valueOf(entry, field) } } };
  });
  return !fileOf(agentRef).typed[field];
});

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** The first tasks of a form, one for each line. */
export const linesOf = (starters: string): string[] => starters.split('\n').map((line) => line.trim()).filter(Boolean);

/** Puts one task in the place of the one it was: an empty one goes, and the rest moves up. That may have happened while this one was written, so its text finds it. */
export function withTask(starters: string, at: number, { text, was }: TypedTask): string {
  const lines = linesOf(starters);
  const found = lines.indexOf(was);
  lines[!was ? lines.length : found >= 0 ? found : Math.min(at, lines.length)] = text;
  return lines.filter(Boolean).join('\n');
}

/** `at`: the place of the first task, from 0. */
export function typeTask(agentRef: string, at: number, text: string): void {
  const { entry, tasks: { [at]: own, ...others } } = fileOf(agentRef);
  if (!entry) return;
  const isSaid = text === (linesOf(shownForm(entry).starters)[at] ?? '');
  patch(agentRef, { tasks: isSaid ? others : { ...others, [at]: { text, was: own?.was ?? linesOf(writtenForm(entry).starters)[at] ?? '' } } });
}

/** Puts a first task back to what the file says; whether anything was typed. */
export function dropTask(agentRef: string, at: number): boolean {
  const { [at]: dropped, ...tasks } = fileOf(agentRef).tasks;
  if (dropped) patch(agentRef, { tasks, failure: null });
  return dropped !== undefined;
}

/** Saves the first task typed at one place. It stays typed when the file does not take it. */
export const saveTask = (agentRef: string, at: number): Promise<void> => inTurn(agentRef, async () => {
  // One of the saves before this one may have done it.
  const typed = fileOf(agentRef).tasks[at];
  if (!typed) return;
  const task = { text: oneLine(typed.text), was: typed.was };
  if (task.text === task.was) return void dropTask(agentRef, at);
  await write(agentRef, (form) => ({ ...form, starters: withTask(form.starters, at, task) }), () => {
    const { [at]: now, ...others } = fileOf(agentRef).tasks;
    // What was written since then goes on from it.
    return { tasks: !now || now.text === typed.text ? others : { ...others, [at]: { text: now.text, was: task.text } } };
  });
});

/** The file of an agent while something shows it; `null`: the agent has none. */
export function useAgentFile(agentRef: string | null): AgentFile {
  const file = useFiles(({ files }) => (agentRef === null ? undefined : files[agentRef]));
  useEffect(() => {
    if (agentRef === null) return;
    void readAgentFile(agentRef);
    return window.mc.on('catalog:changed', () => void readAgentFile(agentRef));
  }, [agentRef]);
  return file ?? NOTHING;
}
