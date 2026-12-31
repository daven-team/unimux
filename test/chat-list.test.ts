// What the lists of agents and chats show (shared/chatList.ts): one rule with the backend, each chat once, order and texts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import {
  answersOf, archivedChats, cellKey, factsOfCell, factsOfRun, factsOfThread, isListed, isListEmpty, isUnseen, letters, lineOf, listRows, mainChatOf, makerOf, needsGroup, NEWS_THREADS, newChatRows, placed, searchRows, STAYS_MS, threadKey, threadsUnder, spokenFor, timeLabel, timeWords,
  unreadChats, workingHelpers, type Facts, type ListedAgent, type ListedCell, type ListRow, type NeedsGroup, type NeedsInput,
} from '../src/shared/chatList';
import { chatListMessages } from '../src/shared/chatListMessages';
import type { ConductorChannel } from '../src/shared/conductor';
import { translate } from '../src/shared/i18n';

const NOW = new Date(2026, 5, 10, 12, 0).getTime();
const MIN = 60_000;
const thread = (id: string, over: Partial<ChatThread> = {}): ChatThread => ({
  id, title: id, projectId: 'p', provider: 'claude', agentRef: 'builtin:claude', status: 'idle', unread: 0, needsYou: false, archived: false, createdAt: 1, updatedAt: 1, ...over,
} as ChatThread);
const asking = { status: 'needsYou', needsYou: true } as const;
const said = (at: number, text = 'x') => ({ lastMessage: { from: 'agent' as const, text, at } });
const agent = (agentRef: string, over: Partial<ListedAgent> = {}): ListedAgent => ({ agentRef, name: agentRef.split(':').at(-1)!, builtin: agentRef.startsWith('builtin'), ready: true, ...over });
const claude = agent('builtin:claude', { name: 'Claude Code' });
const own = (name: string) => agent(`unimux:${name}`, { scope: 'unimux' });
const channel: ConductorChannel = { id: 'g', name: 'Sklep 2.4', projectId: 'p', leadAgentRef: 'builtin:claude', memberAgentRefs: ['unimux:tester'], maxParallel: 2, maxAutoAssignmentsPerRequest: 8 };
const cell = (cellId: string, facts: Partial<ListedCell['facts']> = {}, at = 5): ListedCell => ({ cellId, projectId: 'q', tabId: 't', at, facts: { agent: true, status: 'waiting', wait: 'permission', ...facts } });
const group = (over: Partial<NeedsInput>): NeedsGroup => needsGroup({ threads: [], cells: [], runs: [], channels: [], isShown: () => false, places: new Map(), now: NOW, ...over });
const rows = (threads: ChatThread[], agents: ListedAgent[] = [claude], over: object = {}) => listRows({ agents, threads, channels: [], needs: [], ...over });

describe('who needs the user', () => {
  it.each(readFileSync('test/golden/attention.jsonl', 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))('$case', ({ thread: t, cell: c, run, seen, section, counts }) => {
    const facts: Facts = t ? factsOfThread(t) : c ? factsOfCell(c) : factsOfRun(run);
    expect(placed(facts, seen)).toEqual({ section, counts });
  });
});

describe('the group on top', () => {
  it('has chats, cells and runs of every project, the longest wait first, and counts them', () => {
    const run = { runId: 'r', workflowId: 'w', projectId: 'p', title: 'Release', question: 'Publish?', at: 3 };
    const { rows: found, count } = group({ threads: [thread('late', { ...asking, updatedAt: 9 }), thread('early', { ...asking, updatedAt: 1, projectId: 'q' }), thread('idle')], cells: [cell('c'), cell('works', { status: 'working', wait: undefined })], runs: [run] });
    expect(found.map((row) => row.id)).toEqual(['thread:early', 'run:r', 'cell:c', 'thread:late']);
    expect(count).toBe(4);
  });

  it('does not count what the user looks at, and it stays in its own place', () => {
    const threads = [thread('a', asking)];
    const open = group({ threads, isShown: (key) => key === threadKey('a') });
    expect([open.rows, open.count]).toEqual([[], 0]);
    expect(rows(threads, [claude], { needs: open.rows }).map((row) => row.id)).toEqual(['builtin:claude']);
    // The window lost the focus.
    const away = group({ threads, places: open.places });
    expect([away.rows.length, away.count]).toEqual([1, 1]);
    expect(rows(threads, [claude], { needs: away.rows })).toEqual([]);
    // Opened from the group it stands there until the answer.
    const back = group({ threads, places: away.places, isShown: () => true });
    expect([back.rows.length, back.count]).toEqual([1, 0]);
  });

  it('lets an answered row go after a moment', () => {
    const before = group({ threads: [thread('a', asking)] });
    const answered = [thread('a', { status: 'working' })];
    const just = group({ threads: answered, places: before.places });
    expect([just.rows.length, just.count, just.nextAt]).toEqual([1, 0, NOW + STAYS_MS]);
    const later = group({ threads: answered, places: just.places, now: NOW + STAYS_MS });
    expect([later.rows, later.nextAt]).toEqual([[], null]);
  });

  it('does not change while the pointer is in the list, but it counts', () => {
    const before = group({ threads: [thread('a', asking), thread('b')], isStill: true });
    expect([before.rows, before.count]).toEqual([[], 1]);
    const { places } = group({ threads: [thread('a', asking)] });
    const still = group({ threads: [thread('a'), thread('b', asking)], places, now: NOW + 60_000, isStill: true });
    expect(still.rows.map((row) => row.id)).toEqual(['thread:a']);
    // One that was put away leaves at once.
    expect(group({ threads: [thread('a', { archived: true })], places, isStill: true }).rows).toEqual([]);
  });

  it('has a chat that another agent started as itself, a copy of an agent with the chat that started it, and a member with its group', () => {
    const parent = thread('parent');
    const other = thread('other', { ...asking, agentRef: 'unimux:tester', spawn: { byThreadId: 'parent', depth: 1, at: 1 } });
    const back = thread('back', { ...asking, updatedAt: 4, spawn: { byThreadId: 'other', depth: 2, at: 1 } });
    const own = group({ threads: [parent, other, back] });
    expect(own.rows).toMatchObject([{ id: 'thread:other', host: { id: 'other' }, opens: { id: 'other' } }, { id: 'thread:back', host: { id: 'back' } }]);
    expect(own.count).toBe(2);
    const copy = thread('copy', { ...asking, spawn: { byThreadId: 'parent', depth: 1, at: 1 } });
    const deeper = thread('deeper', { ...asking, updatedAt: 4, spawn: { byThreadId: 'copy', depth: 2, at: 1 } });
    const lifted = group({ threads: [parent, copy, deeper] });
    expect(lifted.rows).toMatchObject([{ kind: 'chat', id: 'thread:parent', host: { id: 'parent' }, opens: { id: 'copy' } }]);
    expect(lifted.count).toBe(2);
    const lead = thread('lead', { channelId: 'g', userWrote: true });
    const member = thread('member', { ...asking, channelId: 'g', agentRef: 'unimux:tester', automation: { kind: 'conductor', channelId: 'g' } as ChatThread['automation'] });
    expect(group({ threads: [lead, member], channels: [channel] }).rows).toMatchObject([{ id: 'channel:g', channel: { id: 'g' }, host: { id: 'lead' }, opens: { id: 'member' } }]);
    // The chat that started it is put away: nobody else would tell.
    expect(group({ threads: [{ ...parent, archived: true }, copy] }).rows).toMatchObject([{ id: 'thread:copy' }]);
    // The user talks to it: it is a chat of its own.
    expect(group({ threads: [parent, { ...copy, userWrote: true }] }).rows).toMatchObject([{ id: 'thread:copy' }]);
  });

  it('joins several chats that were cut off, and only those', () => {
    const cut = (id: string, over: Partial<ChatThread> = {}) => thread(id, { status: 'stopped', standstill: 'cut-off', ...over });
    const five = ['a', 'b', 'c', 'd', 'e'].map((id, i) => cut(id, { updatedAt: i + 2 }));
    const { rows: found, count } = group({ threads: [...five, cut('asks', { ...asking, updatedAt: 1 })] });
    expect(found).toMatchObject([{ kind: 'chat', id: 'thread:asks' }, { kind: 'cutOff', threads: five }]);
    expect(count).toBe(6);
    expect(rows(five, [claude], { needs: found })).toEqual([]);
    expect(group({ threads: [cut('one')] }).rows).toMatchObject([{ kind: 'chat', id: 'thread:one' }]);
  });

  it('keeps the places of the others when somebody is answered, in the moment after it and under the pointer', () => {
    const six = ['t1', 't2', 't3', 't4', 't5', 't6'].map((id, i) => thread(id, { ...asking, updatedAt: i + 2 }));
    const cells = [cell('first', {}, 1), cell('last', {}, 20)];
    const places = group({ threads: six, cells }).places;
    const before = ['cell:first', ...six.map((t) => `thread:${t.id}`), 'cell:last'];
    // An answered chat is touched now, and an answered cell waits since nothing.
    const threads = six.map((t) => (['t1', 't6'].includes(t.id) ? thread(t.id, { status: 'working', updatedAt: 99 }) : t));
    const answered = cells.map((c) => cell(c.cellId, { status: 'working', wait: undefined }, 0));
    for (const isStill of [false, true]) expect(group({ threads, cells: answered, places, isStill }).rows.map((row) => row.id), String(isStill)).toEqual(before);
    // One that asks again while the pointer is there stays too, and goes to its new place after.
    const again = six.map((t) => (t.id === 't1' ? { ...t, updatedAt: 50 } : t));
    const still = group({ threads: again, cells, places, isStill: true });
    expect(still.rows.map((row) => row.id)).toEqual(before);
    expect(group({ threads: again, cells, places: still.places }).rows.at(-1)!.id).toBe('thread:t1');
  });

  it('opens the copy that still asks when another one of the same chat was answered', () => {
    const helper = (id: string, updatedAt: number, over: Partial<ChatThread> = asking) => thread(id, { spawn: { byThreadId: 'boss', depth: 1, at: 1 }, updatedAt, ...over });
    const { places } = group({ threads: [thread('boss'), helper('h1', 2), helper('h2', 3)] });
    const { rows: found } = group({ threads: [thread('boss'), helper('h1', 9, { status: 'working' }), helper('h2', 3)], places });
    expect(found).toMatchObject([{ id: 'thread:boss', opens: { id: 'h2' } }]);
  });

  it('gives a cut off chat that went on no row of its own: it leaves with the one it stood in', () => {
    const cut = (id: string) => thread(id, { status: 'stopped', standstill: 'cut-off' });
    const five = ['a', 'b', 'c', 'd', 'e'].map(cut);
    const went = (...ids: string[]) => five.map((t) => (ids.includes(t.id) ? thread(t.id, { status: 'working', updatedAt: 9 }) : t));
    const shape = ({ rows: found }: NeedsGroup) => found.map((row) => (row.kind === 'cutOff' ? [row.id, row.threads.length, row.left.length] : [row.id]));
    const { places } = group({ threads: five });
    for (const isStill of [false, true]) {
      expect(shape(group({ threads: went('a', 'b'), places, isStill })), String(isStill)).toEqual([['cut-off', 5, 3]]);
      // The last one keeps the row, with its button, and so does the moment after it.
      expect(shape(group({ threads: went('a', 'b', 'c', 'd'), places, isStill })), String(isStill)).toEqual([['cut-off', 5, 1]]);
      expect(shape(group({ threads: went('a', 'b', 'c', 'd', 'e'), places, isStill })), String(isStill)).toEqual([['cut-off', 5, 0]]);
    }
    const all = group({ threads: went('a', 'b', 'c', 'd', 'e'), places });
    expect(group({ threads: went('a', 'b', 'c', 'd', 'e'), places: all.places, now: NOW + STAYS_MS }).rows).toEqual([]);
    // One that asks after it went on needs a row of its own, once nothing holds the list.
    const asks = [...went('a', 'b', 'c', 'd').slice(1), thread('a', { ...asking, updatedAt: 9 })];
    expect(shape(group({ threads: asks, places, isStill: true }))).toEqual([['cut-off', 5, 1]]);
    expect(shape(group({ threads: asks, places }))).toEqual([['cut-off', 4, 1], ['thread:a']]);
  });

  it('lists a muted cell without counting it', () => {
    const { rows: found, count } = group({ cells: [cell('c', { muted: true })] });
    expect([found.map((row) => row.id), count]).toEqual([[cellKey('c')], 0]);
  });
});

describe('who is in the list', () => {
  it('leaves out what a machine started until the user writes in it, or until nobody else would tell of it', () => {
    const routine = { automation: { kind: 'routine', routineId: 'r' } as unknown as ChatThread['automation'] };
    expect([isListed(thread('a')), isListed(thread('a', { archived: true })), isListed(thread('a', routine)), isListed(thread('a', { ...routine, unread: 3 }))]).toEqual([true, false, false, false]);
    expect([isListed(thread('a', { ...routine, userWrote: true })), isListed(thread('a', { ...routine, unseenFailure: 'provider' })), isListed(thread('a', { ...routine, ...asking }))]).toEqual([true, true, true]);
  });

  it('has a chat that another agent or a terminal started with its own agent, and a copy only once the user writes in it', () => {
    const maker = thread('maker');
    const by = (byThreadId?: string) => ({ spawn: { byThreadId, depth: 1, at: 1 } });
    const all = [
      maker, thread('asked', { ...by('maker'), ...said(5, 'test'), agentRef: 'unimux:tester' }), thread('of-cell', { ...by(), agentRef: 'unimux:tester' }),
      thread('copy', by('maker')), thread('copy-talked', { ...by('maker'), userWrote: true }), thread('copy-of-copy', by('copy')),
    ];
    const listed = (threads: ChatThread[]) => threads.filter((t) => isListed(t, makerOf(t, (id) => threads.find((other) => other.id === id)))).map((t) => t.id);
    expect(listed(all)).toEqual(['maker', 'asked', 'of-cell', 'copy-talked']);
    // To put the first one away brings none of its copies into the list, but nobody else would tell that one asks.
    const away = all.map((t) => (t === maker ? { ...t, archived: true } : t));
    expect(listed(away)).toEqual(['asked', 'of-cell', 'copy-talked']);
    expect(listed(away.map((t) => (t.id === 'copy' ? { ...t, ...asking } : t)))).toEqual(['asked', 'of-cell', 'copy', 'copy-talked']);
    // It is a thread of its agent, and goes to the archive of that agent.
    const [row] = rows(all, [own('tester'), claude]);
    expect([row!.id, row!.at, row!.kind === 'agent' && row!.main, row!.chats.map((t) => t.id)]).toEqual(['unimux:tester', 5, null, ['asked', 'of-cell']]);
    const put = all.map((t) => ({ ...t, archived: true }));
    expect([archivedChats('unimux:tester', put), archivedChats('builtin:claude', put)].map((chats) => chats.map((t) => t.id).sort())).toEqual([['asked', 'of-cell'], ['copy-talked', 'maker']]);
  });

  it('has no empty built-in row beside an own agent', () => {
    expect(rows([], [claude, own('designer')]).map((row) => row.id)).toEqual(['unimux:designer']);
    const asked = thread('asked', { agentRef: 'unimux:designer', spawn: { byThreadId: 'gone', depth: 1, at: 1 } });
    expect(rows([asked], [claude, own('designer')]).map((row) => row.id)).toEqual(['unimux:designer']);
    expect(rows([asked, thread('begun', { archived: true })], [claude, own('designer')]).map((row) => row.id)).toEqual(['unimux:designer']);
  });

  it('keeps twenty finished chats that other agents asked for behind one row', () => {
    const asked = Array.from({ length: 20 }, (_, i) => thread(`c${i}`, { ...said(i), agentRef: 'unimux:tester', spawn: { byThreadId: 'boss', depth: 1, at: 1 }, unread: 1 }));
    const found = rows([thread('boss'), ...asked], [claude, own('tester')]);
    expect(found.map((row) => [row.id, row.chats.length])).toEqual([['unimux:tester', 20], ['builtin:claude', 1]]);
    const { shown, quiet } = threadsUnder(found[0]!.chats, null);
    expect([shown, quiet.length]).toEqual([[], 20]);
    // The answers were for the agent that asked, until the user writes there too.
    expect(unreadChats(asked, [])).toEqual([]);
    const talked = { ...asked[0]!, userWrote: true as const };
    expect([unreadChats([talked], []).length, letters(talked), isUnseen(talked), letters(asked[0]!), isUnseen(asked[0]!)]).toEqual([1, 1, false, 0, true]);
    // Under a newer chat with the user the old ones stay quiet: none of them takes the row.
    const all = [thread('mine', { ...said(99), agentRef: 'unimux:tester' }), ...asked];
    expect([spokenFor(all)!.id, answersOf(all)]).toEqual(['mine', { unread: 0, isUnseen: false }]);
  });

  it('speaks for a new answer to another agent and marks it without a number', () => {
    const answer = thread('answer', { ...said(100, 'test'), spawn: { byThreadId: 'boss', depth: 1, at: 1 }, unread: 1 });
    const mine = thread('mine', said(50));
    const of = (...chats: ChatThread[]) => [spokenFor(chats)!.id, answersOf(chats)];
    expect(of(mine, answer)).toEqual(['answer', { unread: 0, isUnseen: true }]);
    // An older answer to the user does not hide it, and keeps its number.
    expect(of({ ...mine, unread: 2 }, answer)).toEqual(['answer', { unread: 2, isUnseen: false }]);
    // Once it was opened the older one is next.
    expect(of({ ...mine, unread: 2 }, { ...answer, unread: 0 })).toEqual(['mine', { unread: 2, isUnseen: false }]);
    expect(of(mine, { ...answer, unread: 0 })).toEqual(['answer', { unread: 0, isUnseen: false }]);
    // A question or a failure comes first.
    expect(of({ ...mine, ...asking }, answer)[0]).toBe('mine');
    expect(of({ ...mine, unseenFailure: 'provider' }, answer)[0]).toBe('mine');
  });

  it('has the agents of unimux, the others once they have a chat, and the groups', () => {
    const agents = [claude, agent('builtin:codex'), own('reviewer'), agent('user:mine', { scope: 'user' }), agent('project:p:docs', { scope: 'project' })];
    const found = rows([thread('a', said(5)), thread('b', { ...said(3), agentRef: 'project:q:docs', projectId: 'q' })], [...agents, agent('project:q:docs', { scope: 'project' })]);
    // Over all projects, each agent once.
    expect(found.map((row) => row.id)).toEqual(['builtin:claude', 'project:q:docs', 'unimux:reviewer']);
    expect(rows([], agents, { draftRef: 'user:mine' }).map((row) => row.id)).toEqual(['user:mine', 'unimux:reviewer']);
  });

  it('has the agents of a group inside it, the one that leads first, with or without a chat; one in two groups stands in the first', () => {
    const agents = [claude, own('reviewer'), own('tester')];
    const [g, h] = [{ ...channel, leadAgentRef: 'unimux:reviewer', memberAgentRefs: ['builtin:claude', 'user:lost'] }, { ...channel, id: 'h', leadAgentRef: 'builtin:claude', memberAgentRefs: ['unimux:tester'] }];
    const threads = [thread('own', { ...said(5), agentRef: 'unimux:reviewer' }), thread('led', { ...said(2), agentRef: 'unimux:reviewer', channelId: 'g' })];
    const inside = (row: ListRow) => (row.kind === 'group' ? [row.id, row.chats.map((t) => t.id), row.agents.map((a) => [a.id, a.chats.map((t) => t.id)])] : [row.id]);
    expect(rows(threads, agents, { channels: [g, h] }).map(inside)).toEqual([
      ['channel:g', ['led'], [['unimux:reviewer', ['own']], ['builtin:claude', []]]],
      ['channel:h', [], [['unimux:tester', []]]],
    ]);
    // A chat of the group goes with the agent that left it.
    const left = rows(threads.map((t) => ({ ...t, userWrote: true as const })), agents, { channels: [{ ...g, leadAgentRef: 'builtin:claude', memberAgentRefs: [] }] });
    expect(left.map(inside)).toEqual([['unimux:reviewer'], ['channel:g', [], [['builtin:claude', []]]], ['unimux:tester']]);
    expect(left[0]!.chats.map((t) => t.id)).toEqual(['own', 'led']);
  });

  it('keeps the order of the user over the last message, with a new one first', () => {
    const agents = [claude, own('a'), own('b')];
    const threads = [thread('x', said(9))];
    expect(rows(threads, agents, { placed: ['unimux:b', 'gone', 'builtin:claude', 'unimux:a'] }).map((row) => row.id)).toEqual(['unimux:b', 'builtin:claude', 'unimux:a']);
    expect(rows(threads, agents, { placed: ['unimux:b', 'builtin:claude'] }).map((row) => row.id)).toEqual(['unimux:a', 'unimux:b', 'builtin:claude']);
  });

  it('has nobody in it before an agent is made; a provider has a row only with an open chat or an empty one on the screen', () => {
    const empty = (threads: ChatThread[], agents = [claude, agent('user:helper', { scope: 'user' })], channels: ConductorChannel[] = []) => isListEmpty({ agents, threads, channels });
    expect([rows([]), empty([])]).toEqual([[], true]);
    const put = thread('put', { ...said(4), archived: true });
    expect([rows([put]), empty([put])]).toEqual([[], true]);
    // Whoever talked to it before the update still finds it.
    const old = thread('old', { ...said(3), userWrote: true });
    expect([rows([old, put]).map((row) => row.id), empty([old, put])]).toEqual([['builtin:claude'], false]);
    expect(rows([], [claude], { draftRef: 'builtin:claude' }).map((row) => row.id)).toEqual(['builtin:claude']);
    expect([empty([], [claude, own('a')]), empty([], [claude], [channel])]).toEqual([false, false]);
  });

  it('puts the last message first and the agents without a chat below by name', () => {
    const agents = [own('zeta'), own('alfa'), claude, own('writer')];
    const threads = [thread('a', { ...said(5), updatedAt: 99 }), thread('b', { ...said(9), agentRef: 'unimux:writer' })];
    const found = rows(threads, agents);
    expect(found.map((row) => row.id)).toEqual(['unimux:writer', 'builtin:claude', 'unimux:alfa', 'unimux:zeta']);
    // Under the pointer they stay, and a new one comes last.
    const order = ['unimux:zeta', 'unimux:writer', 'builtin:claude'];
    expect(rows(threads, agents, { order }).map((row) => row.id)).toEqual([...order, 'unimux:alfa']);
  });

  it('has each of 40 agents and each chat once', () => {
    const agents = Array.from({ length: 40 }, (_, i) => own(`a${i}`));
    const threads = agents.flatMap(({ agentRef }, i) => [thread(`${i}-x`, { agentRef, ...(i % 4 === 0 && asking) }), thread(`${i}-y`, { agentRef, unread: i % 3 })]);
    const { rows: needs } = group({ threads });
    const below = rows(threads, agents, { needs });
    expect(below).toHaveLength(40);
    const ids = [...needs.flatMap((row) => (row.kind === 'chat' ? [row.host!.id] : [])), ...below.flatMap((row) => row.chats.map((t) => t.id))];
    expect([ids.length, new Set(ids).size]).toEqual([80, 80]);
  });

  it('has one main chat of an agent for the row and the click: of its project, of the active one, else the one used last', () => {
    const main = (id: string, over: Partial<ChatThread> = {}) => thread(id, { isMain: true, ...over });
    const all = [main('p1', said(1)), main('q1', { ...said(9), projectId: 'q' }), main('away', { ...said(20), projectId: 'r', archived: true }), thread('thread', { ...said(30), unread: 3 }), main('other', { ...said(40), agentRef: 'unimux:tester' })];
    expect([mainChatOf('builtin:claude', all, 'p'), mainChatOf('builtin:claude', all, 'q'), mainChatOf('builtin:claude', all, 'r'), mainChatOf('builtin:claude', all, null)].map((t) => t!.id)).toEqual(['p1', 'q1', 'q1', 'q1']);
    // The project its file names comes before the chat used last, and after the active one.
    expect([mainChatOf('builtin:claude', all, 'r', 'p'), mainChatOf('builtin:claude', all, 'q', 'p')].map((t) => t!.id)).toEqual(['p1', 'q1']);
    expect(mainChatOf('builtin:codex', all, 'p')).toBeNull();
    // An agent of a project has none in another one.
    const bound = [main('mine', { agentRef: 'project:q:dev', projectId: 'q' })];
    expect([mainChatOf('project:q:dev', bound, 'p')!.id, mainChatOf('project:q:dev', [{ ...bound[0]!, projectId: 'p' }], 'p')]).toEqual(['mine', null]);
    // The row knows it also while the chat stands in the group on top.
    const { rows: needs } = group({ threads: [main('m', asking), thread('t')] });
    const [row] = rows([main('m', asking), thread('t')], [claude], { needs });
    expect([row!.kind === 'agent' && row!.main!.id, row!.chats.map((t) => t.id)]).toEqual(['m', ['t']]);
  });

  it('shows under an agent the threads with news, the most urgent first, and the open one; the others are quiet', () => {
    const chats = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => thread(id, said(9 - i)));
    chats[5] = { ...chats[5]!, unread: 1 };
    chats[2] = { ...chats[2]!, status: 'working' };
    const ids = ({ shown, quiet }: ReturnType<typeof threadsUnder>) => [shown.map((t) => t.id), quiet.map((t) => t.id)];
    const [shown, quiet] = ids(threadsUnder(chats, 'e'));
    expect([[...shown!].sort(), shown!.at(-1), quiet]).toEqual([['c', 'e', 'f'], 'e', ['a', 'b', 'd']]);
    expect(ids(threadsUnder(chats.slice(0, 2), null))).toEqual([[], ['a', 'b']]);
    expect(ids(threadsUnder([chats[0]!, { ...chats[1]!, waitsForPlace: true }], null))).toEqual([['b'], ['a']]);
    // Forty that have news leave room for the other agents.
    const many = Array.from({ length: 40 }, (_, i) => thread(`n${i}`, { ...said(i), unread: 1 }));
    expect(ids(threadsUnder(many, null)).map((list) => list.length)).toEqual([NEWS_THREADS, 40 - NEWS_THREADS]);
  });

  it('keeps the threads under an agent in their places under the pointer', () => {
    const chats = ['a', 'b', 'c', 'd'].map((id, i) => thread(id, { ...said(9 - i), ...(i < 2 && { unread: 1 }) }));
    const before = threadsUnder(chats, null);
    const later = [thread('new', said(20)), ...chats.map((t) => (t.id === 'b' || t.id === 'd' ? { ...t, unread: 2, ...said(15) } : t))];
    const ids = ({ shown, quiet }: ReturnType<typeof threadsUnder>) => [shown.map((t) => t.id), quiet.map((t) => t.id)];
    expect(ids(threadsUnder(later, 'd', before))).toEqual([['a', 'b', 'new'], ['c', 'd']]);
    expect(threadsUnder(later, null, before).shown[1]!.unread).toBe(2);
    expect(ids(threadsUnder(later, null))).toEqual([['b', 'd', 'a'], ['new', 'c']]);
  });

  it('offers a new chat with the last used first and those to sign in to last, at most eight, and providers alone after the agents', () => {
    const codex = agent('builtin:codex', { ready: false });
    const agents = [claude, codex, own('writer'), { ...own('bad'), broken: true }];
    const found = newChatRows(agents, [thread('a', { ...said(5), agentRef: 'unimux:writer' }), thread('b', { ...said(9), agentRef: 'builtin:codex', projectId: 'q' })]);
    expect([found.rows.map((a) => a.agentRef), found.hasMore]).toEqual([['unimux:writer', 'builtin:claude', 'builtin:codex'], false]);
    // A chat that another agent began counts once the user writes there.
    const begun = thread('c', { ...said(9), agentRef: 'builtin:claude', spawn: { byThreadId: 'a', depth: 1, at: 1 } });
    const first = (t: ChatThread) => newChatRows([own('writer'), own('tester')], [thread('a', { ...said(5), agentRef: 'unimux:writer' }), { ...t, agentRef: 'unimux:tester' }]).rows[0]!.agentRef;
    expect([first(begun), first({ ...begun, userWrote: true })]).toEqual(['unimux:writer', 'unimux:tester']);
    const many = newChatRows(Array.from({ length: 9 }, (_, i) => own(`a${i}`)), []);
    expect([many.rows.length, many.hasMore]).toEqual([8, true]);
  });

  it('finds agents by name, file and job with all their chats, and by title only the matching ones', () => {
    const agents = [agent('unimux:code-reviewer', { name: 'Źródła', scope: 'unimux', job: 'Finds bugs' } as object), own('tester')];
    const mine = { agentRef: 'unimux:code-reviewer' };
    const threads = [thread('Alpha', mine), thread('Beta', { ...mine, archived: true }), thread('Alpine', { agentRef: 'unimux:tester' }), thread('Other', { ...mine, projectId: 'q' })];
    const found = (query: string) => searchRows({ agents, threads, channels: [channel] }, query)
      .map((row) => (row.kind === 'agent' ? [row.agent.name, ...row.chats.map((t) => t.id).sort()] : [row.channel.name]));
    for (const query of ['zrodl', 'code-rev', 'BUGS']) expect(found(query), query).toEqual([['Źródła', 'Alpha', 'Beta', 'Other']]);
    expect(found('alp').sort()).toEqual([['tester', 'Alpine'], ['Źródła', 'Alpha']].sort());
    expect(found('sklep')).toEqual([['Sklep 2.4']]);
    expect(found('nothing')).toEqual([]);
  });

  it('has the unread chats that stand in the list, the newest first, and one just read while it is kept', () => {
    const news = (id: string, at: number, over: Partial<ChatThread> = {}) => thread(id, { unread: 1, ...said(at), ...over });
    const threads = [news('a', 1), news('b', 2), news('away', 3, { projectId: 'q' }), news('put', 4, { archived: true }), news('helper', 5, { spawn: { byThreadId: 'a', depth: 1, at: 1 } }), thread('read', said(6))];
    expect(unreadChats(threads, []).map((t) => t.id)).toEqual(['away', 'b', 'a']);
    expect(unreadChats(threads, [], new Set(['read'])).map((t) => t.id)).toEqual(['read', 'away', 'b', 'a']);
    // Under the pointer they stay, and a new one comes last.
    expect(unreadChats(threads, [], new Set(['a', 'read']), true).map((t) => t.id)).toEqual(['a', 'read', 'away', 'b']);
    expect(archivedChats('builtin:claude', threads).map((t) => t.id)).toEqual(['put']);
  });

  it('counts who waits in each project', () => {
    const { byProject, counts } = group({ threads: [thread('a', asking), thread('b', { ...asking, projectId: 'q' })], cells: [cell('c'), cell('m', { muted: true })] });
    expect([...byProject]).toEqual([['p', 1], ['q', 2]]);
    expect(counts).toEqual({ chats: 2, cells: 1, runs: 0 });
  });
});

describe('the second line', () => {
  const words = (over: Partial<ChatThread>, about: { question?: string; helpers?: number } = {}): [string | null, string | undefined] => {
    const line = lineOf(thread('a', over), { ...about, timeOf: () => '14:30' });
    if (line === null) return [null, undefined];
    const text = 'key' in line ? translate('pl', line.key, line.params) : line.text;
    return [line.isMine ? translate('pl', 'Ty: {text}', { text }) : text, line.tone];
  };
  it.each([
    ['a question in a dialog', words({ status: 'working' }, { question: 'Pokazać plik?' }), ['Pokazać plik?', 'attention']],
    ['a first message that waits for a session', words({ waitsForPlace: true }), ['Czeka na wolne miejsce', undefined]],
    ['a permission', words({ ...asking, asks: { kind: 'permission', text: 'npm run test' } }), ['Czeka na zgodę: npm run test', 'attention']],
    ['a question', words({ ...asking, asks: { kind: 'question', text: 'Która gałąź?' } }), ['Która gałąź?', 'attention']],
    ['a permission without words', words({ ...asking, asks: { kind: 'permission', text: '' } }), ['Czeka na zgodę', 'attention']],
    ['a question without words', words({ needsYou: true, openQuestions: 1 }), ['Ma pytanie', 'attention']],
    ['an answer that is a secret', words(asking), ['Ma pytanie', 'attention']],
    ['nobody answered in time', words({ missed: { text: 'npm publish', at: 1 } }), ['Nie doczekał się zgody: npm publish', 'attention']],
    ['nobody answered in time, nothing known', words({ missed: { text: '', at: 1 } }), ['Przerwane', 'attention']],
    ['a failure nobody saw', words({ unseenFailure: 'auth' }), ['Wymagane logowanie u dostawcy', 'danger']],
    ['a program that ended', words({ unseenFailure: 'process-exited' }), ['Agent niespodziewanie się zamknął', 'danger']],
    ['a limit that ends by itself', words({ standstill: 'limit', resumeAt: 9 }), ['Limit do 14:30', undefined]],
    ['a limit', words({ standstill: 'limit', unseenFailure: 'limit' }), ['Osiągnięto limit użycia', undefined]],
    ['works', words({ status: 'working', ...said(1) }), ['Pracuje', undefined]],
    ['works with others', words({ status: 'working' }, { helpers: 3 }), ['Pracuje z 3 agentami', undefined]],
    ['only its helper works', words(said(1), { helpers: 1 }), ['Pracuje z 1 agentem', undefined]],
    ['the queue stands still', words({ standstill: 'queue', ...said(1) }), ['Kolejka czeka na Ciebie', 'attention']],
    ['cut off', words({ standstill: 'cut-off', ...said(1) }), ['Przerwane', 'attention']],
    ['the last answer', words(said(1, 'Gotowe, dwie uwagi')), ['Gotowe, dwie uwagi', undefined]],
    ['the last message of the user', words({ lastMessage: { from: 'user', text: 'dopisz testy', at: 1 } }), ['Ty: dopisz testy', undefined]],
    ['a picture alone', words({ lastMessage: { from: 'user', text: '', at: 1, kind: 'picture' } }), ['Obraz', undefined]],
    ['a file alone', words({ lastMessage: { from: 'agent', text: '', at: 1, kind: 'file' } }), ['Plik', undefined]],
    ['nothing said yet', words({}), [null, undefined]],
  ])('%s', (_name, found, wanted) => expect(found).toEqual(wanted));

  it('counts the helpers at work', () => {
    const helper = (id: string, over: Partial<ChatThread>) => thread(id, { spawn: { byThreadId: 'a', depth: 1, at: 1 }, ...over });
    expect(workingHelpers('a', [helper('1', { status: 'working' }), helper('2', { status: 'starting' }), helper('3', {}), thread('4', { status: 'working' })])).toBe(2);
  });

  it('counts an agent the chat wrote to while its answer is to come', () => {
    const asked = (kind: 'working' | 'ended') => thread('b', { status: 'working', talk: { owed: [{ to: 'a', batch: 'a:1', state: { kind } }] } });
    expect([workingHelpers('a', [asked('working')]), workingHelpers('a', [asked('ended')]), workingHelpers('c', [asked('working')])]).toEqual([1, 0, 0]);
  });

  it('has one word for a chat in French and Portuguese', () => {
    expect(Object.values(chatListMessages).flatMap(([, , , fr, pt]) => [fr, pt]).filter((text) => /discussion|conversa/i.test(text))).toEqual([]);
  });

  it('says when in a word that fits', () => {
    const at = (ms: number, language = 'pl') => timeLabel(ms, NOW, language, (key, params) => translate(language as 'pl', key, params));
    expect([at(NOW), at(NOW - 5 * MIN), at(NOW - 180 * MIN), at(NOW - 24 * 60 * MIN)]).toEqual(['teraz', '5 min', '09:00', 'wczoraj']);
    expect(at(NOW - 24 * 60 * MIN, 'de')).toBe('gestern');
    expect(at(NOW - 5 * 24 * 60 * MIN)).toMatch(/^pt/);
    expect(at(new Date(2025, 11, 12).getTime())).toContain('2025');
    const spoken = (ms: number, now = NOW) => timeWords(ms, now, 'pl', (key) => translate('pl', key));
    expect([spoken(NOW - 2 * MIN), spoken(NOW - 180 * MIN)]).toEqual(['2 minuty temu', '3 godziny temu']);
    // Less than two days, but two by the calendar, as the eye sees it; the evening before is not today.
    expect([spoken(NOW - 46 * 60 * MIN), spoken(NOW - 24 * 60 * MIN)]).toEqual(['przedwczoraj', 'wczoraj']);
    const night = new Date(2026, 5, 10, 1, 0).getTime();
    expect(spoken(night - 180 * MIN, night)).toBe('wczoraj');
  });
});
