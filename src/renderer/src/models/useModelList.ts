/**
 * The models of the providers as last read, one list for the whole window. An open picker may start a program for one, and a chat
 * that has not begun does it once at the side when nobody knows them.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ModelInfo, ModelList } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import { useProviderView, whyNotReady } from '../agent/providerReady';
import { whenFirstShown } from '../windowShown';
import { rememberModels } from './modelNames';

export interface ModelListState {
  /** `null` until the first answer. */
  list: ModelList | null;
  /** The program of the provider is being asked. */
  isReading: boolean;
  /** How many answers came without asking the program: each may be of another account, version or default. */
  looks: number;
}

const UNREAD: ModelListState = { list: null, isReading: false, looks: 0 };
const NONE: ModelList = { source: 'none', models: [] };

const useLists = create<Readonly<Record<ProviderId, ModelListState>>>(() => ({}));
/** The models that the settings of a project name for its sessions, by provider and project. */
const useProjectModels = create<Readonly<Record<string, string | null>>>(() => ({}));
const inProject = (provider: ProviderId, projectId: string): string => `${provider} ${projectId}`;
/** By provider the numbers of the last read and of the last one that was answered: an older answer that comes after it is dropped. */
const reads = new Map<ProviderId, { last: number; answered: number }>();

const change = (provider: ProviderId, part: Partial<ModelListState>): void => {
  useLists.setState((all) => ({ [provider]: { ...(all[provider] ?? UNREAD), ...part } }));
};

/** Reads the list; the `options` say whether the program of the provider is asked for it (`window.mc.chat.models`). The rows that are there stay until the answer has some. */
export async function readModels(provider: ProviderId, options?: { refresh?: boolean; ifUnknown?: boolean; projectId?: string }): Promise<void> {
  const count = reads.get(provider) ?? { last: 0, answered: 0 };
  reads.set(provider, count);
  const read = ++count.last;
  if (options?.refresh || !useLists.getState()[provider]?.list) change(provider, { isReading: true });
  let list: ModelList;
  try {
    const answer = await window.mc.chat.models(provider, options);
    list = Array.isArray(answer?.models) ? answer : NONE;
  } catch {
    list = { ...NONE, problem: 'failed' };
  }
  if (options?.projectId !== undefined) useProjectModels.setState({ [inProject(provider, options.projectId)]: list.projectModel ?? null });
  if (read < count.answered) return;
  count.answered = read;
  const before = useLists.getState()[provider]?.list;
  // A list that could not be read again is no reason to take the last one away.
  if (list.models.length === 0 && before && before.models.length > 0) list = { ...before, source: before.source === 'live' ? 'saved' : before.source, problem: list.problem };
  rememberModels(provider, list.models);
  const looks = (useLists.getState()[provider]?.looks ?? 0) + (options?.refresh || options?.ifUnknown ? 0 : 1);
  change(provider, read === count.last ? { list, looks, isReading: false } : { list, looks });
}

/** Whose list a picker shows now. */
let shown: ProviderId | null = null;
let isFollowing = false;
/** Lists change while a session runs, after a sign-in and after an update. */
function follow(): void {
  if (isFollowing) return;
  isFollowing = true;
  window.mc.on('chat:models', ({ provider }) => { if (useLists.getState()[provider]) void readModels(provider); });
  // Who signed in from the picker sees the models without closing it.
  const again = (): void => { if (shown !== null) void readModels(shown, { refresh: true }); };
  window.mc.on('auth:state', (login) => { if (login.status === 'success') again(); });
  window.mc.on('providers:signin', again);
}

const NO_MODELS: readonly ModelInfo[] = [];

/** Runs `run` once the window was shown and has nothing else to do; the returned function takes it back. */
function aside(run: () => void): () => void {
  let isDue = true;
  const go = (): void => { if (isDue) run(); };
  whenFirstShown(() => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2000 });
    else window.setTimeout(go, 0);
  });
  return () => { isDue = false; };
}

export interface ModelListUse {
  /** A picker shows the list, so its program may be asked. */
  isOpen?: boolean;
  /** A session runs; some know their models only then. */
  isReady?: boolean;
  /** What is on the screen has not begun, so nothing but the list says which model it gets. */
  isNew?: boolean;
  /** Where it runs: the settings of a project may name a model of their own (`useProjectModel`). */
  projectId?: string;
  /** Which chat it is for: another one looks again, for the settings of the program may have changed meanwhile. */
  chatKey?: string;
}

/** The list of `provider` (`null`: of none). */
export function useModelList(provider: ProviderId | null, { isOpen = false, isReady = false, isNew = false, projectId, chatKey }: ModelListUse = {}): ModelListState {
  const view = useProviderView(provider);
  // Another version may have others.
  const version = view?.version;
  useEffect(() => {
    if (provider === null) return;
    follow();
    void readModels(provider, projectId === undefined ? undefined : { projectId });
  }, [provider, isReady, version, projectId, chatKey]);
  // The last list is there at once, and the program is asked again unless it told this one in this run.
  useEffect(() => {
    if (provider === null || !isOpen) return;
    shown = provider;
    if (useLists.getState()[provider]?.list?.source !== 'live') void readModels(provider, { refresh: true });
    return () => { if (shown === provider) shown = null; };
  }, [provider, isOpen]);
  const state = useLists((all) => (provider === null ? UNREAD : all[provider] ?? UNREAD));
  const isDue = isNew && state.list !== null && state.list.source !== 'live' && view !== undefined && whyNotReady(view) === null;
  // The answer to this counts as no look, so nobody asks in a loop.
  useEffect(() => (provider !== null && isDue ? aside(() => void readModels(provider, { ifUnknown: true })) : undefined), [provider, isDue, version, state.looks]);
  return state;
}

/** The model that runs in a project when nobody chose one, if its own settings name one; `useModelList` with the project reads it. */
export const useProjectModel = (provider: ProviderId, projectId?: string): string | undefined =>
  useProjectModels((all) => (projectId === undefined ? undefined : all[inProject(provider, projectId)] ?? undefined));

export const modelsOf = ({ list }: ModelListState): readonly ModelInfo[] => list?.models ?? NO_MODELS;
