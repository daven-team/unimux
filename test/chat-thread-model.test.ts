import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyEvents, applyPage, createThreadModel, hasAnswered, MAX_HELD_ITEMS, pendingApprovalKeys, PROCESS_GONE, rowsOf, trimToTail } from '../src/renderer/src/agent/threadModel';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { madeAgentRefs } from '../src/shared/madeAgent';
import madeAgents from './fixtures/chat-events/made-agent.json';
import { cpuTimer } from './helpers/cpu';

const turn = 't1:1';
const msg = (id: string, text: string, endedAt: number | null = null) => ({ id, turnId: turn, startedAt: 1, endedAt, kind: 'agentMessage' as const, text });
const vis = { visible: true };

describe('thread model', () => {
  it('folds text deltas into the streaming message and replaces it on completion', () => {
    let m = applyEvents(createThreadModel('t1'), [
      { type: 'turnStarted', turnId: turn, origin: 'user' },
      { type: 'userMessage', itemId: 'u1', text: 'hi', attachments: [] },
      { type: 'itemStarted', item: msg('a1', '') },
      { type: 'textDelta', itemId: 'a1', text: 'Hel' },
      { type: 'textDelta', itemId: 'a1', text: 'lo' },
    ], vis);
    expect(rowsOf(m).map((r) => r.kind)).toEqual(['user', 'assistant']);
    expect(m.entries.get('a1')).toMatchObject({ streaming: true, item: { text: 'Hello' } });
    const user = m.entries.get('u1');
    m = applyEvents(m, [{ type: 'itemCompleted', item: msg('a1', 'Hello!', 2) }], vis);
    expect(m.entries.get('a1')).toMatchObject({ streaming: false, item: { text: 'Hello!' } });
    expect(m.entries.get('u1')).toBe(user);
  });

  it('has an answer once the agent wrote, also in the part that is not read yet', () => {
    const user: ThreadEvent = { type: 'userMessage', itemId: 'u1', text: 'hi', attachments: [] };
    const asked = applyEvents(createThreadModel('t1'), [user], vis);
    expect([createThreadModel('t1'), asked].map(hasAnswered)).toEqual([false, false]);
    expect(hasAnswered(applyEvents(asked, [{ type: 'itemStarted', item: msg('a1', '') }], vis))).toBe(true);
    const newest = { threadId: 't1', events: [{ seq: 9, at: 1, event: user }], cursor: 'f:0', hasOlder: true };
    expect(hasAnswered(applyPage(createThreadModel('t1'), newest, 'tail'))).toBe(true);
  });

  it('groups the steps that follow each other in a turn into one row', () => {
    const m = applyEvents(createThreadModel('t1'), [
      { type: 'itemCompleted', item: { id: 'r1', turnId: turn, startedAt: 1, endedAt: 2, kind: 'reasoning', text: 'think' } },
      { type: 'itemCompleted', item: { id: 'k1', turnId: turn, startedAt: 2, endedAt: 3, kind: 'toolCall', server: 'unimux', name: 'grids', inputSummary: '{}', resultSummary: 'ok', isError: false } },
      { type: 'itemCompleted', item: { id: 'w1', turnId: turn, startedAt: 3, endedAt: 4, kind: 'webSearch', query: 'q', results: null } },
      { type: 'itemCompleted', item: { id: 'c1', turnId: turn, startedAt: 4, endedAt: 5, kind: 'command', command: 'npm test', cwd: 'C:/p', exitCode: 1, outputTail: 'x', durationMs: 10 } },
      { type: 'itemCompleted', item: { id: 'r2', turnId: turn, startedAt: 6, endedAt: 7, kind: 'reasoning', text: 'again' } },
    ], vis);
    expect(rowsOf(m).map((r) => [r.kind, r.entryIds.join(',')])).toEqual([['steps', 'r1,k1,w1,c1,r2']]);
  });

  it('shows an agent that a step made behind it, also when the steps are folded away', () => {
    const call = (id: string, more: object = {}): ThreadEvent => ({ type: 'itemCompleted', item: {
      id, turnId: turn, startedAt: 2, endedAt: 3, kind: 'toolCall', server: 'unimux', name: 'agents', inputSummary: '{"action":"create","name":"tester"}',
      resultSummary: '{"created":true,"agentRef":"unimux:tester","path":"C:/tes', isError: false, ...more,
    } as never });
    const kinds = (m: ReturnType<typeof createThreadModel>, folding?: Parameters<typeof rowsOf>[1]) => rowsOf(m, folding).map((r) => [r.kind, r.key]);
    const start: ThreadEvent = { type: 'turnStarted', turnId: turn, origin: 'user' };
    const user: ThreadEvent = { type: 'userMessage', itemId: 'u1', text: 'hi', attachments: [] };
    let m = applyEvents(createThreadModel('t1'), [user, start, call('k0'), call('k1', { name: 'grids' })], vis);
    expect(kinds(m)).toEqual([['user', 'u1'], ['steps', 'steps:k0'], ['madeAgent', 'made:k0'], ['steps', 'steps:k1']]);
    m = applyEvents(m, [{ type: 'turnEnded', turnId: turn, status: { status: 'completed' }, durationMs: 5 }], vis);
    expect(kinds(m, { isOpenByDefault: false, chosen: new Map() }).filter(([kind]) => kind !== 'user' && kind !== 'work')).toEqual([['madeAgent', 'made:k0']]);
    // A call the user refused, one that failed, one that only read, and one of another server made none.
    const others = [{ resultSummary: '{"denied":true}' }, { isError: true }, { resultSummary: '{"agentRef":"unimux:tester","name":"tester"}' }, { server: 'other' }, { resultSummary: null }];
    for (const more of others) expect(kinds(applyEvents(createThreadModel('t1'), [start, call('k', more)], vis))).toEqual([['steps', 'steps:k']]);
    // A program that has only a title for a call, with the answer quoted once more.
    const titled = call('k', { server: null, name: 'unimux: agents', resultSummary: '[{"text":"{\\"created\\":true,\\"agentRef\\":\\"project:p:qa\\"}"}]' });
    expect(kinds(applyEvents(createThreadModel('t1'), [start, titled], vis)).at(-1)).toEqual(['madeAgent', 'made:k']);
  });

  it('shows the chat a message went to, once, also when the steps are folded away', () => {
    const to = '9f988b78-cee9-4a21-8b79-e5b26388a4e6';
    const call = (more: object = {}): ThreadEvent => ({ type: 'itemCompleted', item: {
      id: 'k', turnId: turn, startedAt: 2, endedAt: 3, kind: 'toolCall', server: 'unimux', name: 'agents', inputSummary: '{"action":"send"}',
      resultSummary: `{"sent":true,"threadId":"${to}","agentRef":"unimux:tester","status":"wor`, isError: false, ...more,
    } as never });
    const start: ThreadEvent = { type: 'turnStarted', turnId: turn, origin: 'user' };
    const sent = (m: ReturnType<typeof createThreadModel>, folding?: Parameters<typeof rowsOf>[1]) => rowsOf(m, folding).filter((r) => r.kind === 'helpers').map((r) => [r.key, r.threads]);
    let m = applyEvents(createThreadModel('t1'), [start, call()], vis);
    expect(sent(m)).toEqual([['sent:k', [to]]]);
    m = applyEvents(m, [{ type: 'turnEnded', turnId: turn, status: { status: 'completed' }, durationMs: 5 }], vis);
    expect(sent(m, { isOpenByDefault: false, chosen: new Map() })).toEqual([['sent:k', [to]]]);
    for (const more of [{ resultSummary: '{"denied":true}' }, { isError: true }, { server: 'other' }, { resultSummary: `{"threadId":"${to}","agentRef":"a"}` }]) {
      expect(sent(applyEvents(createThreadModel('t1'), [start, call(more)], vis))).toEqual([]);
    }
  });

  it.each(madeAgents)('finds the agent in the call that $provider really makes, though its input is cut', ({ item: kept }) => {
    const item = { id: 'k', turnId: turn, startedAt: 2, endedAt: 3, inputSummary: '{"action":"call","arguments":{"instructions":"Run...', ...kept };
    expect(madeAgentRefs(item as never)).toEqual(['unimux:tester']);
    const m = applyEvents(createThreadModel('t1'), [{ type: 'turnStarted', turnId: turn, origin: 'user' }, { type: 'itemCompleted', item: item as never }], vis);
    expect(rowsOf(m).map((r) => r.kind)).toEqual(['steps', 'madeAgent']);
  });

  it('finds every agent of a team in the answer of the call that made it', () => {
    const created = '{"created":[{"agentRef":"unimux:cook","displayName":"Cook"},{"agentRef":"project:p:baker","displayName":"Baker"}]}';
    const call = (resultSummary: string) => madeAgentRefs({ id: 'k', turnId: turn, startedAt: 2, endedAt: 3, kind: 'toolCall', server: 'unimux', name: 'unimux_more', inputSummary: '', resultSummary, isError: false } as never);
    expect([call(created), call(JSON.stringify(created)), call('{"denied":true}'), call('{"agents":[{"agentRef":"unimux:cook"}]}')])
      .toEqual([['unimux:cook', 'project:p:baker'], ['unimux:cook', 'project:p:baker'], [], []]);
  });

  it('marks where the answer to each message of the user begins, and only there', () => {
    const user = (id: string): ThreadEvent => ({ type: 'userMessage', itemId: id, text: 'hi', attachments: [] });
    const step: ThreadEvent = { type: 'itemCompleted', item: { id: 'r1', turnId: turn, startedAt: 1, endedAt: 2, kind: 'reasoning', text: 'x' } };
    const answers = (events: ThreadEvent[]) => rowsOf(applyEvents(createThreadModel('t1'), events, vis)).filter((r) => r.isReply).map((r) => r.key);
    expect(answers([user('u1'), step, { type: 'itemCompleted', item: msg('a1', 'one', 2) }, user('u2'), { type: 'itemCompleted', item: msg('a2', 'two', 3) }])).toEqual(['steps:r1', 'a2']);
    // A page that begins in the middle of an answer, and a turn that ended without one.
    expect(answers([{ type: 'itemCompleted', item: msg('a1', 'one', 2) }])).toEqual([]);
    expect(answers([user('u1'), { type: 'turnEnded', turnId: turn, status: { status: 'interrupted' }, durationMs: 1 }, { type: 'itemCompleted', item: msg('a1', 'one', 2) }])).toEqual([]);
  });

  it('says when the user wrote above the first message and after a pause, not above every one', () => {
    const minute = 60_000;
    const at = (seq: number, time: number, event: ThreadEvent) => ({ seq, at: time * minute, event });
    const user = (id: string): ThreadEvent => ({ type: 'userMessage', itemId: id, text: 'hi', attachments: [] });
    const answer = (id: string, end: number): ThreadEvent => ({ type: 'itemCompleted', item: { ...msg(id, 'x', end * minute), startedAt: end * minute } });
    const events = [at(1, 100, user('u1')), at(2, 130, answer('a1', 130)), at(3, 189, user('u2')), at(4, 190, answer('a2', 190)), at(5, 251, user('u3'))];
    const stamps = (hasOlder: boolean) => rowsOf(applyPage(createThreadModel('t1'), { threadId: 't1', events, cursor: hasOlder ? 'c' : null, hasOlder }, 'tail')).flatMap((r) => (r.stamp ? [[r.key, r.stamp / minute]] : []));
    expect(stamps(false)).toEqual([['u1', 100], ['u3', 251]]);
    // What came before is not known yet.
    expect(stamps(true)).toEqual([['u3', 251]]);
  });

  it('keeps a request nobody answered in sight until the user writes, without the notice that says it again', () => {
    const request = { requestId: 'q1', kind: 'command' as const, summary: 'npm publish', details: null, options: [] };
    const events: ThreadEvent[] = [
      { type: 'turnStarted', turnId: turn, origin: 'user' }, { type: 'userMessage', itemId: `${turn}:0`, text: 'go', attachments: [] },
      { type: 'itemCompleted', item: { id: 'c1', turnId: turn, startedAt: 4, endedAt: 5, kind: 'command', command: 'ls', cwd: '', exitCode: 0, outputTail: '', durationMs: 1 } },
      { type: 'approval', request }, { type: 'approvalDone', requestId: 'q1', decision: { optionId: '', kind: 'deny', by: 'timeout' } },
      { type: 'notice', level: 'warning', key: 'Prośba o zgodę wygasła bez odpowiedzi i została odrzucona.', params: {} },
      { type: 'turnEnded', turnId: turn, status: { status: 'completed' }, durationMs: 5000 },
    ];
    const folding = { isOpenByDefault: false, chosen: new Map() };
    const m = applyEvents(createThreadModel('t1'), events, vis);
    expect(rowsOf(m, folding).map((r) => r.kind)).toEqual(['user', 'work', 'missed']);
    const next = applyEvents(m, [{ type: 'userMessage', itemId: 't1:2:0', text: 'again', attachments: [] }], vis);
    expect(rowsOf(next, folding).map((r) => r.kind)).toEqual(['user', 'work', 'user']);
    // What a helper or a routine sends is no word of the user.
    const told = applyEvents(m, [{ type: 'turnStarted', turnId: 't1:2', origin: 'wait' }, { type: 'userMessage', itemId: 't1:2:0', text: 'done', attachments: [] }], vis);
    expect(rowsOf(told, folding).map((r) => r.kind)).toEqual(['user', 'work', 'missed', 'automatic']);
    // Several stand in one row.
    const both = applyEvents(m, [{ type: 'approval', request: { ...request, requestId: 'q2' } }, { type: 'approvalDone', requestId: 'q2', decision: { optionId: '', kind: 'deny', by: 'timeout' } }], vis);
    expect(rowsOf(both, folding).filter((r) => r.kind === 'missed').map((r) => r.entryIds)).toEqual([['approval:q1', 'approval:q2']]);
    // One the user answered was never missed.
    const answered = applyEvents(createThreadModel('t1'), events.map((e) => (e.type === 'approvalDone' ? { ...e, decision: { ...e.decision, by: 'user' as const } } : e)), vis);
    expect(rowsOf(answered, folding).map((r) => r.kind)).not.toContain('missed');
  });

  it('asks for a sign-in once', () => {
    const notice: ThreadEvent = { type: 'notice', level: 'error', key: 'Zaloguj się do {provider}, aby kontynuować.', params: { provider: 'Claude Code' } };
    const kinds = (events: ThreadEvent[]) => rowsOf(applyEvents(createThreadModel('t1'), events, vis)).map((r) => r.key);
    expect(kinds([notice, notice, notice])).toEqual(['notice:2']);
    const failed: ThreadEvent = { type: 'turnEnded', turnId: turn, status: { status: 'failed', kind: 'auth', message: '401' }, durationMs: 5 };
    expect(kinds([failed, notice])).toEqual([`error:${turn}`]);
    expect(kinds([failed, { ...notice, key: 'x' } as ThreadEvent])).toEqual([`error:${turn}`, 'notice:0']);
  });

  it('gives shown files a row of their own between the steps', () => {
    const step = (id: string): ThreadEvent => ({ type: 'itemCompleted', item: { id, turnId: turn, startedAt: 1, endedAt: 2, kind: 'reasoning', text: 'x' } });
    const m = applyEvents(createThreadModel('t1'), [step('r1'), { type: 'itemCompleted', item: { id: 'm1', turnId: turn, startedAt: 2, endedAt: 3, kind: 'media', items: [] } }, step('r2')], vis);
    expect(rowsOf(m).map((r) => r.kind)).toEqual(['steps', 'media', 'steps']);
  });

  it('turns a question approval into a question row and records the outcome', () => {
    const request = { requestId: 'q1', kind: 'question' as const, summary: 'Which?', details: null, options: [{ id: 'ans', label: 'Answer', kind: 'answer' as const }], questions: [{ id: 'a', text: 'Which?', choices: ['x', 'y'] }] };
    let m = applyEvents(createThreadModel('t1'), [{ type: 'approval', request }], vis);
    expect(rowsOf(m).map((r) => r.kind)).toEqual(['question']);
    m = applyEvents(m, [{ type: 'approvalDone', requestId: 'q1', decision: { optionId: 'ans', kind: 'answer', by: 'user' } }], vis);
    expect(m.entries.get('approval:q1')).toMatchObject({ outcome: { by: 'user' } });
  });

  it('ends a crashed turn with an error row', () => {
    const m = applyEvents(createThreadModel('t1'), [
      { type: 'turnStarted', turnId: turn, origin: 'user' },
      { type: 'itemStarted', item: msg('a1', 'half') },
      { type: 'turnEnded', turnId: turn, status: { status: 'failed', kind: 'process-exited', message: 'exit 3' }, durationMs: 900 },
      { type: 'sessionEnded', reason: 'crashed' },
    ], vis);
    expect(rowsOf(m).map((r) => r.kind)).toEqual(['assistant', 'error']);
    expect(m.entries.get('a1')).toMatchObject({ streaming: false });
    expect(m.working).toBe(false);
  });

  it('keeps the start of a long streaming message when only its end is sent again', () => {
    const line = (n: number): string => `line ${n} of a long answer\n`;
    const text = (from: number, to: number): string => Array.from({ length: to - from }, (_, i) => line(from + i)).join('');
    const held = applyEvents(createThreadModel('t1'), [
      { type: 'turnStarted', turnId: turn, origin: 'user' },
      { type: 'itemStarted', item: msg('a1', '') },
      { type: 'textDelta', itemId: 'a1', text: text(0, 100) },
    ], vis);
    const shown = (soFar: string): string[] => {
      const item = msg('a1', soFar);
      const live = applyEvents(held, [{ type: 'itemStarted', item }], vis);
      const page = { threadId: 't1', events: [{ seq: 0, at: 1, event: { type: 'turnStarted' as const, turnId: turn, origin: 'user' as const } }, { seq: 1, at: 1, event: { type: 'itemStarted' as const, item } }], cursor: null, hasOlder: false };
      const read = applyPage(held, page, 'tail');
      return [live, read].map((m) => (m.entries.get('a1') as { item: { text: string } }).item.text);
    };
    // The service held only the end, with news and without; a page may be behind the stream.
    expect(shown(text(60, 130))).toEqual([text(0, 130), text(0, 130)]);
    expect(shown(text(60, 90))).toEqual([text(0, 90), text(0, 90)]);
    // What lies between was never seen here, which shows.
    const gap = `${text(0, 100)}\n\n[...]\n\n${text(120, 160)}`;
    expect(shown(text(120, 160))).toEqual([gap, gap]);
    // The whole text and the end replace what is held.
    expect(shown(text(0, 120))).toEqual([text(0, 120), text(0, 120)]);
    const ended = applyEvents(held, [{ type: 'itemCompleted', item: msg('a1', 'final', 2) }], vis);
    expect(ended.entries.get('a1')).toMatchObject({ item: { text: 'final' } });
  });

  it('joins a long text of one repeated letter without stalling', () => {
    const same = 'a'.repeat(262_144);
    const held = applyEvents(createThreadModel('t1'), [
      { type: 'itemStarted', item: msg('a1', '') },
      { type: 'textDelta', itemId: 'a1', text: `${same}b` },
    ], vis);
    const cpuUsed = cpuTimer();
    const m = applyEvents(held, [{ type: 'itemStarted', item: msg('a1', `${same.slice(1)}c`) }], vis);
    // One pass takes a few ms; a comparison from every place took seconds.
    expect(cpuUsed()).toBeLessThan(500);
    expect((m.entries.get('a1') as { item: { text: string } }).item.text).toBe(`${same}b\n\n[...]\n\n${same.slice(1)}c`);
  });

  it('drops the deltas of a background thread and marks it stale', () => {
    const m = applyEvents(createThreadModel('t1'), [
      { type: 'itemStarted', item: msg('a1', '') },
      { type: 'textDelta', itemId: 'a1', text: 'lost' },
      { type: 'queueChanged', items: [{ id: 'q', text: 'next', attachments: [], createdAt: 1 }] },
    ], { visible: false });
    expect(m.stale).toBe(true);
    expect(m.entries.get('a1')).toMatchObject({ item: { text: '' } });
    expect(m.queue).toHaveLength(1);
  });

  it('holds at most 300 items at the tail and says older ones exist', () => {
    const events: ThreadEvent[] = Array.from({ length: 450 }, (_, i) => ({ type: 'itemCompleted', item: msg(`a${i}`, `m${i}`, 2) }));
    const m = trimToTail(applyEvents(createThreadModel('t1'), events, vis));
    expect(m.order).toHaveLength(MAX_HELD_ITEMS);
    expect(m.order[0]).toBe('a150');
    expect(m.hasOlder).toBe(true);
  });

  it('keeps the message that began the newest turn however long its work gets, until the next one', () => {
    const steps = (count: number): ThreadEvent[] => Array.from({ length: count }, (_, i) => ({ type: 'itemCompleted', item: { id: `c${i}`, turnId: turn, startedAt: 4, endedAt: 5, kind: 'command', command: 'ls', cwd: '', exitCode: 0, outputTail: '', durationMs: 1 } }));
    const user = (id: string): ThreadEvent => ({ type: 'userMessage', itemId: `${id}:0`, text: 'go', attachments: [] });
    const fold = { isOpenByDefault: false, chosen: new Map() };
    const kindsOf = (m: ReturnType<typeof trimToTail>) => rowsOf(m, fold).map((r) => r.kind);
    const events: ThreadEvent[] = [user('t1:0'), { type: 'turnEnded', turnId: 't1:0', status: { status: 'completed' }, durationMs: 1 }, { type: 'turnStarted', turnId: turn, origin: 'user' }, user(turn), ...steps(320)];
    let m = trimToTail(applyEvents(createThreadModel('t1'), events, vis));
    expect(kindsOf(m)).toEqual(['user', 'user']);
    m = trimToTail(applyEvents(m, [{ type: 'turnEnded', turnId: turn, status: { status: 'completed' }, durationMs: 5000 }], vis));
    expect(kindsOf(m)).toEqual(['user', 'user', 'work']);
    m = trimToTail(applyEvents(m, [{ type: 'turnStarted', turnId: 't1:2', origin: 'user' }, user('t1:2')], vis));
    expect(m.order).toHaveLength(MAX_HELD_ITEMS);
    // Not without end.
    expect(trimToTail(applyEvents(createThreadModel('t1'), [...events, ...steps(3000).slice(320)], vis)).order).toHaveLength(1200);
  });

  it('prepends an older page and drops the newest beyond 900 while browsing', () => {
    let m = applyPage(createThreadModel('t1'), { threadId: 't1', events: Array.from({ length: 300 }, (_, i) => ({ seq: 1000 + i, at: 1, event: { type: 'itemCompleted', item: msg(`n${i}`, 'x', 2) } })), cursor: 'f:100', hasOlder: true }, 'tail');
    for (let p = 0; p < 3; p++) {
      m = applyPage(m, { threadId: 't1', events: Array.from({ length: 300 }, (_, i) => ({ seq: p * 300 + i, at: 1, event: { type: 'itemCompleted', item: msg(`o${p}-${i}`, 'x', 2) } })), cursor: `f:${p}`, hasOlder: true }, 'older');
    }
    expect(m.order.length).toBeLessThanOrEqual(900);
    expect(m.hasNewer).toBe(true);
    expect(m.order[0]).toBe('o2-0');
  });

  const done = (id: string): ThreadEvent => ({ type: 'itemCompleted', item: msg(id, id, 2) });
  const page = (from: number, events: ThreadEvent[], cursor: string | null) => ({
    threadId: 't1', events: events.map((event, i) => ({ seq: from + i, at: from + i, event })), cursor, hasOlder: cursor !== null,
  });
  const tokens = (n: number) => ({ inputUncached: n, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: n, reasoning: null });
  const usage = (n: number, cost: number | null): ThreadEvent => ({ type: 'usage', turnId: turn, model: 'm', tokens: tokens(n), reportedCostUsd: cost, source: 'provider-event' });
  const ended: ThreadEvent = { type: 'turnEnded', turnId: turn, status: { status: 'completed' }, durationMs: 5 };
  const request = { requestId: 'p1', kind: 'command' as const, summary: 'rm', details: null, options: [{ id: 'y', label: 'Yes', kind: 'allowOnce' as const }] };

  it('adds up the usage of a turn, also when it arrives after the turn end or with an older page', () => {
    let m = applyPage(createThreadModel('t1'), page(10, [usage(1, null), ended], 'f:10'), 'tail');
    m = applyEvents(m, [usage(2, 0.5)], vis);
    expect(m.entries.get(`turn:${turn}`)).toMatchObject({ usage: { tokens: { inputUncached: 3, inputCached: null, output: 3 }, reportedCostUsd: 0.5 } });
    m = applyPage(m, page(8, [usage(4, 0.25), done('a1')], null), 'older');
    expect(m.entries.get(`turn:${turn}`)).toMatchObject({ usage: { tokens: { inputUncached: 7 }, reportedCostUsd: 0.75 } });
    expect(rowsOf(m).map((r) => r.kind)).toEqual(['assistant']);
  });

  it('joins an item and an approval that span two pages', () => {
    let m = applyPage(createThreadModel('t1'), page(10, [done('n1'), { type: 'itemCompleted', item: msg('s1', 'whole', 2) }, { type: 'approvalDone', requestId: 'p1', decision: { optionId: 'y', kind: 'allowOnce', by: 'user' } }], 'f:10'), 'tail');
    m = applyPage(m, page(7, [{ type: 'itemStarted', item: msg('s1', '') }, { type: 'approval', request }, { type: 'itemStarted', item: msg('lost', '') }], null), 'older');
    expect(m.order).toEqual(['s1', 'approval:p1', 'lost', 'n1']);
    expect(m.entries.get('s1')).toMatchObject({ streaming: false, item: { text: 'whole' } });
    expect(m.entries.get('approval:p1')).toMatchObject({ outcome: { by: 'user' } });
  });

  it('reads trimmed items back without repeating what it still holds', () => {
    const note: ThreadEvent = { type: 'notice', level: 'info', key: 'k', params: {} };
    const live = Array.from({ length: 299 }, (_, i) => done(`b${i}`));
    let m = applyPage(createThreadModel('t1'), page(100, [done('a0'), note, done('a1'), note, usage(1, 1)], 'f:100'), 'tail');
    m = trimToTail(applyEvents(m, [...live, ended], vis));
    expect([m.order[0], m.cursor, m.hasOlder]).toEqual(['b0', null, true]);
    // No cursor points into the live part: the newest page comes again and overlaps.
    m = applyPage(m, page(102, [done('a1'), note, usage(1, 1), ...live, ended], 'f:102'), 'older');
    expect(m.order.slice(0, 3)).toEqual(['a1', expect.stringMatching(/^notice:/), 'b0']);
    expect(m.order).toHaveLength(302);
    expect(m.entries.get(`turn:${turn}`)).toMatchObject({ usage: { reportedCostUsd: 1 } });
    m = applyPage(m, page(100, [done('a0'), note], null), 'older');
    expect(m.order.slice(0, 3)).toEqual(['a0', expect.stringMatching(/^notice:/), 'a1']);
  });

  it('loses nothing around an item that spans two pages read again after a trim', () => {
    const start = (id: string): ThreadEvent => ({ type: 'itemStarted', item: msg(id, '') });
    const note: ThreadEvent = { type: 'notice', level: 'info', key: 'k', params: {} };
    const log = [done('a0'), start('s1'), note, done('a1'), done('s1'), done('a2'), ...Array.from({ length: 298 }, (_, i) => done(`b${i}`))];
    const read = (from: number, to: number) => page(from, log.slice(from, to), from > 0 ? `f:${from}` : null);
    // Trimmed at the spanning item itself, then below it: the page with its end comes first, its start later.
    for (const extra of [0, 2]) {
      let m = applyPage(createThreadModel('t1'), read(0, 6), 'tail');
      m = trimToTail(applyEvents(m, [...log.slice(6), ...Array.from({ length: extra }, (_, i) => done(`c${i}`))], vis));
      for (const [from, to] of [[4, 304], [0, 4]]) m = applyPage(m, read(from, to), 'older');
      expect(m.order.slice(0, 6)).toEqual(['a0', 's1', expect.stringMatching(/^notice:/), 'a1', 'a2', 'b0']);
      expect(m.entries.get('s1')).toMatchObject({ streaming: false, item: { text: 's1' } });
      expect(new Set(m.order).size).toBe(303 + extra);
    }
  });

  it('keeps the live end of an item that started in an older page when that page is read again', () => {
    const items = (p: string, n: number) => Array.from({ length: n }, (_, i) => done(`${p}${i}`));
    const older = page(0, [...items('a', 10), { type: 'itemStarted', item: msg('s1', '') }, ...items('b', 189)], null);
    for (const after of [[], [ended]]) {
      let m = applyPage(createThreadModel('t1'), page(200, items('c', 200), 'f:200'), 'tail');
      m = applyPage(applyEvents(m, [{ type: 'turnStarted', turnId: turn, origin: 'user' }], vis), older, 'older');
      expect(m.entries.get('s1')).toMatchObject({ streaming: true, item: { text: '' } });
      m = trimToTail(applyEvents(m, [{ type: 'itemCompleted', item: msg('s1', 'the full answer', 2) }, ...after], vis));
      expect([m.entries.has('s1'), m.cursor]).toEqual([false, 'f:200']);
      m = applyPage(m, older, 'older');
      expect(m.order.indexOf('s1')).toBe(10);
      expect(m.entries.get('s1')).toMatchObject({ streaming: false, item: { text: 'the full answer', endedAt: 2 } });
    }
  });

  it('keeps such an end also when the later pages were dropped while browsing', () => {
    const items = (p: string, n: number) => Array.from({ length: n }, (_, i) => done(`${p}${i}`));
    const newest = page(1000, items('c', 300), 'f:1000');
    const older = page(100, [...items('a', 10), { type: 'itemStarted', item: msg('s1', '') }, ...items('b', 889)], null);
    let m = applyPage(applyPage(createThreadModel('t1'), newest, 'tail'), older, 'older');
    expect([m.hasNewer, m.entries.has('c0')]).toEqual([true, false]);
    m = applyEvents(m, [{ type: 'itemCompleted', item: msg('s1', 'the full answer', 2) }], vis);
    m = trimToTail(applyPage(m, page(999, [done('b888'), ...items('c', 300)], 'f:999'), 'newer'));
    expect([m.order[0], m.cursor]).toEqual(['c0', 'f:1000']);
    m = applyPage(m, older, 'older');
    expect(m.entries.get('s1')).toMatchObject({ streaming: false, item: { text: 'the full answer' } });
  });

  it('keeps the cursor of the page a trim cuts at', () => {
    let m = applyPage(createThreadModel('t1'), page(1000, Array.from({ length: 200 }, (_, i) => done(`c${i}`)), 'f:1000'), 'tail');
    m = applyPage(m, page(800, Array.from({ length: 200 }, (_, i) => done(`b${i}`)), 'f:800'), 'older');
    expect(m.cursor).toBe('f:800');
    m = trimToTail(m);
    expect([m.order[0], m.cursor]).toEqual(['b100', 'f:1000']);
  });

  it('appends nothing past a gap while browsing, keeps a pending approval, and joins the newest page again', () => {
    const items = (p: string, n: number) => Array.from({ length: n }, (_, i) => done(`${p}${i}`));
    let m = applyPage(createThreadModel('t1'), page(1000, items('n', 300), 'f:1000'), 'tail');
    m = applyPage(m, page(0, items('o', 700), null), 'older');
    expect([m.order.length, m.order.at(-1), m.hasNewer]).toEqual([900, 'n199', true]);
    m = applyEvents(m, [done('live'), { type: 'approval', request }], vis);
    expect(m.order.at(-1)).toBe('n199');
    expect(m.entries.get('approval:p1')).toMatchObject({ outcome: null });
    expect(trimToTail(m)).toBe(m);
    const newest = page(1150, [...items('n', 300).slice(150), done('live'), { type: 'approval', request }], 'f:1150');
    const joined = applyPage(m, newest, 'newer');
    expect([joined.order.length, joined.order.at(-3), joined.order.at(-2), joined.order.at(-1)]).toEqual([900, 'n299', 'live', 'approval:p1']);
    expect([joined.hasNewer, joined.hasOlder]).toEqual([false, true]);
    // A newest page that starts after the gap replaces the window: no hidden hole in the middle.
    const far = applyPage(m, page(2000, [done('z0'), done('z1')], 'f:2000'), 'newer');
    expect([far.order, far.hasNewer, far.hasOlder, far.cursor]).toEqual([['z0', 'z1'], false, true, 'f:2000']);
    expect(far.entries.get('approval:p1')).toMatchObject({ outcome: null });
  });

  it('keeps an open question for the user wherever it stands, until it is settled', () => {
    const items = (p: string, n: number) => Array.from({ length: n }, (_, i) => done(`${p}${i}`));
    const asked = (state: 'open' | 'answered'): ThreadEvent => ({
      type: state === 'open' ? 'itemStarted' : 'itemCompleted',
      item: { id: 'ask', turnId: turn, startedAt: 1, endedAt: state === 'open' ? null : 2, kind: 'question', questions: [{ id: '1', text: 'Which?' }], state },
    });
    // Alone on the newest page it says nothing about a running turn.
    expect(applyPage(createThreadModel('t1'), page(1, [asked('open')], null), 'tail').working).toBe(false);
    let m = applyEvents(applyPage(createThreadModel('t1'), page(1000, [asked('open'), ...items('n', 100)], 'f:1000'), 'tail'), items('l', 300), vis);
    m = trimToTail(m);
    expect([m.order.includes('ask'), pendingApprovalKeys(m)]).toEqual([false, ['ask']]);
    const settled = applyEvents(m, [asked('answered')], vis);
    expect([settled.entries.has('ask'), pendingApprovalKeys(settled)]).toEqual([false, []]);
    // Read back, it is what it became. After this trim that starts from the newest page, which has its end too.
    expect(settled.cursor).toBeNull();
    const back = applyPage(settled, page(1000, [asked('open'), ...items('n', 100), ...items('l', 300), asked('answered')], 'f:1000'), 'older');
    expect(back.entries.get('ask')).toMatchObject({ item: { state: 'answered' } });
    // An older page alone cannot tell that it was settled; the newest one would have had it.
    const old = applyPage(applyPage(createThreadModel('t1'), page(50, items('n', 3), 'f:50'), 'tail'), page(0, [asked('open'), done('o')], null), 'older');
    expect([old.entries.get('ask'), pendingApprovalKeys(old)]).toMatchObject([{ item: { state: 'closed' } }, []]);
  });

  it('takes what the newest page says of a question that was settled while the user read older messages', () => {
    const items = (p: string, n: number) => Array.from({ length: n }, (_, i) => done(`${p}${i}`));
    const ask: ThreadEvent = { type: 'itemStarted', item: { id: 'ask', turnId: turn, startedAt: 1, endedAt: null, kind: 'question', questions: [{ id: '1', text: 'Which?' }], state: 'open' } };
    let m = applyPage(createThreadModel('t1'), page(1000, items('n', 300), 'f:1000'), 'tail');
    m = applyEvents(applyPage(m, page(0, items('o', 700), null), 'older'), [ask], vis);
    expect([m.hasNewer, m.order.includes('ask'), pendingApprovalKeys(m)]).toEqual([true, false, ['ask']]);
    const newest = page(1150, items('n', 300).slice(150), 'f:1150');
    expect(pendingApprovalKeys(applyPage(m, newest, 'newer'))).toEqual([]);
    expect(pendingApprovalKeys(applyPage(m, { ...newest, events: [...newest.events, { seq: 1300, at: 1, event: ask }] }, 'newer'))).toEqual(['ask']);
  });

  it('leaves no hidden hole when the first dropped entry comes with the newest page only because it still runs', () => {
    const items = (p: string, from: number, to: number) => Array.from({ length: to - from }, (_, i) => done(`${p}${from + i}`));
    const live: ThreadEvent = { type: 'itemStarted', item: msg('live', 'so far') };
    let m = applyPage(createThreadModel('t1'), page(1000, [...items('h', 800, 900), live], 'f:1000'), 'tail');
    m = applyPage(m, page(0, items('h', 0, 800), null), 'older');
    expect([m.order.length, m.order.at(-1), m.hasNewer]).toEqual([900, 'h899', true]);
    // 500 items later the service puts the running one, with the seq of the event after it, in front of the last 200.
    const { events, ...rest } = page(1401, items('n', 300, 500), 'f:1401');
    const newest = { ...rest, events: [{ ...events[0], event: live }, ...events] };
    const far = applyPage(m, newest, 'newer');
    expect([far.order.slice(0, 2), far.order.length, far.hasNewer, far.hasOlder, far.cursor]).toEqual([['live', 'n300'], 201, false, true, 'f:1401']);
    // On a page that holds its real start it still joins.
    const near = applyPage(m, page(1100, [live, ...items('n', 0, 5)], 'f:1100'), 'newer');
    expect(near.order.slice(-7)).toEqual(['h899', 'live', 'n0', 'n1', 'n2', 'n3', 'n4']);
  });

  it('keeps the same model, rows and row versions when nothing they show changed', () => {
    const m = applyEvents(createThreadModel('t1'), [{ type: 'itemStarted', item: msg('a1', '') }, done('a0')], vis);
    expect(applyEvents(m, [{ type: 'limits', provider: 'claude', windows: [] }, { type: 'later' } as unknown as ThreadEvent], vis)).toBe(m);
    const queued = applyEvents(m, [{ type: 'queueChanged', items: [] }], vis);
    expect(queued.version).toBeGreaterThan(m.version);
    expect(rowsOf(queued)).toBe(rowsOf(m));
    const grown = applyEvents(m, [{ type: 'textDelta', itemId: 'a1', text: 'x' }], vis);
    expect(rowsOf(grown)[0].version).not.toBe(rowsOf(m)[0].version);
    expect(rowsOf(grown)[1].version).toBe(rowsOf(m)[1].version);
  });

  it('shows one notice for a crash the service also reports', () => {
    const key = 'Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.';
    const m = applyEvents(createThreadModel('t1'), [{ type: 'sessionEnded', reason: 'crashed' }, { type: 'notice', level: 'warning', key, params: {} }], vis);
    expect(m.order.map((k) => m.entries.get(k))).toMatchObject([{ kind: 'notice', id: m.order[0], level: 'error', key, params: {} }]);
  });

  it('has one row for a crash in the middle of a turn: the end of the turn', () => {
    const key = 'Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.';
    const ended = (kind: 'process-exited' | 'provider', message: string): ThreadEvent => ({ type: 'turnEnded', turnId: turn, status: { status: 'failed', kind, message }, durationMs: 1 });
    const crash: ThreadEvent[] = [{ type: 'sessionEnded', reason: 'crashed' }, { type: 'notice', level: 'warning', key, params: {} }];
    const kinds = (end: ThreadEvent) => {
      const m = applyEvents(createThreadModel('t1'), [{ type: 'turnStarted', turnId: turn, origin: 'user' }, end, ...crash], vis);
      return m.order.map((k) => m.entries.get(k)!.kind);
    };
    // The process may also go away while the message is being sent; then the turn ends with the words of the adapter.
    for (const message of [PROCESS_GONE, 'the connection is closed']) expect(kinds(ended('process-exited', message))).toEqual(['turnEnd']);
    expect(kinds(ended('provider', 'overloaded'))).toEqual(['turnEnd', 'notice']);
    // The words of the service.
    expect(readFileSync('src-tauri/crates/unimux-chat/src/actor.rs', 'utf8')).toContain(`"${PROCESS_GONE}"`);
  });

  it('knows a turn still runs when the newest page starts inside it', () => {
    const m = applyPage(createThreadModel('t1'), page(500, [{ type: 'userMessage', itemId: 't1:4:2', text: 'also', attachments: [] }, { type: 'itemStarted', item: msg('a1', '') }], 'f:500'), 'tail');
    expect(m.working).toBe(true);
    expect(m.entries.get('t1:4:2')).toMatchObject({ turnId: 't1:4', at: 500 });
  });

  it('shows an item whose end an overlapping older page brought before the stream did', () => {
    const at = (seq: number, id: string) => ({ seq, at: 1, event: { type: 'itemCompleted' as const, item: msg(id, id, 2) } });
    let m = applyPage(createThreadModel('t1'), { threadId: 't1', events: [at(1, 'a0')], cursor: 'f:0', hasOlder: false }, 'tail');
    m = trimToTail(applyEvents(m, Array.from({ length: 320 }, (_, i) => at(i + 2, `b${i}`).event), vis));
    expect(m).toMatchObject({ hasOlder: true, cursor: null });
    m = applyPage(m, { threadId: 't1', events: [at(320, 'b318'), at(321, 'b319'), at(322, 'late')], cursor: 'f:9', hasOlder: true }, 'older');
    expect(m.entries.has('late')).toBe(false);
    m = applyEvents(m, [at(322, 'late').event], vis);
    expect(m.order.at(-1)).toBe('late');
  });

  it('keeps the message whose session starts apart from the entries, until its turn begins or it goes somewhere else', () => {
    const message = { id: 'q1', text: 'hi', attachments: [], createdAt: 5 };
    const waits: ThreadEvent = { type: 'starting', message };
    const m = applyEvents(createThreadModel('t1'), [waits], vis);
    expect(m).toMatchObject({ starting: message, order: [], queue: [], working: false });
    // The message and the end of the wait may come in two frames.
    const begun = applyEvents(m, [{ type: 'turnStarted', turnId: turn, origin: 'user' }, { type: 'userMessage', itemId: 'u1', text: 'hi', attachments: [] }], vis);
    expect(begun).toMatchObject({ starting: null, order: ['u1'] });
    expect(applyEvents(m, [{ type: 'starting', message: null }], vis).starting).toBeNull();
    // A page tells what waits now.
    expect(applyPage(m, page(1, [], null), 'tail').starting).toBeNull();
    expect(applyPage(createThreadModel('t1'), page(1, [waits], null), 'tail').starting).toEqual(message);
  });
});
