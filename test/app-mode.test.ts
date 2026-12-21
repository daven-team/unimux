import { describe, expect, it } from 'vitest';
import { effectiveAppMode, normalizeAppMode } from '../src/shared/appMode';
import { defaultState, normalizeState } from '../src/shared/state';

describe('app mode', () => {
  it('keeps only the two modes and falls back to cli', () => {
    expect(normalizeAppMode('agent')).toBe('agent');
    expect(normalizeAppMode('cli')).toBe('cli');
    for (const bad of [undefined, null, 'Agent', ' agent', 1, {}, []]) expect(normalizeAppMode(bad)).toBe('cli');
  });
  it('is cli for every existing user and for new installs', () => {
    expect(defaultState().settings.appMode).toBe('cli');
    const { appMode: _gone, ...old } = defaultState().settings;
    expect(normalizeState({ ...defaultState(), settings: old })!.settings.appMode).toBe('cli');
    expect(normalizeState({ ...defaultState(), settings: { appMode: 'agent' } })!.settings.appMode).toBe('agent');
  });
  it('an agent mode that is switched off is cli', () => {
    expect(effectiveAppMode('agent', false)).toBe('cli');
    expect(effectiveAppMode('agent', true)).toBe('agent');
  });
  it('writes the intro flag only when it is true', () => {
    const on = normalizeState({ ...defaultState(), settings: { agentModeIntroDismissed: true } })!;
    expect(on.settings.agentModeIntroDismissed).toBe(true);
    const off = normalizeState({ ...defaultState(), settings: { agentModeIntroDismissed: 'yes' } })!;
    expect(JSON.stringify(off.settings)).not.toContain('agentModeIntroDismissed');
  });
});
