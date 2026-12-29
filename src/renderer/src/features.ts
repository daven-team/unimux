// The feature switches of this run, read once from the app at boot (`app:features`) and cached for the whole page.
import { useSyncExternalStore } from 'react';
import { FEATURE_DEFAULTS, FEATURE_IDS, type FeatureFlags, type FeatureId } from '../../shared/features';

let flags: FeatureFlags = { ...FEATURE_DEFAULTS };
const listeners = new Set<() => void>();

/** Reads the switches from the app; on any failure the defaults stay. Never rejects. */
export async function loadFeatures(): Promise<void> {
  try {
    const answer = (await window.mc.features()) as Partial<Record<string, unknown>> | null;
    const next = { ...FEATURE_DEFAULTS };
    for (const id of FEATURE_IDS) {
      if (typeof answer?.[id] === 'boolean') next[id] = answer[id] as boolean;
    }
    set(next);
  } catch {
    set({ ...FEATURE_DEFAULTS });
  }
}

function set(next: FeatureFlags): void {
  flags = next;
  for (const listener of listeners) listener();
}

/** The switches as somebody else told them: the small chat, which may not ask, has them from Rust. */
export function takeFeatures(told: Partial<FeatureFlags>): void {
  if (FEATURE_IDS.some((id) => told[id] !== undefined && told[id] !== flags[id])) set({ ...flags, ...told });
}

export function featureOn(id: FeatureId): boolean {
  return flags[id];
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every switch at once (the same object until the switches are read again). */
export function featureFlags(): FeatureFlags {
  return flags;
}

/** Every switch at once, re-rendering when they are read again. */
export function useFeatureFlags(): FeatureFlags {
  return useSyncExternalStore(subscribe, featureFlags);
}

export function useFeature(id: FeatureId): boolean {
  return useSyncExternalStore(subscribe, () => flags[id]);
}
