import { describe, expect, it } from 'vitest';
import { defaultState, normalizeState } from '../src/shared/state';

describe('agent tools settings (1.2.8)', () => {
  const load = (key: 'agentTools' | 'agentToolsConfirm', value: unknown) => {
    const raw = JSON.parse(JSON.stringify(defaultState())) as { settings: Record<string, unknown> };
    if (value === undefined) delete raw.settings[key];
    else raw.settings[key] = value;
    return normalizeState(raw)!.settings[key];
  };

  it('agent tools switches default to on, only false turns them off', () => {
    for (const key of ['agentTools', 'agentToolsConfirm'] as const) {
      expect(defaultState().settings[key]).toBe(true);
      expect(load(key, undefined)).toBe(true);
      expect(load(key, 'no')).toBe(true);
      expect(load(key, 0)).toBe(true);
      expect(load(key, false)).toBe(false);
      expect(load(key, true)).toBe(true);
    }
  });
});
