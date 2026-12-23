// The test build the user clicks through on a copy of the saved state (scripts/test-build.mjs): what is copied, where it may
// go, and that nothing of the copy starts, connects or runs before the user says so.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { RULES } from '../scripts/state-rewrite.mjs';
// @ts-expect-error plain ESM script without types
import { worstCaseState } from '../scripts/state-worst-case.mjs';
// @ts-expect-error plain ESM script without types
import { ALLOWED_COPY, HELD_PLACES, assertSafeTestRoot, copyPlan, holdBack, offLines, startScript } from '../scripts/test-build.mjs';
import { messages } from '../src/shared/messages';
import { normalizeState } from '../src/shared/state';
import type { AppState, Cell } from '../src/shared/types';

const real = 'C:\\Users\\u\\AppData\\Roaming\\unimux';
const repo = 'D:\\Projekty\\ajzakomator';
const NOW = 1_800_000_000_000;

describe('test build for the user', () => {
  it('copies only the saved state, never accounts, vaults, tokens or MCP files', () => {
    expect(ALLOWED_COPY).toEqual(['state.json']);
    const plan = copyPlan(real, 'D:\\Projekty\\_unimux-test-130', ['state.json', 'accounts', 'usage-cache.json', 'providers', 'mcp', 'hooks', 'auto-switch.json']);
    expect(plan.map((p: { from: string }) => p.from)).toEqual([`${real}\\state.json`]);
    expect(plan[0].to).toBe('D:\\Projekty\\_unimux-test-130\\data\\state.json');
    expect(copyPlan(real, 'D:\\x', ['accounts'])).toEqual([]);
  });
  it('refuses a test folder inside the real data dir or the repository', () => {
    expect(() => assertSafeTestRoot(real, `${real}\\test`, repo)).toThrow();
    expect(() => assertSafeTestRoot(real, real, repo)).toThrow();
    expect(() => assertSafeTestRoot(real, `${repo}\\tmp`, repo)).toThrow();
    expect(() => assertSafeTestRoot(real, 'c:/users/U/appdata/roaming/UNIMUX/x/', repo)).toThrow();
    expect(() => assertSafeTestRoot(real, 'D:\\Projekty\\_unimux-test-130', repo)).not.toThrow();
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
    expect(state.automation.paused).toBe(true);
    expect(state.settings).toMatchObject({
      accountSwitch: { enabled: false, codex: false }, resumeAfterLoginChange: false, sshRestoreSessions: false, updateMode: 'manual', backgroundLoad: 'visible', dashboardScriptsPaused: true,
    });
    expect(state.settings.routinesEnabled).toBeUndefined();
  });

  it('keeps every name, path, host, command and text as it is', () => {
    const before = worstCaseState(NOW);
    const { state } = held();
    for (const key of ['profiles', 'presets', 'snippets', 'notes', 'sshIdentities', 'dbConnections', 'sftp', 'projectFolders', 'sidebarOrder', 'workspaceOrder', 'activeProjectId']) {
      expect(state[key as keyof AppState], key).toEqual(before[key]);
    }
    expect(state.sshHosts).toEqual(before.sshHosts.map(({ reconnectOnStart: _gone, ...h }: AppState['sshHosts'][number]) => h));
    expect(state.automation).toEqual({ ...before.automation, paused: true });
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
    expect([...HELD_PLACES].sort()).toEqual([...switches, 'detachedWindows[]'].sort());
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
