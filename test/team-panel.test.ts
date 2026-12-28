// The logic of the tab "Zadania": the order of the tasks, who leads, the messages per agent and the texts the actions copy.
import { describe, expect, it } from 'vitest';
import type { AgentMessage, AgentTask, AutomationEvent } from '../src/shared/automation';
import {
  activityDetail, activityOf, agentStuck, hasTeamWork, leadOf, messageThreads, NEVER_STARTED_MS, openPrerequisites, openTaskCount, polishPlural, reassignInput, resultText, stateSince, stuckAgents, taskLists, taskStuck,
  threadMessages, threadTaskStuck, type AgentHealth, type Stuck,
} from '../src/shared/teamPanel';

const task = (id: string, status: AgentTask['status'], at: number, extra: Partial<AgentTask> = {}): AgentTask => ({
  id, projectId: 'p', cellId: 'api', fromCellId: 'lead', title: id, prompt: `do ${id}`, status, delivery: 'native', createdAt: at, updatedAt: at, ...extra,
});
const message = (id: string, from: string | undefined, to: string, at: number, read = false): AgentMessage => ({
  id, projectId: 'p', fromCellId: from, toCellId: to, text: id, delivery: 'native', createdAt: at, ...(read ? { readAt: at + 1 } : {}),
});

describe('the lists of tasks', () => {
  const tasks = [
    task('q-old', 'queued', 1), task('q-new', 'queued', 5), task('b', 'blocked', 3), task('p1', 'in_progress', 2), task('p2', 'in_progress', 4),
    task('done', 'completed', 6), task('gone', 'cancelled', 7), task('web', 'queued', 8, { cellId: 'web', fromCellId: 'api' }),
  ];
  it('open ones as one list: blocked, in work (newest first), queued (oldest first); the closed ones newest first', () => {
    const { open, done } = taskLists(tasks);
    expect(open.map((t) => t.id)).toEqual(['b', 'p2', 'p1', 'q-old', 'q-new', 'web']);
    expect(done.map((t) => t.id)).toEqual(['gone', 'done']);
    expect(taskLists([])).toEqual({ open: [], done: [] });
  });
  it('keeps for an agent what it works on or gave out', () => {
    expect(taskLists(tasks, 'web').open.map((t) => t.id)).toEqual(['web']);
    expect(taskLists(tasks, 'lead').open).toHaveLength(5);
  });
  it('names who leads: who gave the newest open task, then the newest one, then the one that was meant to', () => {
    expect(leadOf(tasks)).toBe('api');
    expect(leadOf([task('a', 'queued', 1, { fromCellId: 'x' }), task('b', 'completed', 9, { fromCellId: 'y' })])).toBe('x');
    expect(leadOf([task('b', 'completed', 9, { fromCellId: 'y' })], ['z'])).toBe('y');
    expect(leadOf([task('u', 'queued', 9, { fromCellId: undefined })], ['z'])).toBe('z');
    expect(leadOf([])).toBeUndefined();
  });
  it('one that is gone leads nobody: the next one that gave a task does, then the one that is there', () => {
    const given = [task('new', 'completed', 9, { fromCellId: 'gone' }), task('old', 'completed', 2, { fromCellId: 'here' })];
    const isHere = (id: string) => id !== 'gone';
    expect([leadOf(given, ['z'], isHere), leadOf(given.slice(0, 1), ['z'], isHere)]).toEqual(['here', 'z']);
  });
  it('names the prerequisites that have not completed', () => {
    const all = [task('a', 'completed', 1), task('b', 'in_progress', 1), task('c', 'queued', 1, { dependsOn: ['a', 'b', 'missing'] })];
    expect(openPrerequisites(all[2], all)).toEqual([{ id: 'b', task: all[1] }, { id: 'missing', task: undefined }]);
    expect(openPrerequisites(all[0], all)).toEqual([]);
  });
  it('counts the open tasks of one project, and knows whether it has anything to show', () => {
    expect([openTaskCount(tasks, 'p'), openTaskCount(tasks, 'other'), openTaskCount(tasks, null)]).toEqual([6, 0, 0]);
    expect(hasTeamWork({ tasks: [task('d', 'completed', 1)], messages: [] }, 'p')).toBe(true);
    expect(hasTeamWork({ tasks: [], messages: [message('m', undefined, 'api', 1)] }, 'p')).toBe(true);
    expect(hasTeamWork({ tasks, messages: [] }, 'other')).toBe(false);
  });
});

describe('message threads', () => {
  const messages = [
    message('m1', 'lead', 'api', 10, true), message('m2', 'api', 'lead', 20, true), message('m3', 'qa', 'lead', 30),
    message('m4', undefined, 'web', 40), message('m5', 'lead', 'api', 50),
  ];
  it('every message in one thread: with the worker and not with its lead, one of the user with who gets it, recent first', () => {
    expect(messageThreads(messages).map((t) => [t.cellId, t.last.id])).toEqual([['api', 'm5'], ['web', 'm4'], ['qa', 'm3']]);
    // Two that write only to each other: whoever wrote last, the thread stays with the one that was written to first.
    expect(messageThreads([message('a', 'lead', 'api', 1), message('b', 'api', 'lead', 2)]).map((t) => [t.cellId, t.last.id])).toEqual([['api', 'b']]);
    expect(messageThreads([message('a', 'lead', 'api', 1), message('u', undefined, 'api', 2)]), 'the user and the lead write to the same one').toHaveLength(1);
  });
  it('a thread reads oldest first; null is every message', () => {
    expect(threadMessages([...messages].reverse(), 'api').map((m) => m.id)).toEqual(['m1', 'm2', 'm5']);
    expect(threadMessages(messages, null)).toHaveLength(5);
  });
});

describe('activity and quick actions', () => {
  it('lists the newest activity of the project, up to the limit', () => {
    const events: AutomationEvent[] = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, projectId: i === 9 ? 'other' : 'p', action: 'message', detail: `d${i}`, cellId: i % 2 ? 'a' : 'b', createdAt: i }));
    expect(activityOf(events, 'p').map((e) => e.id)).toEqual(['e8', 'e7', 'e6', 'e5', 'e4', 'e3', 'e2', 'e1', 'e0']);
    expect(activityOf(events, 'p', 2).map((e) => e.id)).toEqual(['e8', 'e7']);
  });
  it('keeps every use of a program, which is the only way to its steps, behind a hundred newer entries', () => {
    const event = (id: string, action: string, projectId = 'p'): AutomationEvent => ({ id, projectId, action, detail: '', createdAt: 0 });
    const newer = Array.from({ length: 150 }, (_, i) => event(`m${i}`, 'message'));
    const ids = activityOf([event('first', 'control'), event('theirs', 'control', 'other'), event('second', 'control'), ...newer], 'p').map((e) => e.id);
    expect(ids.length).toBe(102);
    expect(ids.slice(99)).toEqual(['m50', 'second', 'first']);
  });
  it('leaves out what has no word before it counts, and says no names of our tools and no ids', () => {
    const events: AutomationEvent[] = ['role', 'message', 'role'].map((action, i) => ({ id: `e${i}`, projectId: 'p', action, detail: '', createdAt: i }));
    expect(activityOf(events, 'p', 1, (action) => action !== 'role').map((e) => e.id)).toEqual(['e1']);
    const cell = '11111111-2222-4333-8444-555555555555';
    const said = (action: string, detail: string) => activityDetail({ action, detail }, (id) => (id === 'c1' ? 'API' : undefined));
    expect(said('app_ok', 'grids close_grid')).toBe('');
    expect(said('app_ok', 'ssh addHost: web: 22')).toBe('web: 22');
    expect(said('app_failed', 'ssh connect (Failed: no route)')).toBe('');
    expect(said('agent_spawn', 'Lead -> Reviewer, Tester (depth 1, claude)')).toBe('Reviewer, Tester');
    expect(said('agent_spawn_refused', 'Lead -> Reviewer (depth 2): projectCap')).toBe('Reviewer');
    expect([said('agent_updated', 'c1'), said('agent_updated', cell), said('agent_updated', 'QA')]).toEqual(['API', '', 'QA']);
    expect(said('message', 'Look at ssh: it hangs')).toBe('Look at ssh: it hangs');
  });
  it('copies a result as plain lines and reassigns a closed task as a new one', () => {
    expect(resultText({ summary: ' Added the endpoint. ', files: ['a.ts'], tests: ['npm test: ok'], branch: 'feat/x', commit: 'abc' }))
      .toBe('Added the endpoint.\n\nfeat/x @ abc\n\n- a.ts\n\n- npm test: ok');
    expect(resultText({ summary: 'Done', files: [], tests: [] })).toBe('Done');
    expect(reassignInput(task('t', 'cancelled', 1, { dependsOn: ['x'] }))).toEqual({ cellId: 'api', title: 't', prompt: 'do t' });
  });
});

describe('stuck tasks (1.1.4)', () => {
  const T0 = 1_000_000;
  const running: AgentHealth = { open: true, connected: true, runtime: 'working' };
  it('a queued task whose agent never connected is stuck only after 90 s since the task, the agent start and the baseline', () => {
    const q = task('q', 'queued', T0);
    const off: AgentHealth = { open: true, connected: false, runtime: 'starting' };
    expect(taskStuck(q, off, T0 + NEVER_STARTED_MS)).toBeNull();
    expect(taskStuck(q, off, T0 + NEVER_STARTED_MS + 1)).toEqual({ kind: 'never-started' });
    expect(taskStuck(q, { ...off, startedAt: T0 + 60_000 }, T0 + NEVER_STARTED_MS + 1)).toBeNull();
    expect(taskStuck(q, off, T0 + NEVER_STARTED_MS + 1, T0 + 30_000)).toBeNull();
    expect(taskStuck(q, { ...off, connected: true }, T0 + 10 * NEVER_STARTED_MS)).toBeNull();
    // In progress: the agent connected once; a dropped connection alone is no reason.
    expect(taskStuck(task('p', 'in_progress', T0), off, T0 + 10 * NEVER_STARTED_MS)).toBeNull();
  });
  it('an ended CLI (with its exit code), a closed or archived cell, and an agent waiting for the user', () => {
    const p = task('p', 'in_progress', T0);
    expect(taskStuck(p, { ...running, cliExited: true, exitCode: 1 }, T0)).toEqual({ kind: 'ended', code: 1 });
    expect(taskStuck(p, { ...running, runtime: 'exited' }, T0)).toEqual({ kind: 'ended' });
    expect(taskStuck(p, { ...running, cliExited: true, exitCode: 0 }, T0)).toEqual({ kind: 'ended' });
    expect(taskStuck(p, undefined, T0)).toEqual({ kind: 'closed' });
    expect(taskStuck(p, { open: false, archived: true, connected: false }, T0)).toEqual({ kind: 'closed', archived: true });
    expect(taskStuck(p, { ...running, runtime: 'needs_attention' }, T0), 'the status alone tells of no question').toBeNull();
    expect(taskStuck(p, { ...running, runtime: 'needs_attention', wait: { kind: 'question', since: 1 } }, T0)).toEqual({ kind: 'waiting', state: 'question' });
    expect(taskStuck(p, { ...running, runtime: 'needs_attention', wait: { kind: 'permission', tool: 'Bash', since: 1 } }, T0)).toEqual({ kind: 'waiting', state: 'permission', tool: 'Bash' });
    expect(taskStuck(p, running, T0 + 3_600_000)).toBeNull();
  });
  it('a chat that asks says for what, as in the list of chats', () => {
    const p = task('p', 'in_progress', T0);
    const chat = { archived: false, needsYou: true, status: 'needsYou' as const };
    expect(threadTaskStuck(p, chat)).toEqual({ kind: 'waiting', state: 'question' });
    expect(threadTaskStuck(p, { ...chat, asks: { kind: 'permission', text: 'npm test' } })).toEqual({ kind: 'waiting', state: 'permission', what: 'npm test' });
    expect(threadTaskStuck(p, { ...chat, needsYou: false, status: 'idle' })).toBeNull();
  });
  it('closed tasks are never stuck', () => {
    expect(taskStuck(task('d', 'completed', T0), undefined, T0)).toBeNull();
    expect(taskStuck(task('c', 'cancelled', T0), { open: true, connected: false, cliExited: true }, T0)).toBeNull();
  });
  it('the banner groups the stuck tasks per agent (oldest first) and leaves out tasks waiting for the user', () => {
    const tasks = [task('b2', 'queued', 5), task('a1', 'in_progress', 3, { cellId: 'web' }), task('b1', 'queued', 1), task('w', 'in_progress', 2, { cellId: 'qa' }), task('ok', 'queued', 4, { cellId: 'lead' })];
    const stuck = new Map<string, Stuck>([['b2', { kind: 'never-started' }], ['b1', { kind: 'never-started' }], ['a1', { kind: 'ended', code: 1 }], ['w', { kind: 'waiting' }]]);
    expect(stuckAgents(tasks, stuck)).toEqual([
      { cellId: 'api', kind: 'never-started', taskIds: ['b1', 'b2'] },
      { cellId: 'web', kind: 'ended', code: 1, taskIds: ['a1'] },
    ]);
    expect(stuckAgents(tasks, new Map([['a1', { kind: 'closed', archived: true }]]))).toEqual([{ cellId: 'web', kind: 'closed', archived: true, taskIds: ['a1'] }]);
  });
  it('an agent row shows its most serious reason', () => {
    const tasks = [task('a', 'queued', 1), task('b', 'in_progress', 2), task('c', 'queued', 3, { cellId: 'web' })];
    expect(agentStuck('api', tasks, new Map<string, Stuck>([['a', { kind: 'never-started' }], ['b', { kind: 'ended', code: 2 }], ['c', { kind: 'closed' }]]))).toEqual({ kind: 'ended', code: 2 });
    expect(agentStuck('api', tasks, new Map<string, Stuck>([['a', { kind: 'never-started' }]]))).toEqual({ kind: 'never-started' });
    expect(agentStuck('lead', tasks, new Map<string, Stuck>([['a', { kind: 'never-started' }]]))).toBeNull();
  });
  it('time in the state, a reassignment to another agent and the Polish plural', () => {
    expect(stateSince(task('q', 'queued', 10, { updatedAt: 50 }))).toBe(10);
    expect(stateSince(task('p', 'in_progress', 10, { updatedAt: 50 }))).toBe(50);
    expect(reassignInput(task('t', 'queued', 1), 'web')).toEqual({ cellId: 'web', title: 't', prompt: 'do t' });
    expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 102, 112].map(polishPlural)).toEqual(['one', 'few', 'few', 'many', 'many', 'many', 'many', 'many', 'few', 'many', 'few', 'many']);
  });
});
