import { describe, expect, it } from 'vitest';
import { ensureProviderProfile, genericProfileName, profileCliChoices, PROVIDER_COLORS } from '../src/shared/profiles';
import { defaultState, setProviderEnabled } from '../src/shared/state';
import { commandPreview, toggleFlag, AGENT_PRESETS } from '../src/shared/agentPresets';

describe('provider profiles', () => {
  it('creates one profile per enabled provider, once', () => {
    const s0 = defaultState('win32');
    const s1 = ensureProviderProfile(s0, 'gemini');
    const p = s1.profiles.find((x) => x.cli === 'gemini')!;
    expect(p).toMatchObject({ id: 'gemini', name: 'Gemini', args: '' });
    expect(ensureProviderProfile(s1, 'gemini')).toBe(s1);
  });
  it('picks another id when the provider id is taken by a profile of another CLI', () => {
    const s0 = defaultState('win32');
    const taken = { ...s0, profiles: [...s0.profiles, { id: 'qwen', name: 'Mine', cli: 'claude' as const, args: '', color: '#000000' }] };
    expect(ensureProviderProfile(taken, 'qwen').profiles.find((x) => x.cli === 'qwen')?.id).toBe('qwen-profile');
  });
  it('enabling writes the pref and the profile, disabling keeps the profile', () => {
    const on = setProviderEnabled(defaultState('win32'), 'kimi', true);
    expect(on.settings.providers?.kimi?.enabled).toBe(true);
    expect(on.profiles.some((p) => p.cli === 'kimi')).toBe(true);
    const off = setProviderEnabled(on, 'kimi', false);
    expect(off.settings.providers?.kimi?.enabled).toBe(false);
    expect(off.profiles.some((p) => p.cli === 'kimi')).toBe(true);
  });
  it('presets and previews work for providers', () => {
    expect(AGENT_PRESETS.goose ?? []).toEqual([]);
    expect(commandPreview('cursor', '--foo')).toBe('cursor-agent --foo');
    expect(toggleFlag('', 'goose', '--x', true)).toBe('--x');
  });
  it('offers enabled providers in the picker and keeps an unknown current value', () => {
    const prefs = { gemini: { enabled: true }, qwen: { enabled: false }, antigravity: { enabled: true } };
    expect(profileCliChoices('claude', prefs, true).map((c) => c.cli)).toEqual(['claude', 'codex', 'gemini', 'shell']);
    expect(profileCliChoices('claude', prefs, false).map((c) => c.cli)).toEqual(['claude', 'codex', 'shell']);
    expect(profileCliChoices('future-cli', prefs, true).at(-1)).toEqual({ cli: 'future-cli', available: false });
    expect(profileCliChoices('gemini', prefs, false).at(-1)).toEqual({ cli: 'gemini', available: false });
  });
  it('colours and names provider profiles from the registry', () => {
    expect(PROVIDER_COLORS.claude).toBe('#d97757');
    const s = ensureProviderProfile(defaultState('win32'), 'cursor');
    expect(s.profiles.find((p) => p.cli === 'cursor')?.color).toBe(PROVIDER_COLORS.cursor);
    expect(genericProfileName({ id: 'x', name: 'Cursor', cli: 'cursor' })).toBe(true);
    expect(genericProfileName({ id: 'x', name: 'claude code', cli: 'claude' })).toBe(true);
    expect(genericProfileName({ id: 'x', name: 'Mine', cli: 'gemini' })).toBe(false);
    expect(ensureProviderProfile(s, 'antigravity')).toBe(s);
  });
});
