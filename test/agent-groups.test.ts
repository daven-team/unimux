// The moves of the list of agents (shared/agentGroups.ts): one place for every agent, groups that come and go, and the order of the user.
import { describe, expect, it } from 'vitest';
import { endGroup, homeOf, isRefused, joinGroup, leaveGroup, makeGroup, moveRow, stepTarget, type GroupChange, type GroupInput, type GroupResult } from '../src/shared/agentGroups';
import type { ChatThread } from '../src/shared/chat';
import { listRows, projectForChat, type ListedAgent } from '../src/shared/chatList';
import type { ConductorChannel } from '../src/shared/conductor';

const NAMES = ['a', 'b', 'c', 'd'];
const agents: ListedAgent[] = NAMES.map((name) => ({ agentRef: `unimux:${name}`, name, builtin: false, ready: true, scope: 'unimux' }));
const ref = (name: string) => `unimux:${name}`;
const group = (id: string, ...names: string[]): ConductorChannel => {
  const [lead, ...members] = names.map((name) => (name.includes(':') ? name : ref(name)));
  return { id, name: id, projectId: 'p', leadAgentRef: lead!, memberAgentRefs: members, maxParallel: 2, maxAutoAssignmentsPerRequest: 8 };
};
const input = (channels: ConductorChannel[] = [], over: Partial<GroupInput> = {}, more: ListedAgent[] = []): GroupInput => ({
  rows: listRows({ agents: [...agents, ...more], threads: [], channels, needs: [], placed: over.placed }),
  channels, placed: [], canLead: () => true, hasChat: () => false, begin: () => ({ id: 'new', name: 'New', projectId: 'p' }), ...over,
});
/** A change in short: the groups as they are then, and the order. */
function short(before: GroupInput, result: GroupResult) {
  if (isRefused(result)) return result.refused;
  const { save, remove, order } = result;
  const after = new Map(before.channels.map((c) => [c.id, c]));
  for (const c of save) after.set(c.id, c);
  for (const c of remove) after.delete(c.id);
  const groups = Object.fromEntries([...after.values()].map((c) => [c.id, [c.leadAgentRef, ...c.memberAgentRefs].map((r) => r.replace('unimux:', '')).join('')]));
  return { groups, order: order?.map((id) => id.replace('unimux:', '')) ?? null };
}
const move = (before: GroupInput, id: string, kind: 'before' | 'after' | 'into', target: string) =>
  short(before, moveRow(before, id.includes(':') ? id : ref(id), { kind, id: target.includes(':') ? target : ref(target) }));

describe('the order of the user', () => {
  it('starts with the first move, from the rows as they stand', () => {
    expect(move(input(), 'c', 'before', 'a')).toEqual({ groups: {}, order: ['c', 'a', 'b', 'd'] });
    expect(short(input(), moveRow(input(), ref('a'), { kind: 'end' }))).toEqual({ groups: {}, order: ['b', 'c', 'd', 'a'] });
    const before = input([group('g', 'a', 'b')]);
    expect(move(before, 'channel:g', 'after', 'd')).toEqual({ groups: { g: 'ab' }, order: ['c', 'd', 'channel:g'] });
    expect(move(before, 'channel:g', 'into', 'd')).toEqual({ groups: { g: 'ab' }, order: null });
  });

  it('keeps the place of an agent that is not in the list now, and has a new one first', () => {
    const before = input([], { placed: [ref('b'), ref('hidden'), ref('a'), ref('c')] });
    expect(before.rows.map((row) => row.id)).toEqual(['d', 'b', 'a', 'c'].map(ref));
    expect(move(before, 'c', 'before', 'b')).toEqual({ groups: {}, order: ['d', 'c', 'b', 'hidden', 'a'] });
  });
});

describe('groups', () => {
  it('makes one of an agent dropped onto another, which leads it', () => {
    const before = input();
    expect(move(before, 'c', 'into', 'a')).toEqual({ groups: { new: 'ac' }, order: null });
    const placed = input([], { placed: NAMES.map(ref) });
    expect(move(placed, 'd', 'into', 'b')).toEqual({ groups: { new: 'bd' }, order: ['a', 'channel:new', 'c'] });
  });

  it('has the first that can lead it, and none when nobody can', () => {
    expect(move(input([], { canLead: (r) => r === ref('c') }), 'c', 'into', 'a')).toEqual({ groups: { new: 'ca' }, order: null });
    expect(move(input([], { canLead: () => false }), 'c', 'into', 'a')).toBe('Dodaj agenta, który może prowadzić grupę');
  });

  it('takes an agent in at its place, out of any other group', () => {
    const before = input([group('g', 'a', 'b'), group('h', 'c', 'd')], { hasChat: () => true });
    expect(move(before, 'd', 'into', 'channel:g')).toEqual({ groups: { g: 'abd', h: 'c' }, order: null });
    expect(move(before, 'd', 'before', 'b')).toEqual({ groups: { g: 'adb', h: 'c' }, order: null });
    // The one that leads stays the first.
    expect(move(before, 'd', 'before', 'a')).toEqual({ groups: { g: 'adb', h: 'c' }, order: null });
    expect(move(before, 'a', 'after', 'b')).toEqual({ groups: { g: 'ab', h: 'cd' }, order: null });
  });

  it('lets one out next to a row, the next one leads, and a group of one is over unless it has a chat', () => {
    const before = input([group('g', 'a', 'b', 'c')]);
    expect(move(before, 'a', 'after', 'd')).toEqual({ groups: { g: 'bc' }, order: ['d', 'a', 'channel:g'] });
    const two = input([group('g', 'a', 'b')], { placed: ['channel:g', ref('c'), ref('d')] });
    expect(move(two, 'b', 'after', 'd')).toEqual({ groups: {}, order: ['a', 'c', 'd', 'b'] });
    expect(move({ ...two, hasChat: () => true }, 'b', 'after', 'd')).toEqual({ groups: { g: 'a' }, order: ['channel:g', 'c', 'd', 'b'] });
    expect(short(two, leaveGroup(two, ref('a')))).toEqual({ groups: {}, order: ['b', 'a', 'c', 'd'] });
    // Nobody left could lead.
    expect(short(before, leaveGroup({ ...before, canLead: (r) => r === ref('a') }, ref('a')))).toBe('Dodaj agenta, który może prowadzić grupę');
  });

  it('is made of one agent too, with its others coming later, and gives them back when it ends', () => {
    const before = input([group('g', 'a', 'b')], { placed: [ref('c'), 'channel:g', ref('d')] });
    expect(short(before, makeGroup(before, [ref('d')]))).toEqual({ groups: { g: 'ab', new: 'd' }, order: ['c', 'channel:g', 'channel:new'] });
    expect(short(before, endGroup(before, before.channels[0]!))).toEqual({ groups: {}, order: ['c', 'a', 'b', 'd'] });
  });

  it('goes to the project of an agent that works nowhere else, and never holds those of two', () => {
    const more = ['project:p:x', 'project:q:y'].map((agentRef): ListedAgent => ({ agentRef, name: agentRef, builtin: false, ready: true, scope: 'project' }));
    const quiet = input([group('g', 'a', 'b')], {}, more);
    const joined = joinGroup(quiet, quiet.channels[0]!, 'project:q:y') as GroupChange;
    expect(joined.save).toMatchObject([{ id: 'g', projectId: 'q', memberAgentRefs: [ref('b'), 'project:q:y'] }]);
    const refused = 'Ten agent działa tylko w swoim projekcie, a ta grupa w innym';
    expect(short(quiet, joinGroup({ ...quiet, hasChat: () => true }, quiet.channels[0]!, 'project:q:y'))).toBe(refused);
    expect(short(quiet, joinGroup(quiet, group('g', 'a', 'project:p:x'), 'project:q:y'))).toBe(refused);
    expect(short(quiet, makeGroup(quiet, ['project:p:x', 'project:q:y']))).toBe(refused);
    expect(homeOf('unimux:a')).toBeUndefined();
  });

  it('is full at thirteen', () => {
    const full = group('g', 'a', ...Array.from({ length: 12 }, (_, i) => `user:m${i}`));
    expect(short(input([full]), joinGroup(input([full]), full, ref('b')))).toBe('W grupie może być najwyżej {count} agentów');
  });
});

describe('a step with the keys', () => {
  const before = input([group('g', 'a', 'b', 'c')], { placed: ['channel:g', ref('d')] });
  const step = (id: string, by: -1 | 1) => stepTarget(before.rows, id.includes(':') ? id : ref(id), by);

  it('goes past the next row, inside a group and out of it at its edge', () => {
    expect(step('d', -1)).toEqual({ kind: 'before', id: 'channel:g' });
    expect(step('d', 1)).toBeNull();
    expect(step('b', 1)).toEqual({ kind: 'after', id: ref('c') });
    expect(step('b', -1)).toEqual({ kind: 'before', id: 'channel:g' });
    expect(step('c', 1)).toEqual({ kind: 'after', id: 'channel:g' });
    expect(step('a', 1)).toBeNull();
  });
});

describe('where a new chat works', () => {
  const thread = (projectId: string, at: number, over: object = {}) => ({ id: `${projectId}${at}`, agentRef: ref('a'), projectId, updatedAt: at, ...over }) as ChatThread;
  const projects = [{ id: 'p' }, { id: 'q' }];

  it('is the project the agent worked in last, else the active one, and its own one for an agent of a project', () => {
    expect(projectForChat(ref('a'), [thread('p', 1), thread('q', 2), thread('gone', 3), thread('p', 9, { automation: { kind: 'routine' } })], projects, 'p')).toBe('q');
    // The chat that another agent began counts once the user writes there.
    const begun = thread('q', 9, { spawn: { byThreadId: 'x', depth: 1, at: 1 } });
    expect([begun, { ...begun, userWrote: true as const }].map((t) => projectForChat(ref('a'), [thread('p', 1), t], projects, 'p'))).toEqual(['p', 'q']);
    expect(projectForChat(ref('b'), [thread('q', 2)], projects, 'p')).toBe('p');
    expect(projectForChat('project:q:x', [], projects, 'p')).toBe('q');
    expect(projectForChat('project:gone:x', [], projects, 'p')).toBeNull();
    expect(projectForChat(ref('b'), [], [], null)).toBeNull();
  });
});
