/** Which model a chat gets, and how the choice of the user is kept for the next ones. */
import { create } from 'zustand';
import { agentModeSettingsOf, type LastModelChoice, type ModelChoice, type ModelInfo } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import { updateSettings } from '../../../shared/state';
import { update } from '../store';
import type { AgentSummary } from '../agent/agentDirectory';
import { realModels } from '../agent/headerLogic';
import { isSameFamily } from './modelNames';

/** `null` is always the next one in line: the agent's file, the default of the provider, what the program takes by itself. */
export const NO_CHOICE: ModelChoice = { model: null, effort: null };

const isSame = (a: ModelChoice, b: ModelChoice): boolean => a.model === b.model && a.effort === b.effort;

/** What the file of an agent says; a built-in agent has none, and of one that was not read yet nobody knows (`null`). */
export function fileChoice({ builtin, model, effort }: Pick<AgentSummary, 'builtin' | 'model' | 'effort'>): ModelChoice | null {
  if (builtin) return NO_CHOICE;
  return model === undefined ? null : { model, effort: effort ?? null };
}

/**
 * What a new chat begun by hand with `agent` starts with: what the user chose last, as long as the file still says what it said
 * then, else the file. Automations and agents that agents start never ask this: they take the file.
 */
export function choiceFor(agent: Pick<AgentSummary, 'provider'>, file: ModelChoice | null, last: LastModelChoice | undefined): ModelChoice {
  if (file === null) return NO_CHOICE;
  const holds = last !== undefined && last.provider === agent.provider && isSame(last.base ?? NO_CHOICE, file);
  return holds ? { model: last.model, effort: last.effort } : file;
}

/** Keeps a choice the user made in a chat for the next ones with the agent. Its file is not touched. */
export function rememberChoice(agentRef: string, provider: ProviderId, { model, effort }: ModelChoice, file: ModelChoice | null): void {
  if (file === null) return;
  update((st) => {
    const agentMode = agentModeSettingsOf(st.settings);
    const choice: LastModelChoice = { provider, model, effort, at: Date.now(), base: { model: file.model, effort: file.effort } };
    return updateSettings(st, { agentMode: { ...agentMode, lastChoice: { ...agentMode.lastChoice, [agentRef]: choice } } });
  });
}

/** The file of the agent says it now, the agent is gone, or a new one has its name: the choice made in a chat before counts no more. */
export function forgetChoice(agentRef: string): void {
  update((st) => {
    const agentMode = agentModeSettingsOf(st.settings);
    if (!agentMode.lastChoice || !Object.hasOwn(agentMode.lastChoice, agentRef)) return st;
    const { [agentRef]: _gone, ...lastChoice } = agentMode.lastChoice;
    return updateSettings(st, { agentMode: { ...agentMode, lastChoice } });
  });
}

const OWN_DEFAULTS_KEY = 'unimux.ownModels';

interface OwnDefault {
  id: string;
  /** When the chat that ran it was last used. */
  at: number;
}

/** By provider the model its program last took by itself. Only a session tells it, so it is kept for the chats that have none yet. */
function readOwnDefaults(): Readonly<Record<ProviderId, OwnDefault>> {
  try {
    const all: Record<string, Partial<OwnDefault> | null> = JSON.parse(localStorage.getItem(OWN_DEFAULTS_KEY) ?? '{}') ?? {};
    return Object.fromEntries(Object.entries(all).flatMap(([provider, own]) => (typeof own?.id === 'string' && typeof own.at === 'number' ? [[provider, { id: own.id, at: own.at }]] : [])));
  } catch {
    return {};
  }
}

const useOwnDefaults = create(readOwnDefaults);
export const useOwnDefault = (provider: ProviderId): string | undefined => useOwnDefaults((all) => all[provider]?.id);

/** Notes what a session runs for which nobody chose a model; an older chat that is looked at again changes nothing. */
export function rememberOwnDefault(provider: ProviderId, id: string, at: number): void {
  if ((useOwnDefaults.getState()[provider]?.at ?? -Infinity) >= at) return;
  useOwnDefaults.setState({ [provider]: { id, at } });
  try { localStorage.setItem(OWN_DEFAULTS_KEY, JSON.stringify(useOwnDefaults.getState())); } catch { /* full: it holds for this run */ }
}

export interface RunningModel {
  chosen: string | null;
  /** The default the user gave the provider. */
  preset?: string;
  /** What the session said. */
  reported?: string | null;
  /** What the settings of its project name (`useProjectModel`). */
  project?: string;
  /** What the program took by itself the last time (`useOwnDefault`). */
  own?: string;
}

/** The model that really runs: the chosen one, the one its session reported, the default of the user, that of the project, the one the provider marks, the one it took last. */
export function runningModel(models: readonly ModelInfo[], { chosen, preset, reported, project, own }: RunningModel): string | null {
  return chosen ?? reported ?? preset ?? project ?? realModels(models).find((m) => m.default)?.id ?? own ?? null;
}

/**
 * The row of the list for what runs. A chosen model has only its own: another version of it is another model. Of one nobody chose
 * the family is enough: Claude lists `opus` and reports `claude-opus-5-6`.
 */
export function rowOf(models: readonly ModelInfo[], chosen: string | null, running: string | null): ModelInfo | undefined {
  const id = chosen ?? running;
  if (id === null) return undefined;
  const own = realModels(models).find((m) => m.id === id);
  return own ?? (chosen === null ? realModels(models).find((m) => isSameFamily(m.id, id)) : undefined);
}

/** The effort that a model runs with: the chosen one if it has it, else its own. */
export function effortOf(model: ModelInfo | undefined, chosen: string | null | undefined): string | null {
  const levels = model?.efforts ?? [];
  if (chosen && levels.includes(chosen)) return chosen;
  return model?.defaultEffort && levels.includes(model.defaultEffort) ? model.defaultEffort : null;
}

/** The choice of another model: a level it lacks gives way to its own. */
export const withModel = (model: ModelInfo | { id: string; efforts?: string[] }, effort: string | null): ModelChoice => ({
  model: model.id, effort: effort !== null && model.efforts?.includes(effort) ? effort : null,
});
