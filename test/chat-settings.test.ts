import { describe, expect, it } from 'vitest';
import { AGENT_MODE_DEFAULTS, agentModeSettingsOf, normalizeAgentModeSettings } from '../src/shared/chat';
import { defaultState, normalizeState } from '../src/shared/state';

describe('agent mode settings', () => {
  it('fills the defaults', () => {
    expect(normalizeAgentModeSettings(undefined)).toEqual({
      maxLiveSessions: 6, idleStopMinutes: 10, approvalTimeoutMinutes: 30, defaultPermission: 'ask', openThreads: [],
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
      maxLiveSessions: 16, idleStopMinutes: 1, approvalTimeoutMinutes: 30, defaultPermission: 'ask',
      openThreads: ['a', ...many.slice(0, 19)], archiveAfterDays: 0, caps: { perProject: 1, maxDepth: 2, perMinute: 6, perDay: 1000 }, future: { kept: true },
    });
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
  it('normalizes a saved agentMode inside normalizeState', () => {
    const raw = JSON.parse(JSON.stringify(defaultState('win32')));
    raw.settings.agentMode = { maxLiveSessions: 3, openThreads: ['x', 'x'], caps: { perDay: 7, extra: 1 }, later: 'kept' };
    expect(normalizeState(raw)?.settings.agentMode).toEqual({
      maxLiveSessions: 3, idleStopMinutes: 10, approvalTimeoutMinutes: 30, defaultPermission: 'ask', openThreads: ['x'],
      archiveAfterDays: 14, caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 7, extra: 1 }, later: 'kept',
    });
    const broken = JSON.parse(JSON.stringify(defaultState('win32')));
    broken.settings.agentMode = null;
    expect(normalizeState(broken)?.settings.agentMode).toEqual(AGENT_MODE_DEFAULTS);
  });
});
