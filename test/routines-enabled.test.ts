import { describe, expect, it } from 'vitest';
import { defaultState, normalizeState } from '../src/shared/state';

describe('settings.routinesEnabled', () => {
  it('is opt-in and kept only when true', () => {
    const base = defaultState('win32');
    const load = (v: unknown) => normalizeState({ ...base, settings: { ...base.settings, routinesEnabled: v } }, 'win32')!.settings;
    expect(normalizeState(base, 'win32')!.settings.routinesEnabled).toBeUndefined();
    expect(load(true).routinesEnabled).toBe(true);
    expect(load('yes').routinesEnabled).toBeUndefined();
    // The key itself is dropped from what is saved.
    expect('routinesEnabled' in JSON.parse(JSON.stringify(load(false)))).toBe(false);
  });
});
