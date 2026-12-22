import { describe, expect, it } from 'vitest';
import { defaultState, normalizeState } from '../src/shared/state';

const load = (agentModeNoticeSeen: unknown) => normalizeState({ ...defaultState('win32'), settings: { ...defaultState('win32').settings, agentModeNoticeSeen } } as never, 'win32');

describe('settings.agentModeNoticeSeen', () => {
  it('is kept only when it is true', () => {
    expect(load(true)?.settings.agentModeNoticeSeen).toBe(true);
    expect(JSON.stringify(load('yes')?.settings)).not.toContain('agentModeNoticeSeen');
    expect(JSON.stringify(load(undefined)?.settings)).not.toContain('agentModeNoticeSeen');
  });
});
