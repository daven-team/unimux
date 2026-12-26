// The settings of this computer (`desk.json`, not `state.json`): how unimux behaves outside its window. Read when Settings shows
// them and after every change; a change that cannot be saved puts the old value back and says so.
import { useEffect } from 'react';
import { create } from 'zustand';
import { tr } from '../i18n';
import { sayNotSaved } from './notSaved';

/** What is saved; absent is the default. */
export interface BehaviourNow {
  startWithSystem?: boolean;
  /** Why the start with the system does not follow its switch. */
  startBlocked?: 'taskManager' | 'unavailable';
  background?: boolean;
  keepAwake?: 'working' | 'always' | 'never';
  /** The computer has a battery: it is kept awake only on mains power. */
  hasBattery?: boolean;
  graphics?: 'off';
  /** Only `on: false` is stored. */
  island?: { on?: boolean };
  dock?: { on?: boolean };
}

/** `null` goes back to the default. */
export type BehaviourPatch = {
  startWithSystem?: boolean;
  background?: boolean | null;
  keepAwake?: BehaviourNow['keepAwake'] | null;
  graphics?: 'off' | null;
  island?: { on: false | null };
  dock?: { on: false | null };
};

interface Bridge {
  get(): Promise<BehaviourNow>;
  set(patch: BehaviourPatch): Promise<BehaviourNow>;
  /** Comes with `graphics`: starts unimux anew. */
  restart?(): Promise<void>;
}

const bridge = (): Bridge => (window.mc as unknown as { behaviour: Bridge }).behaviour;

const useNow = create<{ now: BehaviourNow | null; isFailed: boolean }>(() => ({ now: null, isFailed: false }));

/** An older answer that comes late is dropped. */
let newest = 0;

export async function readBehaviour(): Promise<void> {
  const mine = ++newest;
  try {
    const now = await bridge().get();
    if (mine === newest) useNow.setState({ now, isFailed: false });
  } catch {
    if (mine === newest) useNow.setState({ isFailed: true });
  }
}

/** Every value with the changes of `patch` in it. */
function patched(now: BehaviourNow, patch: BehaviourPatch): BehaviourNow {
  const next: Record<string, unknown> = { ...now };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = typeof value === 'object' ? { ...next[key] as object, on: value.on ?? undefined } : value;
  }
  return next;
}

export async function setBehaviour(patch: BehaviourPatch): Promise<void> {
  const before = useNow.getState().now ?? {};
  const mine = ++newest;
  useNow.setState({ now: patched(before, patch) });
  try {
    const now = await bridge().set(patch);
    if (mine === newest) useNow.setState({ now });
  } catch {
    if (mine === newest) useNow.setState({ now: before });
    sayNotSaved(tr, () => void setBehaviour(patch));
  }
}

/** Starts unimux anew, for a setting that counts from the next start; null where the app cannot. */
export const restartUnimux = (): (() => void) | null => {
  const { restart } = bridge();
  return restart ? () => void restart() : null;
};

/** The settings of this computer, followed; `now` is null until they are read. */
export function useBehaviour(): { now: BehaviourNow | null; isFailed: boolean } {
  useEffect(() => {
    void readBehaviour();
    // Another window, or the menu of the island, may change them.
    const on = window.mc.on as unknown as (channel: string, cb: (now: BehaviourNow) => void) => () => void;
    return on('behaviour:changed', (now) => {
      newest++;
      useNow.setState({ now, isFailed: false });
    });
  }, []);
  return useNow();
}
