import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_MODE_DEFAULTS, PER_REQUEST_DEFAULT, perRequestOf, agentModeSettingsOf, normalizeAgentModeSettings } from '../src/shared/chat';
import { defaultState, normalizeState } from '../src/shared/state';
import { mergeStateEdit } from '../src/shared/stateEdits';
import { pruneEdit } from '../src/shared/statePatch';
import type { AppState } from '../src/shared/types';

describe('agent mode settings', () => {
  it('fills the defaults', () => {
    expect(normalizeAgentModeSettings(undefined)).toEqual({
      maxLiveSessions: 6, idleStopMinutes: 10, approvalTimeoutMinutes: 30, defaultPermission: 'auto', openThreads: [],
      archiveAfterDays: 14, caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 60 },
    });
    expect(normalizeAgentModeSettings('x')).toEqual(AGENT_MODE_DEFAULTS);
  });
  it('clamps, drops full access and keeps unknown keys', () => {
    const many = Array.from({ length: 30 }, (_, i) => `t${i}`);
    expect(normalizeAgentModeSettings({
      maxLiveSessions: 99, idleStopMinutes: 0, approvalTimeoutMinutes: 'x', defaultPermission: 'full',
      openThreads: ['a', 'a', 3, ...many], archiveAfterDays: 0, caps: { perProject: 0, maxDepth: 5, perMinute: 6.7, perDay: 5000 }, future: { kept: true },
    })).toEqual({
      maxLiveSessions: 16, idleStopMinutes: 1, approvalTimeoutMinutes: 30, defaultPermission: 'auto',
      openThreads: ['a', ...many.slice(0, 19)], archiveAfterDays: 0, caps: { perProject: 1, maxDepth: 2, perMinute: 6, perDay: 1000 }, future: { kept: true },
    });
  });
  it('takes "ask" only for a choice of the user: earlier builds wrote it for everybody', () => {
    const level = (agentMode: object) => normalizeAgentModeSettings(agentMode).defaultPermission;
    expect([level({ defaultPermission: 'ask' }), level({ defaultPermission: 'ask', permissionChosen: 'yes' }), level({ defaultPermission: 'auto' })]).toEqual(['auto', 'auto', 'auto']);
    expect(normalizeAgentModeSettings({ defaultPermission: 'ask', permissionChosen: true })).toMatchObject({ defaultPermission: 'ask', permissionChosen: true });
  });
  it('keeps auto, floors fractions and takes the defaults for non-finite numbers', () => {
    expect(normalizeAgentModeSettings({ defaultPermission: 'auto', archiveAfterDays: 400.9, idleStopMinutes: Number.NaN, caps: { maxDepth: -1, perMinute: Infinity } })).toMatchObject({
      defaultPermission: 'auto', archiveAfterDays: 365, idleStopMinutes: 10, caps: { perProject: 8, maxDepth: 0, perMinute: 6, perDay: 60 },
    });
  });
  it('reads the settings of a state, absent or not', () => {
    expect(agentModeSettingsOf({})).toEqual(AGENT_MODE_DEFAULTS);
    expect(agentModeSettingsOf({ agentMode: { maxLiveSessions: 3 } }).maxLiveSessions).toBe(3);
  });
  it('leaves a state without agentMode without it', () => {
    const s = normalizeState(JSON.parse(JSON.stringify(defaultState('win32'))));
    expect(s?.settings.agentMode).toBeUndefined();
  });
  it('keeps the key that sends only when it is Ctrl+Enter', () => {
    expect(normalizeAgentModeSettings({ sendKey: 'modEnter' }).sendKey).toBe('modEnter');
    for (const sendKey of ['enter', true, null]) expect('sendKey' in normalizeAgentModeSettings({ sendKey }), String(sendKey)).toBe(false);
  });

  it('keeps the last choice per agent with what can be trusted in it', () => {
    const one = (choice: unknown) => normalizeAgentModeSettings({ lastChoice: { 'unimux:a': choice } }).lastChoice?.['unimux:a'];
    expect(one({ provider: 'claude', model: 'opus[1m]', effort: 'high', at: 7.9, base: { model: null, effort: 'low' }, extra: 1 }))
      .toEqual({ provider: 'claude', model: 'opus[1m]', effort: 'high', at: 7, base: { model: null, effort: 'low' } });
    expect(one({ provider: 'claude', model: null, effort: '--x' })).toEqual({ provider: 'claude', model: null, effort: null, at: 0 });
    for (const bad of [{ model: 'm' }, { provider: 'NO', model: 'm' }, { provider: 'pi', model: 'a b' }, 'x', null]) expect(one(bad), JSON.stringify(bad)).toBeUndefined();
    for (const none of [{}, [], 'x']) expect('lastChoice' in normalizeAgentModeSettings({ lastChoice: none })).toBe(false);
  });

  it('keeps the newest 100 choices', () => {
    const lastChoice = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`unimux:a${i}`, { provider: 'claude', model: null, effort: 'high' }]));
    const kept = Object.keys(normalizeAgentModeSettings({ lastChoice }).lastChoice!);
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([100, 'unimux:a1', 'unimux:a100']);
  });

  it('takes a choice made again for the newest, also after the edit of the state', () => {
    const choose = (state: AppState, agentRef: string, at: number): AppState => {
      const mode = agentModeSettingsOf(state.settings);
      const lastChoice = { ...mode.lastChoice, [agentRef]: { provider: 'claude', model: 'opus', effort: 'high', at } };
      const edit = pruneEdit({ id: 'e', base: state, next: { ...state, settings: { ...state.settings, agentMode: { ...mode, lastChoice } } } });
      return normalizeState(JSON.parse(JSON.stringify(mergeStateEdit(state, edit))))!;
    };
    let state = defaultState('win32');
    for (let i = 0; i < 100; i++) state = choose(state, `unimux:a${i}`, i + 1);
    state = choose(choose(state, 'unimux:a0', 500), 'unimux:a100', 501);
    const kept = state.settings.agentMode!.lastChoice!;
    expect([Object.keys(kept).length, 'unimux:a0' in kept, 'unimux:a1' in kept, 'unimux:a2' in kept, 'unimux:a100' in kept]).toEqual([100, true, false, true, true]);
  });

  it('gives a state of 1.2.8 none of the new fields', () => {
    const { settings } = normalizeState(JSON.parse(readFileSync('test/fixtures/state-1.2.8-rich.json', 'utf8')))!;
    expect(settings.agentMode).toBeUndefined();
    expect(Object.keys(normalizeAgentModeSettings({})).filter((key) => key === 'sendKey' || key === 'lastChoice')).toEqual([]);
    expect(Object.values(settings.providers ?? {}).filter((prefs) => 'defaultEffort' in prefs)).toEqual([]);
  });

  it('keeps the order of the list and its folded groups, each row once, and drops what is none', () => {
    const { listOrder, listFolded } = normalizeAgentModeSettings({ listOrder: ['unimux:a', 'channel:g', 'unimux:a', '', 3], listFolded: ['g', 'g'] });
    expect([listOrder, listFolded]).toEqual([['unimux:a', 'channel:g'], ['g']]);
    for (const none of [[], 'x', null, [1]]) expect(Object.keys(normalizeAgentModeSettings({ listOrder: none, listFolded: none })).filter((key) => key.startsWith('list'))).toEqual([]);
    expect(normalizeAgentModeSettings({ listOrder: Array.from({ length: 600 }, (_, i) => `a${i}`) }).listOrder).toHaveLength(500);
  });

  it('keeps what was chosen for an agent or a group, value by value, and at most 500 of them', () => {
    const of = (agents: unknown) => normalizeAgentModeSettings({ agents }).agents;
    const whole = { speaker: 'm2', isQuiet: true, onLimit: 'resume', hidesResults: true };
    expect(of({ 'unimux:a': whole, 'channel:c1': { isQuiet: true, speaker: 'f9', more: 1 }, 'unimux:b': { isQuiet: false, onLimit: 'wait', hidesResults: false }, nobody: whole })).toEqual({ 'unimux:a': whole, 'channel:c1': { isQuiet: true } });
    for (const nothing of [null, [], {}, { 'unimux:a': {} }, { 'unimux:a': 5 }]) expect('agents' in normalizeAgentModeSettings({ agents: nothing })).toBe(false);
    expect(Object.keys(of(Object.fromEntries(Array.from({ length: 502 }, (_, i) => [`unimux:a${i}`, { isQuiet: true }])))!)).toHaveLength(500);
  });

  it('keeps a saved limit per request within its bounds, and none stays none', () => {
    const of = (perRequest?: unknown) => normalizeAgentModeSettings({ caps: { perRequest } }).caps;
    expect([5, 0, 7.8, 900].map((n) => of(n).perRequest)).toEqual([5, 1, 7, 200]);
    for (const none of [undefined, null, '5']) expect('perRequest' in of(none)).toBe(false);
    expect([perRequestOf(of()), perRequestOf(of(5))]).toEqual([PER_REQUEST_DEFAULT, 5]);
  });

  it('normalizes a saved agentMode inside normalizeState', () => {
    const raw = JSON.parse(JSON.stringify(defaultState('win32')));
    raw.settings.agentMode = { maxLiveSessions: 3, openThreads: ['x', 'x'], caps: { perDay: 7, extra: 1 }, later: 'kept' };
    expect(normalizeState(raw)?.settings.agentMode).toEqual({
      maxLiveSessions: 3, idleStopMinutes: 10, approvalTimeoutMinutes: 30, defaultPermission: 'auto', openThreads: ['x'],
      archiveAfterDays: 14, caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 7, extra: 1 }, later: 'kept',
    });
    const broken = JSON.parse(JSON.stringify(defaultState('win32')));
    broken.settings.agentMode = null;
    expect(normalizeState(broken)?.settings.agentMode).toEqual(AGENT_MODE_DEFAULTS);
  });
});
