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

export interface AgentFile {
  /** `null` until it was read, and when it cannot be. */
  entry: AgentEntry | null;
  /** Why there is no entry. */
  missing: CatalogErrorCode | null;
  typed: Partial<Record<TypedField, Typed>>;
  /** Why the last change is not in the file. */
  failure: SaveFailure | null;
}

const NOTHING: AgentFile = { entry: null, missing: null, typed: {}, failure: null };

const useFiles = create<{ files: Readonly<Record<string, AgentFile>> }>(() => ({ files: {} }));
const fileOf = (agentRef: string): AgentFile => useFiles.getState().files[agentRef] ?? NOTHING;

function patch(agentRef: string, part: Partial<AgentFile>): void {
  const next = { ...fileOf(agentRef), ...part };
  useFiles.setState(({ files }) => ({ files: { ...files, [agentRef]: next } }));
  if (part.typed) markUnsaved(`agent:${agentRef}`, Object.keys(next.typed).length > 0, tr('Niezapisane ustawienia agenta: {name}', { name: next.entry ? shownName(next.entry) : agentRef }));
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
  if (result.code === 'notFound') patch(agentRef, { entry: null, missing: result.code, typed: instructions ? { instructions } : {}, failure: null });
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
  const { entry, typed: { [field]: own, ...others } } = fileOf(agentRef);
  const before = own?.before ?? (entry ? valueOf(entry, field) : null);
  const isSaid = text === before || entry !== null && text === FIELDS[field].of(formFromEntry(entry, agentDefaults()));
  if (before !== null) patch(agentRef, { typed: isSaid ? others : { ...others, [field]: { text, before } } });
}

/** Puts a field back to what the file says; whether anything was typed. */
export function dropTyped(agentRef: string, field: TypedField): boolean {
  const { [field]: dropped, ...typed } = fileOf(agentRef).typed;
  if (dropped) patch(agentRef, { typed, failure: null });
  return dropped !== undefined;
}

/** The user let the agent go: nobody asks about what was typed for it any more. */
export const forgetTyped = (agentRef: string): void => patch(agentRef, { typed: {}, failure: null });

/** Saves what was typed into a field; whether nothing is left of it. An empty name or purpose is put back to what it was. */
export const saveTyped = (agentRef: string, field: TypedField): Promise<boolean> => inTurn(agentRef, async () => {
  const typed = fileOf(agentRef).typed[field];
  if (!typed) return true;
  const { text, before } = typed;
  if (field !== 'instructions' && !text.trim()) return dropTyped(agentRef, field);
  const { of, put } = FIELDS[field];
  await write(agentRef, (form) => ([before, text].includes(of(form)) ? put(form, text) : null), (entry) => {
    const { [field]: now, ...others } = fileOf(agentRef).typed;
    // The user may have typed on meanwhile.
    return { typed: !now || now.text === text ? others : { ...others, [field]: { text: now.text, before: valueOf(entry, field) } } };
  });
  return !fileOf(agentRef).typed[field];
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
