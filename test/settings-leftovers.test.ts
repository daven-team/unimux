// What the user has changed and has no row of its own any more: it works on, stands behind one row and goes back to the
// defaults with one button (src/shared/settingsLeftovers.ts).
import { describe, expect, it } from 'vitest';
import { agentToolsOf } from '../src/shared/agentTools';
import { AGENT_MODE_DEFAULTS } from '../src/shared/chat';
import { changedLeftovers, LEFTOVERS, resetLeftovers, restoreLeftovers } from '../src/shared/settingsLeftovers';
import { changesOnlySettings, defaultState, repeatSettings, normalizeState, updateSettings } from '../src/shared/state';
import type { AppState, Settings } from '../src/shared/types';

const ids = (s: AppState, platform: 'win32' | 'darwin' = 'win32') => changedLeftovers(s, platform).map((row) => row.id);
const fresh = defaultState('win32');
const { alerts } = fresh.settings;

/** A cell of a server, its status bar hidden. */
function withHiddenBar(s: AppState): AppState {
  const cell = { id: 'c', profileId: 'claude', cwd: '', ssh: { hostId: 'h' }, sshBarHidden: true };
  return { ...s, projects: [{ id: 'p', name: 'P', path: '', color: '', tabs: [{ id: 't', name: 'T', layout: '1x1', cells: [cell] }] }] } as unknown as AppState;
}

/** Every row changed, one after another. */
const CHANGES: Record<string, Partial<Settings>> = {
  updates: { updateMode: 'ask' },
  cellGap: { appearance: { cellGap: 6 } },
  'background-load': { backgroundLoad: 'all' },
  'alert-focused': { alerts: { ...alerts, notifyWhenFocused: !alerts.notifyWhenFocused } },
  'alert-actions': { alerts: { ...alerts, notificationActions: !alerts.notificationActions } },
  'alert-flash': { alerts: { ...alerts, flashWindow: !alerts.flashWindow } },
  'taskbar-badge': { alerts: { ...alerts, taskbarBadge: !alerts.taskbarBadge } },
  'delegation-mode': { delegation: { ...fresh.settings.delegation, mode: fresh.settings.delegation.mode === 'auto' ? 'ask' : 'auto' } },
  memberWorktrees: { memberWorktrees: false },
  maxLiveSessions: { agentMode: { ...AGENT_MODE_DEFAULTS, maxLiveSessions: 2 } },
  idleStopMinutes: { agentMode: { ...AGENT_MODE_DEFAULTS, idleStopMinutes: 45 } },
  approvalTimeoutMinutes: { agentMode: { ...AGENT_MODE_DEFAULTS, approvalTimeoutMinutes: 5 } },
  archiveAfterDays: { agentMode: { ...AGENT_MODE_DEFAULTS, archiveAfterDays: 0 } },
  capsPerProject: { agentMode: { ...AGENT_MODE_DEFAULTS, caps: { ...AGENT_MODE_DEFAULTS.caps, perProject: 3 } } },
  capsMaxDepth: { agentMode: { ...AGENT_MODE_DEFAULTS, caps: { ...AGENT_MODE_DEFAULTS.caps, maxDepth: 0 } } },
  capsPerMinute: { agentMode: { ...AGENT_MODE_DEFAULTS, caps: { ...AGENT_MODE_DEFAULTS.caps, perMinute: 1 } } },
  capsPerDay: { agentMode: { ...AGENT_MODE_DEFAULTS, caps: { ...AGENT_MODE_DEFAULTS.caps, perDay: 5 } } },
  capsPerRequest: { agentMode: { ...AGENT_MODE_DEFAULTS, caps: { ...AGENT_MODE_DEFAULTS.caps, perRequest: 7 } } },
  'ssh-bar': { sshStatusBar: false },
  'ssh-autocomplete': { sshAutocomplete: false },
  'ssh-path-complete': { sshPathComplete: false },
};

describe('the changed settings without a row', () => {
  it('a fresh install has none, also after a save and a load', () => {
    expect(ids(fresh)).toEqual([]);
    expect(ids(fresh, 'darwin')).toEqual([]);
    expect(ids(normalizeState(JSON.parse(JSON.stringify(fresh)))!)).toEqual([]);
  });

  it('each is listed once it was changed, survives a save, and leaves after the reset', () => {
    expect([...Object.keys(CHANGES), 'cells-with-the-bar-hidden'].sort()).toEqual(LEFTOVERS.map((row) => row.id).sort());
    for (const [id, patch] of Object.entries(CHANGES)) {
      const changed = normalizeState(JSON.parse(JSON.stringify(updateSettings(fresh, patch))))!;
      expect(ids(changed, 'darwin'), id).toEqual([id]);
      const reset = resetLeftovers(changed, 'darwin');
      expect(ids(reset, 'darwin'), id).toEqual([]);
      expect(ids(restoreLeftovers(reset, changed, 'darwin'), 'darwin'), id).toEqual([id]);
    }
    const hidden = withHiddenBar(fresh);
    expect(ids(hidden)).toEqual(['cells-with-the-bar-hidden']);
    expect(resetLeftovers(hidden, 'win32').projects[0].tabs[0].cells[0]).not.toHaveProperty('sshBarHidden');
    expect(restoreLeftovers(resetLeftovers(hidden, 'win32'), hidden, 'win32')).toEqual(hidden);
  });

  it('the reset touches nothing else, and what is set after it stays when it is undone', () => {
    const quietHours = { ...alerts.quietHours, enabled: true };
    const before = updateSettings(fresh, {
      updateMode: 'ask', fontSize: 17, alerts: { ...alerts, notifyWhenFocused: true, volume: 0.3, quietHours },
      delegation: { mode: CHANGES['delegation-mode'].delegation!.mode, maxAgents: 3 },
      agentMode: { ...AGENT_MODE_DEFAULTS, maxLiveSessions: 2, defaultPermission: 'auto', openThreads: ['t1'] },
    });
    const reset = resetLeftovers(before, 'win32');
    expect(reset.settings).toMatchObject({
      fontSize: 17, alerts: { volume: 0.3, quietHours, notifyWhenFocused: alerts.notifyWhenFocused }, delegation: { maxAgents: 3 },
      agentMode: { maxLiveSessions: AGENT_MODE_DEFAULTS.maxLiveSessions, defaultPermission: 'auto', openThreads: ['t1'] },
    });
    const later = updateSettings(reset, { fontSize: 20 });
    expect(restoreLeftovers(later, before, 'win32')).toEqual(updateSettings(before, { fontSize: 20 }));
  });

  it('the gap of compact is no change of the user, and the reset gives the gap back to the density', () => {
    const compact = updateSettings(fresh, { appearance: { density: 'compact' } });
    expect(ids(compact)).toEqual([]);
    const own = updateSettings(fresh, { appearance: { density: 'compact', cellGap: 10 } });
    expect(ids(own)).toEqual(['cellGap']);
    expect(resetLeftovers(own, 'win32').settings.appearance).toEqual({ density: 'compact' });
    expect(restoreLeftovers(resetLeftovers(own, 'win32'), own, 'win32')).toEqual(own);
  });

  it('what has its switch where it works is none of them', () => {
    expect(ids(updateSettings(fresh, { stripScope: 'project', sshStatusBarItems: { cpu: false } }))).toEqual([]);
  });

  it('the tools of unimux are none of them, and the badge of the Dock only on a Mac', () => {
    expect(ids(updateSettings(fresh, { agentTools: false, agentToolsConfirm: false }))).toEqual([]);
    expect(agentToolsOf({ agentTools: false, agentToolsConfirm: false })).toEqual({ on: true, asks: true });
    expect(ids(updateSettings(fresh, CHANGES['taskbar-badge']))).toEqual([]);
  });
});

it('a change that was refused can be made once more: only a change of the settings, and only the fields it changed', () => {
  const next = updateSettings(fresh, { alerts: { ...alerts, volume: 0.2 }, agentMode: { ...AGENT_MODE_DEFAULTS, idleStopMinutes: 45 } });
  expect(changesOnlySettings({ base: fresh, next })).toBe(true);
  expect(changesOnlySettings({ base: fresh, next: fresh })).toBe(false);
  expect(changesOnlySettings({ base: fresh, next: { ...next, activeProjectId: 'x' } })).toBe(false);
  // Meanwhile other fields of the same groups were set.
  const now = updateSettings(fresh, { alerts: { ...alerts, enabled: !alerts.enabled }, agentMode: { ...AGENT_MODE_DEFAULTS, defaultPermission: 'auto' } });
  expect(repeatSettings(now, { base: fresh, next }).settings).toMatchObject({
    alerts: { volume: 0.2, enabled: !alerts.enabled }, agentMode: { idleStopMinutes: 45, defaultPermission: 'auto' },
  });
});
