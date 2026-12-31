import { describe, expect, it, vi } from 'vitest';
import { allCellIds, cellLabel, namesList, shouldConfirmClose, workingAgents } from '../src/shared/agentWork';
import { alertNotice, createAlertBurst, groupAlerts, type AlertItem } from '../src/shared/alertBurst';
import { translate } from '../src/shared/i18n';
import { defaultState, updateSettings } from '../src/shared/state';
import { createTurnRefresh, refreshTargetMatches } from '../src/shared/turnRefresh';
import type { AppState } from '../src/shared/types';

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('en', key, params);

/** A fake clock with timers for the debounce and burst logic. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id: unknown) => { timers.delete(id as number); },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    pending: () => timers.size,
  };
}

function stateWithCells(): AppState {
  const s = defaultState();
  s.profiles = [
    { id: 'claude', name: 'Claude Code', cli: 'claude', args: '', color: '#000' },
    { id: 'codex', name: 'Codex', cli: 'codex', args: '', color: '#000' },
    { id: 'shell', name: 'Shell', cli: 'shell', args: '', color: '#000' },
  ];
  s.projects = [{
    id: 'p1', name: 'Project X', path: 'C:/x', activeTabId: 't1', archive: [],
    tabs: [{
      id: 't1', name: 'Main', layout: { cols: 2, rows: 2 } as never,
      cells: [
        { id: 'a', profileId: 'claude', name: 'Reviewer' },
        { id: 'b', profileId: 'codex', session: { cli: 'codex', id: 's-b' } },
        { id: 'c', profileId: 'claude' },
        { id: 'd', profileId: 'shell', name: 'Build' },
      ],
    }],
  } as never];
  return s;
}

describe('cell labels', () => {
  it('uses the cell name, else the conversation title, else the profile name', () => {
    expect(cellLabel({ name: 'Reviewer', session: { cli: 'claude', id: 's1' } }, { s1: 'Fix login' }, 'Claude Code')).toBe('Reviewer');
    expect(cellLabel({ session: { cli: 'claude', id: 's1' } }, { s1: 'Fix login' }, 'Claude Code')).toBe('Fix login');
    expect(cellLabel({ session: { cli: 'claude', id: 's2' } }, { s1: 'Fix login' }, 'Claude Code')).toBe('Claude Code');
    expect(cellLabel({ name: '  ' }, {}, 'Codex')).toBe('Codex');
  });

  it('lists the first names and counts the rest', () => {
    expect(namesList(['a', 'b'])).toBe('a, b');
    expect(namesList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c +2');
  });
});

describe('working agents', () => {
  const nameOf = (agentRef: string) => `the agent ${agentRef}`;

  it('counts only Claude and Codex cells whose status is working', () => {
    const s = stateWithCells();
    const statuses = { a: 'working', b: 'working', c: 'waiting', d: 'working' } as const;
    expect(workingAgents(s, allCellIds(s), statuses, { 's-b': 'Refactor' }, nameOf)).toEqual([
      { cellId: 'a', label: 'Reviewer' }, { cellId: 'b', label: 'Refactor' },
    ]);
    // Only the cells asked about.
    expect(workingAgents(s, ['b', 'c'], statuses, {}, nameOf).map((w) => w.cellId)).toEqual(['b']);
    expect(workingAgents(s, allCellIds(s), { a: 'idle', c: 'exited' }, {}, nameOf)).toEqual([]);
  });

  it('calls an own agent by its name, not by the profile it runs on', () => {
    const s = stateWithCells();
    const cells = s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells));
    const cell = cells.find((c) => c.id === 'a')!;
    Object.assign(cell, { name: undefined, agentRef: 'unimux:reviewer' });
    expect(workingAgents(s, ['a'], { a: 'working' }, {}, nameOf)).toEqual([{ cellId: 'a', label: 'the agent unimux:reviewer' }]);
  });

  it('asks only while the setting is on and someone works', () => {
    const s = stateWithCells();
    const working = [{ cellId: 'a', label: 'Reviewer' }];
    expect(shouldConfirmClose(s, working)).toBe(true);
    expect(shouldConfirmClose(s, [])).toBe(false);
    expect(shouldConfirmClose(updateSettings(s, { confirmCloseWorking: false }), working)).toBe(false);
  });
});

describe('agent notifications', () => {
  const item = (cellId: string, label: string, extra: Partial<AlertItem> = {}): AlertItem => ({
    event: 'done', cellId, label, projectId: 'p1', projectName: 'Project X', tabId: 't1', tabName: 'Main', ...extra,
  });

  it('names the agent and the project and tab, not a slot number', () => {
    expect(alertNotice(en, [item('a', 'Reviewer')])).toEqual({ title: 'Project X · Main', body: 'Done: Reviewer', cellId: 'a', event: 'done', cells: ['a'], threads: [] });
    const body = (extra: Partial<AlertItem>) => alertNotice(en, [item('a', 'Reviewer', extra)]).body;
    expect(body({ took: 65_000 })).toBe('Done: Reviewer · Worked for 1 min');
    // The words the cell itself has for that moment.
    expect(body({ event: 'attention', asks: 'permission', tool: 'Bash' })).toBe('Reviewer: Needs approval: a command');
    expect(body({ event: 'attention', asks: 'permission' })).toBe('Reviewer: Needs approval');
    expect(body({ event: 'attention', asks: 'question' })).toBe('Reviewer: Has a question');
    expect(body({ event: 'attention' })).toBe('Reviewer is waiting for you');
    expect(body({ event: 'error', exitCode: 1, took: 240_000 })).toBe('Reviewer: exit code 1 · Worked for 4 min');
  });

  it('combines a burst into one notification that focuses the first cell', () => {
    const notice = alertNotice(en, [item('a', 'a'), item('b', 'b', { tabId: 't2', tabName: 'Other' }), item('c', 'c')]);
    expect(notice).toEqual({ title: 'Project X', body: 'Done (3): a, b, c', cellId: 'a', event: 'done', cells: ['a', 'b', 'c'], threads: [] });
    const across = alertNotice(en, [item('a', 'a'), item('z', 'z', { projectId: 'p2', projectName: 'Y' })]);
    expect(across).toMatchObject({ title: 'unimux', body: 'Done (2): a, z', cellId: 'a' });
  });

  it('groups by event and counts each cell once', () => {
    const groups = groupAlerts([item('a', 'a'), item('b', 'b', { event: 'attention' }), item('c', 'c'), item('a', 'a')]);
    expect(groups.map((g) => g.map((i) => `${i.event}:${i.cellId}`))).toEqual([['attention:b'], ['done:c', 'done:a']]);
  });

  it('collects the alerts of about a second into one burst', () => {
    const clock = fakeTimers();
    const emitted: string[][] = [];
    const burst = createAlertBurst<string>((items) => emitted.push(items), clock, 1000);
    burst.push('a');
    clock.advance(400);
    burst.push('b');
    clock.advance(500);
    burst.push('c');
    expect(emitted).toEqual([]);
    clock.advance(100);
    expect(emitted).toEqual([['a', 'b', 'c']]);
    burst.push('d');
    clock.advance(1000);
    expect(emitted).toEqual([['a', 'b', 'c'], ['d']]);
    expect(clock.pending()).toBe(0);
  });
});

describe('refresh after agent turns', () => {
  it('shows a turn almost at once and looks once more when it is over for good', () => {
    const clock = fakeTimers();
    const fire = vi.fn();
    const refresh = createTurnRefresh(fire, clock);
    refresh.note({ projectId: 'p1' });
    expect(fire).not.toHaveBeenCalled();
    clock.advance(200);
    expect(fire).toHaveBeenCalledTimes(1);
    clock.advance(1299);
    expect(fire).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(fire.mock.calls).toEqual([[{ projectId: 'p1' }], [{ projectId: 'p1' }]]);
    clock.advance(10000);
    expect([fire.mock.calls.length, clock.pending()]).toEqual([2, 0]);
    // The next turn does not wait for anything of the one before it.
    refresh.note({ projectId: 'p1' });
    clock.advance(200);
    expect(fire).toHaveBeenCalledTimes(3);
  });

  it('coalesces the turn ends after the first per project and worktree into one trailing refresh', () => {
    const clock = fakeTimers();
    const fire = vi.fn();
    const refresh = createTurnRefresh(fire, clock, 1500, 6000, 200);
    refresh.note({ projectId: 'p1' });
    clock.advance(100);
    refresh.note({ projectId: 'p1' });
    clock.advance(100);
    expect(fire.mock.calls).toEqual([[{ projectId: 'p1' }]]);
    clock.advance(300);
    refresh.note({ projectId: 'p1' });
    refresh.note({ projectId: 'p2' });
    refresh.note({ projectId: 'p1', worktree: 'C:/wt' });
    clock.advance(200);
    expect(fire.mock.calls.slice(1)).toEqual([[{ projectId: 'p2' }], [{ projectId: 'p1', worktree: 'C:/wt' }]]);
    fire.mockClear();
    clock.advance(1299);
    expect(fire).not.toHaveBeenCalled();
    clock.advance(1);
    expect(fire.mock.calls.map((c) => c[0])).toEqual([{ projectId: 'p1' }, { projectId: 'p2' }, { projectId: 'p1', worktree: 'C:/wt' }]);
    clock.advance(10000);
    expect(fire).toHaveBeenCalledTimes(3);
  });

  it('still refreshes within the longest wait while agents keep finishing', () => {
    const clock = fakeTimers();
    const fire = vi.fn();
    const refresh = createTurnRefresh(fire, clock, 1500, 6000);
    for (let i = 0; i < 10; i++) { refresh.note({ projectId: 'p1' }); clock.advance(1000); }
    // Turn ends every second: the first one shows at once, all of them at 6 s; the next one begins anew.
    expect(fire).toHaveBeenCalledTimes(3);
    clock.advance(1500);
    expect([fire.mock.calls.length, clock.pending()]).toEqual([4, 0]);
    refresh.note({ projectId: 'p1' });
    refresh.dispose();
    clock.advance(5000);
    expect([fire.mock.calls.length, clock.pending()]).toEqual([4, 0]);
  });
});

describe('which views a turn refreshes', () => {
  it('refreshes the project view for project turns and a worktree view only for its own worktree', () => {
    expect(refreshTargetMatches({ projectId: 'p1' }, 'p1', undefined, true)).toBe(true);
    expect(refreshTargetMatches({ projectId: 'p1' }, 'p2', undefined, true)).toBe(false);
    expect(refreshTargetMatches({ projectId: 'p1', worktree: 'C:\\x\\wt' }, 'p1', undefined, true)).toBe(false);
    expect(refreshTargetMatches({ projectId: 'p1' }, 'p1', 'C:/x/wt', true)).toBe(false);
    expect(refreshTargetMatches({ projectId: 'p1', worktree: 'C:\\X\\WT\\' }, 'p1', 'c:/x/wt', true)).toBe(true);
    expect(refreshTargetMatches({ projectId: 'p1', worktree: '/x/WT' }, 'p1', '/x/wt', false)).toBe(false);
    expect(refreshTargetMatches({ projectId: 'p1', worktree: '/x/wt-2' }, 'p1', '/x/wt', false)).toBe(false);
  });
});
