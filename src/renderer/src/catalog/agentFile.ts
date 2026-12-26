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
  /** What the file said when the user began. */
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

export const readAgentFile = (agentRef: string): Promise<void> => inTurn(agentRef, async () => {
  const result = await request(() => window.mc.catalog.read(agentRef));
  if (result.ok) patch(agentRef, { entry: result.entry, missing: null });
  // What was read before still counts when the disk does not answer.
  else if (result.code === 'notFound') patch(agentRef, { ...NOTHING, missing: result.code });
  else if (!fileOf(agentRef).entry) patch(agentRef, { missing: result.code });
});

/** Writes what `change` makes of the file as it is now; `null` from it: somebody else changed the same. */
async function write(agentRef: string, change: (form: AgentForm) => AgentForm | null): Promise<AgentForm | null> {
  const { entry, failure } = fileOf(agentRef);
  // Nothing more goes into a file that somebody else changed before the user has seen it.
  if (!entry?.editable || failure?.code === 'conflict') return null;
  const defaults = agentDefaults();
  const form = formFromEntry(entry, defaults);
  const next = change(form);
  if (next === null) {
    patch(agentRef, { failure: { ok: false, code: 'conflict' } });
    return null;
  }
  if (JSON.stringify(next) === JSON.stringify(form)) {
    patch(agentRef, { failure: null });
    return next;
  }
  const result = await request(() => window.mc.catalog.save(agentRef, definitionFromForm(next, entry.def, defaults), entry.hash));
  patch(agentRef, result.ok ? { entry: result.entry, failure: null } : { failure: result });
  return result.ok ? next : null;
}

/** Changes the file with what the user chose; whether it says so now. */
export const changeAgent = (agentRef: string, change: (form: AgentForm) => AgentForm): Promise<boolean> =>
  inTurn(agentRef, async () => await write(agentRef, change) !== null);

export function typeInto(agentRef: string, field: TypedField, text: string): void {
  const { entry, typed: { [field]: own, ...others } } = fileOf(agentRef);
  if (!entry) return;
  const before = own?.before ?? FIELDS[field].of(formFromEntry(entry, agentDefaults()));
  patch(agentRef, { typed: text === before ? others : { ...others, [field]: { text, before } } });
}

/** Puts a field back to what the file says; whether anything was typed. */
export function dropTyped(agentRef: string, field: TypedField): boolean {
  const { [field]: dropped, ...typed } = fileOf(agentRef).typed;
  if (dropped) patch(agentRef, { typed });
  return dropped !== undefined;
}

/** Saves what was typed into a field; whether nothing is left of it. An empty name or purpose is put back to what it was. */
export const saveTyped = (agentRef: string, field: TypedField): Promise<boolean> => inTurn(agentRef, async () => {
  const typed = fileOf(agentRef).typed[field];
  if (!typed) return true;
  const { text, before } = typed;
  if (field !== 'instructions' && !text.trim()) {
    dropTyped(agentRef, field);
    return true;
  }
  const { of, put } = FIELDS[field];
  const saved = await write(agentRef, (form) => (of(form) === before ? put(form, text) : null));
  const now = fileOf(agentRef).typed[field];
  if (!saved || !now) return saved !== null;
  // The user may have typed on meanwhile.
  if (now.text === text) dropTyped(agentRef, field);
  else patch(agentRef, { typed: { ...fileOf(agentRef).typed, [field]: { text: now.text, before: of(saved) } } });
  return true;
});

/** Shows the file as it is on the disk; what was typed goes. */
export function reloadAgentFile(agentRef: string): Promise<void> {
  patch(agentRef, { typed: {}, failure: null });
  return readAgentFile(agentRef);
}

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
