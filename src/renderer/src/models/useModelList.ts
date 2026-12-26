/** The models of the providers as last read, one list for the whole window. Only an open picker may start a program for one. */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ModelInfo, ModelList } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import { rememberModels } from './modelNames';

export interface ModelListState {
  /** `null` until the first answer. */
  list: ModelList | null;
  /** The program of the provider is being asked. */
  isReading: boolean;
}

const UNREAD: ModelListState = { list: null, isReading: false };
const NONE: ModelList = { source: 'none', models: [] };

const useLists = create<Readonly<Record<ProviderId, ModelListState>>>(() => ({}));
/** By provider the numbers of the last read and of the last one that was answered: an older answer that comes after it is dropped. */
const reads = new Map<ProviderId, { last: number; answered: number }>();

const change = (provider: ProviderId, part: Partial<ModelListState>): void => {
  useLists.setState((all) => ({ [provider]: { ...(all[provider] ?? UNREAD), ...part } }));
};

/** Reads the list; `refresh` asks the program of the provider again. The rows that are there stay until the answer has some. */
export async function readModels(provider: ProviderId, refresh = false): Promise<void> {
  const count = reads.get(provider) ?? { last: 0, answered: 0 };
  reads.set(provider, count);
  const read = ++count.last;
  if (refresh || !useLists.getState()[provider]?.list) change(provider, { isReading: true });
  let list: ModelList;
  try {
    const answer = await window.mc.chat.models(provider, refresh ? { refresh } : undefined);
    list = Array.isArray(answer?.models) ? answer : NONE;
  } catch {
    list = { ...NONE, problem: 'failed' };
  }
  if (read < count.answered) return;
  count.answered = read;
  const before = useLists.getState()[provider]?.list;
  // A list that could not be read again is no reason to take the last one away.
  if (list.models.length === 0 && before && before.models.length > 0) list = { ...before, problem: list.problem };
  rememberModels(provider, list.models);
  change(provider, read === count.last ? { list, isReading: false } : { list });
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
  const again = (): void => { if (shown !== null) void readModels(shown, true); };
  window.mc.on('auth:state', (login) => { if (login.status === 'success') again(); });
  window.mc.on('providers:signin', again);
}

const NO_MODELS: readonly ModelInfo[] = [];

/** The list of `provider` (`null`: of none). `isOpen`: a picker shows it, so its program may be asked. `isReady`: a session runs; some know their models only then. */
export function useModelList(provider: ProviderId | null, { isOpen = false, isReady = false }: { isOpen?: boolean; isReady?: boolean } = {}): ModelListState {
  useEffect(() => {
    if (provider === null) return;
    follow();
    void readModels(provider);
  }, [provider, isReady]);
  // The last list is there at once, and the program is asked again unless it told this one in this run.
  useEffect(() => {
    if (provider === null || !isOpen) return;
    shown = provider;
    if (useLists.getState()[provider]?.list?.source !== 'live') void readModels(provider, true);
    return () => { if (shown === provider) shown = null; };
  }, [provider, isOpen]);
  return useLists((all) => (provider === null ? UNREAD : all[provider] ?? UNREAD));
}

export const modelsOf = ({ list }: ModelListState): readonly ModelInfo[] => list?.models ?? NO_MODELS;
