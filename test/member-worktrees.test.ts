import { describe, expect, it } from 'vitest';
import { normalizeState, defaultState } from '../src/shared/state';
import { memberWorktreesOn } from '../src/shared/conductor';

describe('settings.memberWorktrees', () => {
  it('keeps only false', () => {
    const base = defaultState('win32');
    const load = (v: unknown) => normalizeState({ ...base, settings: { ...base.settings, memberWorktrees: v } }, 'win32')!.settings;
    expect(load(false).memberWorktrees).toBe(false);
    // The key itself is dropped from what is saved.
    const saved = (settings: object) => 'memberWorktrees' in JSON.parse(JSON.stringify(settings));
    expect(saved(load(true))).toBe(false);
    expect(saved(load('yes'))).toBe(false);
    expect(saved(normalizeState(base, 'win32')!.settings)).toBe(false);
  });
  it('is on when absent', () => {
    expect(memberWorktreesOn({})).toBe(true);
    expect(memberWorktreesOn({ memberWorktrees: false })).toBe(false);
  });
});
