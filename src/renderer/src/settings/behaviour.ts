// The settings of this computer (`desk.json` and what the system keeps, not `state.json`): how unimux behaves outside its window.
// Read when Settings shows them and after every change; a change that cannot be saved puts the saved value back and says so.
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ComputerNow } from '../../../shared/computer';
import type { Behaviour, BehaviourPatch } from '../../../shared/desk';
import { tr } from '../i18n';
import { sayNotSaved } from '../notSaved';

interface Shown<Now> { now: Now | null; isFailed: boolean }

/** What the app keeps, with the changes on their way to it already in it. */
function followed<Now, Patch>(io: { get(): Promise<Now>; set(patch: Patch): Promise<Now>; patched(now: Now, patch: Patch): Now }) {
  const useShown = create<Shown<Now>>(() => ({ now: null, isFailed: false }));
  let saved: Now | null = null;
  let waiting: readonly Patch[] = [];
  let newest = 0;
  let answered = 0;
  const show = () => useShown.setState({ now: saved && waiting.reduce(io.patched, saved), isFailed: false });
  /** An answer to an older question than the last one answered is dropped. */
  const take = (mine: number, now: Now) => {
    if (mine < answered) return;
    answered = mine;
    saved = now;
  };
  const read = async (): Promise<void> => {
    const mine = ++newest;
    try {
      take(mine, await io.get());
      show();
    } catch {
      if (mine === newest) useShown.setState({ isFailed: true });
    }
  };
  const set = async (patch: Patch): Promise<void> => {
    const mine = ++newest;
    waiting = [...waiting, patch];
    show();
    try {
      take(mine, await io.set(patch));
    } catch {
      sayNotSaved(tr, () => void set(patch));
    } finally {
      waiting = waiting.filter((other) => other !== patch);
      show();
    }
  };
  /** What the app tells by itself. */
  const tell = (now: Now) => { take(++newest, now); show(); };
  return { useShown, read, set, tell };
}

/** Whether the island or the dock is there now: one that is hidden for a while is off until then. */
export const isOut = (part: Behaviour['island'] | Behaviour['dock']): boolean => part?.on !== false && (part?.hiddenUntil ?? 0) <= Date.now();

/** Every value with the changes of `patch` in it. */
function patched(now: Behaviour, patch: BehaviourPatch): Behaviour {
  const next: Record<string, unknown> = { ...now };
  const put = (into: Record<string, unknown>, key: string, value: unknown) => { if (value === null) delete into[key]; else into[key] = value; };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || typeof value !== 'object') { put(next, key, value); continue; }
    const group = { ...next[key] as object };
    for (const [field, inner] of Object.entries(value)) put(group, field, inner);
    next[key] = group;
  }
  return next;
}

const behaviour = followed<Behaviour, BehaviourPatch>({ get: () => window.mc.behaviour.get(), set: (patch) => window.mc.behaviour.set(patch), patched });

const computer = followed<ComputerNow, boolean>({
  get: () => window.mc.computer.get(),
  set: (on) => window.mc.computer.setStartWithSystem(on),
  patched: ({ hasBattery, graphicsAtStart }, startWithSystem) => ({ hasBattery, graphicsAtStart, startWithSystem }),
});

export const readBehaviour = behaviour.read;
export const setBehaviour = behaviour.set;
export const setStartWithSystem = computer.set;

/** The settings of this computer, followed; `now` is null until they are read. */
export function useBehaviour(): Shown<Behaviour> {
  useEffect(() => {
    void behaviour.read();
    // Another window, or the menu of the island, may change them.
    return window.mc.on('behaviour:changed', behaviour.tell);
  }, []);
  return behaviour.useShown();
}

/** What the system says; null until it is read. */
export function useComputer(): ComputerNow | null {
  useEffect(() => void computer.read(), []);
  return computer.useShown().now;
}
