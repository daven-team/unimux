// The test build the user clicks through on a copy of the saved state (scripts/test-build.mjs): what is copied, where it may
// go, and that nothing of the copy starts, connects or runs before the user says so.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { RULES } from '../scripts/state-rewrite.mjs';
// @ts-expect-error plain ESM script without types
import { worstCaseState } from '../scripts/state-worst-case.mjs';
// @ts-expect-error plain ESM script without types
import { ALLOWED_COPY, HELD_PLACES, NOT_PAUSED, assertSafeTestRoot, copyPlan, holdBack, keptLines, offLines, startScript } from '../scripts/test-build.mjs';
import { messages } from '../src/shared/messages';
import { normalizeState } from '../src/shared/state';
import type { AppState, Cell } from '../src/shared/types';

const real = 'C:\\Users\\u\\AppData\\Roaming\\unimux';
const repo = 'D:\\Projekty\\ajzakomator';
const NOW = 1_800_000_000_000;

describe('test build for the user', () => {
  it('copies only the saved state, never accounts, vaults, tokens or MCP files', () => {
    expect(ALLOWED_COPY).toEqual(['state.json']);
    // `automation` has the tokens of the webhooks, `hooks` those of the commands.
    const plan = copyPlan(real, 'D:\\Projekty\\_unimux-test-131', ['state.json', 'accounts', 'usage-cache.json', 'providers', 'mcp', 'hooks', 'automation', 'auto-switch.json']);
    expect(plan.map((p: { from: string }) => p.from)).toEqual([`${real}\\state.json`]);
    expect(plan[0].to).toBe('D:\\Projekty\\_unimux-test-131\\data\\state.json');
    expect(copyPlan(real, 'D:\\x', ['accounts'])).toEqual([]);
  });
  it('refuses a test folder inside the real data dir or the repository', () => {
    expect(() => assertSafeTestRoot(real, `${real}\\test`, repo)).toThrow();
    expect(() => assertSafeTestRoot(real, real, repo)).toThrow();
    expect(() => assertSafeTestRoot(real, `${repo}\\tmp`, repo)).toThrow();
    expect(() => assertSafeTestRoot(real, 'c:/users/U/appdata/roaming/UNIMUX/x/', repo)).toThrow();
    expect(() => assertSafeTestRoot(real, 'D:\\Projekty\\_unimux-test-131', repo)).not.toThrow();
    expect(() => assertSafeTestRoot(real, `${repo}-test`, repo)).not.toThrow();
  });
  it('starts the check build on the copy only, without the MC_ switches of whoever opens it', () => {
    const lines = startScript('D:\\100%\\test', `${repo}\\src-tauri\\target\\check\\release\\unimux.exe`).split('\r\n');
    const clear = lines.findIndex((l: string) => l.includes('set MC_ '));
    expect(clear).toBeGreaterThan(0);
    expect(lines.slice(clear + 1)).toEqual(['set "MC_DATA_DIR=D:\\100%%\\test\\data"', 'if not defined MC_DATA_DIR exit /b 1', `start "" "${repo}\\src-tauri\\target\\check\\release\\unimux.exe"`, '']);
  });
});

describe('the copy of the saved state', () => {
  const held = () => holdBack(worstCaseState(NOW)) as { state: AppState; off: Map<string, number> };
  const cellsOf = (s: AppState): Cell[] => s.projects.flatMap((p) => [...p.tabs, ...p.archive].flatMap((t) => t.cells));

  it.each([['as written', (s: AppState) => s], ['as this version loads it', (s: AppState) => normalizeState(structuredClone(s), 'win32')]])('starts, resumes, connects and runs nothing by itself, %s', (_name, load) => {
    const state = load(held().state)!;
    expect(state.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells)).every((c) => c.heldBack === true)).toBe(true);
    expect(cellsOf(state).every((c) => !c.ssh?.resume && (!c.promptQueue || c.promptQueue.paused === 'user'))).toBe(true);
    expect(state.sshHosts.some((h) => h.reconnectOnStart)).toBe(false);
    expect((state.settings.mcpServers ?? []).some((m) => m.enabled)).toBe(false);
    expect((state.detachedWindows ?? []).map((w) => (w.target.kind === 'file' ? w.target.reopen.kind : w.target.kind))).toEqual(['grid', 'project', 'local', 'diff']);
    expect([...state.automation.tasks, ...state.automation.messages].filter((item) => item.delivery === 'pending')).toEqual([]);
    expect(state.settings).toMatchObject({
      accountSwitch: { enabled: false, codex: false }, resumeAfterLoginChange: false, sshRestoreSessions: false, updateMode: 'manual', backgroundLoad: 'visible',
    });
    expect(state.settings.routinesEnabled).toBeUndefined();
  });

  it('pauses nothing, so what the user makes in it works at once', () => {
    const paused = worstCaseState(NOW);
    paused.automation.paused = true;
    paused.settings.dashboardScriptsPaused = true;
    for (const state of [paused, worstCaseState(NOW)].map((s) => holdBack(s).state as AppState)) {
      expect(state.automation.paused).toBe(false);
      expect(state.settings).not.toHaveProperty('dashboardScriptsPaused');
      expect(normalizeState(structuredClone(state), 'win32')!.automation.paused).toBe(false);
    }
  });

  it('counts what waited for an agent as delivered, and says how much', () => {
    const task = { id: 'a', projectId: 'p', cellId: 'c', title: 'T', prompt: 'P', status: 'queued', delivery: 'pending', deliveryError: 'gone', createdAt: 1, updatedAt: 1 };
    const message = { id: 'm', projectId: 'p', toCellId: 'c', text: 'x', delivery: 'pending', createdAt: 1 };
    const done = { ...task, id: 'b', delivery: 'startup' };
    const { state, off } = holdBack({ projects: [], settings: {}, automation: { paused: true, tasks: [task, done], messages: [message], events: [] } });
    const { deliveryError: _gone, ...rest } = task;
    expect(state.automation).toEqual({ paused: false, tasks: [{ ...rest, delivery: 'native' }, done], messages: [{ ...message, delivery: 'native' }], events: [] });
    expect(offLines(off).find((line: string) => line.startsWith('Stare zadania'))).toContain('(2)');
  });

  it('says of the data of the last time that it stays as it is, and whether it is paused', () => {
    const said = (state: object): number => keptLines(JSON.stringify(state)).length;
    expect([said({ automation: { paused: false } }), said({ automation: { paused: true } }), said({ settings: { dashboardScriptsPaused: true } })]).toEqual([1, 2, 2]);
    expect(keptLines('{')).toHaveLength(1);
    expect(keptLines('{}')[0]).toContain('nic w nich nie zmieniono');
  });

  it('keeps every name, path, host, command and text as it is', () => {
    const before = worstCaseState(NOW);
    const { state } = held();
    for (const key of ['profiles', 'presets', 'snippets', 'notes', 'sshIdentities', 'dbConnections', 'sftp', 'projectFolders', 'sidebarOrder', 'workspaceOrder', 'activeProjectId']) {
      expect(state[key as keyof AppState], key).toEqual(before[key]);
    }
    expect(state.sshHosts).toEqual(before.sshHosts.map(({ reconnectOnStart: _gone, ...h }: AppState['sshHosts'][number]) => h));
    const words = (s: AppState) => ({ ...s.automation, paused: false, ...Object.fromEntries((['tasks', 'messages'] as const).map((list) => [list, s.automation[list].map(({ delivery: _d, deliveryError: _e, ...item }) => item)])) });
    expect(words(state)).toEqual(words(before));
    const plain = (s: AppState) => s.projects.map((p) => ({ ...p, ...Object.fromEntries((['tabs', 'archive'] as const).map((list) => [list, p[list].map((t) => ({ ...t, cells: t.cells.map(({ heldBack: _h, promptQueue, ssh, ...c }) => ({ ...c, items: promptQueue?.items, host: ssh?.hostId, cwd: ssh?.cwd })) }))])) }));
    expect(plain(state)).toEqual(plain(before));
    expect(before).toEqual(worstCaseState(NOW));
  });

  it('keeps a field that the types do not know', () => {
    const { state } = holdBack({ projects: [{ id: 'p', later: { a: [1] } }], settings: {}, other: 'x' });
    expect(state).toMatchObject({ projects: [{ id: 'p', later: { a: [1] } }], other: 'x', settings: { resumeAfterLoginChange: false } });
  });

  it('has a line for every switch the rewrite of the state turns off', () => {
    const switches = RULES.filter((r: { rule: unknown }) => r.rule === 'unset' || typeof r.rule === 'object').map((r: { place: string }) => r.place);
    // The two exceptions, by name.
    expect(NOT_PAUSED).toEqual(['automation.paused', 'settings.dashboardScriptsPaused']);
    const instead = ['automation.tasks[].delivery', 'automation.messages[].delivery'];
    expect([...HELD_PLACES].sort()).toEqual([...switches.filter((place: string) => !NOT_PAUSED.includes(place)), ...instead, 'detachedWindows[]'].sort());
  });

  it('says in Polish what is off and names the controls as the app does', () => {
    const { off } = held();
    const lines: string[] = offLines(off);
    expect(lines.length).toBeGreaterThan(8);
    expect(lines.some((l) => l.startsWith('Hosty SSH (9)'))).toBe(true);
    const everything: string[] = offLines(new Map([...HELD_PLACES].map((place) => [place, 1])));
    const names = everything.flatMap((l) => [...l.matchAll(/„([^”]+)”/g)].map((m) => m[1]));
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => !Object.hasOwn(messages, name))).toEqual([]);
    expect(everything.join('')).not.toMatch(/[\u2013\u2014]/);
  });

  it('has no line for what was off already', () => {
    const once = held().state;
    expect(offLines(holdBack(once).off)).toEqual([]);
  });
});
