import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertItem } from '../src/shared/alertBurst';
import { alertNotice, groupAlerts } from '../src/shared/alertBurst';
import { defaultAlerts, type AlertDecision, type AlertSettings } from '../src/shared/alerts';
import type { ChatThread, ChatWireBatch, ThreadsChange } from '../src/shared/chat';
import type { ThreadEvent } from '../src/shared/chatEvents';
import talk from './fixtures/agent-talk.json';
import { chatAlertOf, decideChatAlert, tellsDone } from '../src/shared/chatAlerts';
import { translate } from '../src/shared/i18n';

const now = new Date('2026-12-21T12:00:00');
const approval = (kind: string) => ({ type: 'approval', request: { requestId: 'r', kind, summary: '', details: null, options: [] } }) as never;
const ended = (turnId: string, status: object) => ({ type: 'turnEnded', turnId, status, durationMs: 4000 }) as never;

describe('chat alerts', () => {
  it('maps approvals, questions, finished and failed turns to the alert events', () => {
    expect(chatAlertOf(approval('command'))).toEqual({ event: 'attention', turnId: null });
    expect(chatAlertOf(approval('question'))?.event).toBe('attention');
    const asked = (state: string) => ({ type: 'itemStarted', item: { id: 'i', turnId: 't', startedAt: 1, endedAt: null, kind: 'question', questions: [], state } }) as never;
    expect([chatAlertOf(asked('open'))?.event, chatAlertOf(asked('answered'))]).toEqual(['attention', null]);
    expect(chatAlertOf(ended('t:1', { status: 'completed' }))).toEqual({ event: 'done', turnId: 't:1', tookMs: 4000 });
    expect(chatAlertOf(ended('t:compact:1', { status: 'completed' }))).toBeNull();
    expect(chatAlertOf(ended('t:2', { status: 'failed', kind: 'limit', message: 'x' }))).toEqual({ event: 'error', turnId: 't:2', errorCode: 'rate_limit' });
    expect(chatAlertOf(ended('t:3', { status: 'interrupted' }))).toBeNull();
    expect(chatAlertOf({ type: 'textDelta', itemId: 'i', text: 'x' } as never)).toBeNull();
  });
  it("respects each kind's settings", () => {
    const a = defaultAlerts();
    expect(decideChatAlert(a, { event: 'done', looking: false, duplicate: false, now })).toMatchObject({ event: 'done', notify: true, sound: { kind: 'preset', id: 'ding-dong' } });
    a.events.done = { notify: false, sound: { kind: 'off' } };
    expect(decideChatAlert(a, { event: 'done', looking: false, duplicate: false, now })).toMatchObject({ notify: false, sound: null, suppressed: 'disabled' });
    expect(decideChatAlert({ ...defaultAlerts(), enabled: false }, { event: 'attention', looking: false, duplicate: false, now }).suppressed).toBe('disabled');
    const quiet = { ...defaultAlerts(), quietHours: { enabled: true, start: '11:00', end: '13:00' } };
    expect(decideChatAlert(quiet, { event: 'error', looking: false, duplicate: false, now }).suppressed).toBe('quiet-hours');
  });
  it('never alerts for the thread the user is looking at', () => {
    const a = { ...defaultAlerts(), notifyWhenFocused: true };
    expect(decideChatAlert(a, { event: 'attention', looking: true, duplicate: false, now })).toMatchObject({ notify: false, sound: null, suppressed: 'focused' });
  });
  it('raises one finished alert per turn', () => {
    expect(decideChatAlert(defaultAlerts(), { event: 'done', looking: false, duplicate: true, now }).suppressed).toBe('duplicate');
  });
  it('keeps the notification when only the sound is throttled', () => {
    const decision = decideChatAlert(defaultAlerts(), { event: 'done', looking: false, duplicate: false, now, allowSound: () => false });
    expect(decision).toEqual({ event: 'done', notify: true, sound: null, suppressed: 'sound-throttled' });
  });
});

describe('notifications of chat threads', () => {
  const item = (threadId: string, extra: Partial<AlertItem> = {}): AlertItem => ({
    event: 'done', cellId: '', threadId, label: threadId, projectId: 'p1', projectName: 'Project X', tabId: '', tabName: '', ...extra,
  });
  const cell: AlertItem = { event: 'done', cellId: 'c1', label: 'Reviewer', projectId: 'p1', projectName: 'Project X', tabId: 't1', tabName: 'Main' };
  const names = (items: AlertItem[]) => groupAlerts(items).map((group) => group.map(({ event, label }) => `${event}:${label}`));

  it('names every thread of a burst, each one once', () => {
    expect(names([item('a'), cell, item('b'), item('a', { event: 'attention' })])).toEqual([['done:Reviewer', 'done:b'], ['attention:a']]);
  });
  it('focuses the first cell of a group that a thread leads', () => {
    const say = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('en', key, params);
    expect(alertNotice(say, [item('a'), cell, { ...cell, cellId: 'c2' }]).cellId).toBe('c1');
    expect(alertNotice(say, [item('a'), item('b')]).cellId).toBe('');
  });
  it('has the agent and the project as its title, then its question or the start of its answer', () => {
    const say = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('en', key, params);
    expect(alertNotice(say, [item('a')])).toEqual({ title: 'a · Project X', body: 'Done', cellId: '', threadId: 'a', event: 'done', cells: [], threads: ['a'] });
    const body = (extra: Partial<AlertItem>) => alertNotice(say, [item('a', extra)]).body;
    expect(body({ text: 'All 42 tests pass' })).toBe('All 42 tests pass');
    expect(body({ event: 'attention', text: 'Delete the old migrations?' })).toBe('Delete the old migrations?');
    // A command that waits for a yes does not read like an answer.
    expect(body({ event: 'attention', asks: 'permission', text: 'npm run build' })).toBe('Needs approval: npm run build');
    expect([body({ event: 'attention', asks: 'permission', text: '' }), body({ event: 'attention' })]).toEqual(['Needs approval', 'Has a question']);
    // What it said before it failed is not why.
    expect(body({ event: 'error', errorCode: 'rate_limit', text: 'All 42 tests pass' })).not.toContain('42');
    expect(alertNotice(say, [item('a'), item('b')])).toMatchObject({ cellId: '', threadId: 'a' });
    expect(alertNotice(say, [item('a'), cell])).not.toHaveProperty('threadId');
  });
});

describe('a burst of chats', () => {
  const pl = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('pl', key, params);
  const chat = (threadId: string, label: string, title: string, event: AlertItem['event'] = 'done'): AlertItem => ({ event, cellId: '', threadId, label, title, projectId: 'p1', projectName: 'sklep', tabId: '', tabName: '' });
  it('names those of one agent by their titles, and the others by their agent', () => {
    expect(alertNotice(pl, [chat('a', 'Claude Code', 'Koszyk'), chat('b', 'Claude Code', 'Cennik'), chat('c', 'Codex', 'Opis')])).toMatchObject({ title: 'sklep', body: 'Gotowe (3): Koszyk, Cennik, Codex' });
    expect(alertNotice(pl, [chat('a', 'Claude Code', ''), chat('b', 'Claude Code', '')]).body).toBe('Gotowe (2): Claude Code (2)');
  });
  it('says it in the words of the states', () => {
    const body = (event: AlertItem['event']) => alertNotice(pl, [chat('a', 'A', 'x', event), chat('b', 'B', 'y', event)]).body;
    expect([body('attention'), body('error')]).toEqual(['Potrzebują Cię (2): A, B', 'Błąd (2): A, B']);
  });
});

describe('who tells that an answer is ready', () => {
  it.each<[string, Partial<ChatThread>, boolean]>([
    ['a chat of the user', {}, true],
    ['the lead of a group', { channelId: 'c' }, true],
    ['a member of a group', { channelId: 'c', automation: true } as never, false],
    ['a helper', { spawn: { by: 'x' } } as never, false],
    ['a routine', { automation: true } as never, false],
    ['a helper the user wrote to', { spawn: { by: 'x' }, userWrote: true } as never, true],
  ])('%s: %#', (_, thread, tells) => expect(tellsDone(thread)).toBe(tells));
});

describe('the alerts of the chat stream', () => {
  // The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the imports.
  const src = '../src/renderer/src/';
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  const raised = vi.fn<(item: AlertItem, decision: AlertDecision) => void>();
  const refreshed = vi.fn<(projectId: string, worktree?: string) => void>();
  const port: { onmessage?: (e: { data: ChatWireBatch }) => void } = {};
  const app = { focused: false, chatInFront: true, visibleThreadId: 'a' as string | null, alerts: defaultAlerts() as AlertSettings, agents: {} as Record<string, object> };
  const thread = (id: string, more: Partial<ChatThread> = {}) => ({
    id, title: id, projectId: 'p1', agentRef: 'unimux:tester', status: 'idle', asks: { kind: 'question', text: 'Which branch?', since: 1 }, lastMessage: { from: 'agent', text: 'All green', at: 1 }, ...more,
  }) as ChatThread;
  const list = vi.fn(async () => [thread('a'), thread('helper', { spawn: { by: 'a' } as never }), thread('lead', { channelId: 'g' }), thread('member', { channelId: 'g', agentRef: 'unimux:bob' })]);
  const agentFiles = vi.fn(async (): Promise<object[]> => []);
  const done = (turnId: string): ThreadEvent => ({ type: 'turnEnded', turnId, status: { status: 'completed' }, durationMs: 4000 });
  let seq = 0;
  const stream = (threadId: string, ...events: ThreadEvent[]) => port.onmessage?.({ data: { seq: ++seq, threads: [{ threadId, events }] } });

  beforeAll(async () => {
    vi.stubGlobal('document', { hasFocus: () => app.focused });
    vi.stubGlobal('window', { mc: { on: (_event: string, _fn: (change: ThreadsChange) => void) => () => {}, chat: { list }, catalog: { list: agentFiles } } });
    // No frame is ever drawn, as in a minimized window.
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.doMock('../src/renderer/src/alerts', () => ({ raiseAgentAlert: raised }));
    vi.doMock('../src/renderer/src/agent/chatPort', () => ({ takeChatPort: async () => port }));
    vi.doMock('../src/renderer/src/agent/agentUi', () => ({
      isThreadInFront: (id: string) => app.chatInFront && id === app.visibleThreadId,
    }));
    vi.doMock('../src/renderer/src/store', () => ({
      getS: () => ({ projects: [{ id: 'p1', name: 'Project X' }], settings: { alerts: app.alerts, agentMode: { agents: app.agents } } }),
    }));
    vi.doMock('../src/renderer/src/turnRefresh', () => ({ noteThreadTurnEnd: refreshed }));
    vi.doMock('../src/renderer/src/i18n', () => ({ tr: (key: string) => key }));
    const { installChatAlerts } = await load('agent/chatAlertHook');
    (await load('agent/agentDirectory')).rememberLooks([{ agentRef: 'unimux:tester', name: 'tester', face: 'cat', color: '#888' }, { agentRef: 'unimux:bob', name: 'bob', face: 'cat', color: '#888' }]);
    await Promise.all([installChatAlerts(), installChatAlerts()]);
  });
  beforeEach(() => {
    raised.mockClear();
    refreshed.mockClear();
    Object.assign(app, { focused: false, chatInFront: true, visibleThreadId: 'a' });
  });
  afterEach(() => { app.alerts = defaultAlerts(); app.agents = {}; });

  it('raises a finished turn once, before any frame is drawn', () => {
    stream('a', done('a:1'));
    stream('a', done('a:1'));
    expect(raised.mock.calls).toEqual([[
      {
        event: 'done', cellId: '', threadId: 'a', label: 'tester', projectId: 'p1', projectName: 'Project X', tabId: '', tabName: '',
        errorCode: undefined, took: 4000, text: 'All green', title: 'a', asks: undefined,
      },
      expect.objectContaining({ event: 'done', notify: true }),
    ]]);
  });
  it('says nothing of an agent or a group the user wants to hear nothing of', async () => {
    const { setChannels } = await load('agent/channelIndex');
    const heard = () => raised.mock.calls.splice(0).map(([item]) => item.threadId);
    const question = (id: string): ThreadEvent => ({ type: 'itemStarted', item: { id, turnId: 't', startedAt: 1, endedAt: null, kind: 'question', questions: [], state: 'open' } }) as never;
    app.agents = { 'unimux:tester': { isQuiet: true } };
    stream('a', done('a:60'), question('q60'));
    expect(heard()).toEqual([]);
    // The conversation of a group goes by its own switch, not by the one of its lead; the work of a member goes by both.
    setChannels(() => [{ id: 'g', leadAgentRef: 'unimux:tester', memberAgentRefs: ['unimux:bob'] }]);
    stream('lead', question('q61'));
    expect(heard()).toEqual(['lead']);
    app.agents = { 'channel:g': { isQuiet: true } };
    stream('lead', question('q62'));
    stream('member', question('q63'));
    stream('a', done('a:61'));
    expect(heard()).toEqual(['a']);
    app.agents = { 'unimux:bob': { isQuiet: true } };
    stream('member', question('q64'));
    expect(heard()).toEqual([]);
    setChannels(() => []);
  });
  it('makes no sound for an answer that is read aloud, but says that it is there', async () => {
    const { useVoice } = await load('agent/voice/voiceState');
    const decided = () => raised.mock.calls.splice(0).map(([, { event, notify, sound }]) => [event, notify, sound !== null]);
    // Sounds that follow each other closely are left out for another reason.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    useVoice.setState({ talk: 'another' });
    stream('a', done('a:50'));
    expect(decided()).toEqual([['done', true, true]]);
    useVoice.setState({ talk: 'a' });
    vi.setSystemTime(Date.now() + 60_000);
    stream('a', done('a:51'));
    useVoice.setState({ talk: null });
    vi.useRealTimers();
    expect(decided()).toEqual([['done', true, false]]);
  });
  it('says nothing of an answer that goes back to another agent, unless the user wrote into its turn', () => {
    const asked: ThreadEvent = { type: 'userMessage', itemId: 'u', text: talk.message, attachments: [] };
    const heard = () => raised.mock.calls.splice(0).map(([item]) => item.event);
    stream('a', asked, done('a:30'));
    stream('a', done('a:31'));
    expect(heard()).toEqual(['done']);
    stream('a', asked, { ...asked, text: 'Light blue, please' }, done('a:32'));
    // The answers themselves are for the user again.
    stream('a', { ...asked, text: talk.answers }, done('a:33'));
    stream('a', asked, { type: 'turnEnded', turnId: 'a:34', status: { status: 'failed', kind: 'provider', message: 'x' }, durationMs: 1 } as never);
    expect(heard()).toEqual(['done', 'done', 'error']);
  });
  it('says nothing of a turn that ended to wait for other agents', () => {
    const summary = JSON.stringify({ sent: true, threadId: '9f988b78-cee9-4a21-8b79-e5b26388a4e6', agentRef: 'unimux:bob' });
    const sent = { type: 'itemCompleted', item: { id: 's', turnId: 'a:40', startedAt: 1, endedAt: 2, kind: 'toolCall', server: 'unimux', name: 'agents', isError: false, resultSummary: summary } } as never;
    stream('a', sent, done('a:40'));
    expect(raised).not.toHaveBeenCalled();
    stream('a', done('a:41'));
    expect(raised.mock.calls.map(([item]) => item.event)).toEqual(['done']);
  });
  it('tells of a question the agent leaves open, but not again of one whose request ran out', () => {
    const question = { type: 'itemStarted', item: { id: 'q', turnId: 't', startedAt: 1, endedAt: null, kind: 'question', questions: [], state: 'open' } } as never;
    stream('a', question);
    expect(raised.mock.calls.map(([item]) => [item.event, item.text, item.asks])).toEqual([['attention', 'Which branch?', 'question']]);
    raised.mockClear();
    stream('a', { type: 'approvalDone', requestId: 'r', decision: { optionId: 'deny', kind: 'deny', by: 'timeout' } } as never, question);
    expect(raised).not.toHaveBeenCalled();
  });
  it('says once that the agent needs the user when its turn ends after the question', () => {
    const question = (id: string, turnId: string, state = 'open') => ({ id, turnId, startedAt: 1, endedAt: null, kind: 'question', questions: [], state });
    const asks = (id: string, turnId: string) => ({ type: 'itemStarted', item: question(id, turnId) }) as never;
    const heard = () => raised.mock.calls.splice(0).map(([item]) => item.event);
    stream('a', asks('q1', 'a:20'), done('a:20'));
    expect(heard()).toEqual(['attention']);
    // The agent writes a closing sentence first.
    stream('a', asks('q2', 'a:21'));
    stream('a', { type: 'textDelta', itemId: 'i', text: 'x' } as never);
    stream('a', done('a:21'));
    expect(heard()).toEqual(['attention']);
    // A later turn finishes as ever, and so does one whose question was answered meanwhile.
    stream('a', done('a:22'), asks('q3', 'a:23'));
    stream('a', { type: 'itemCompleted', item: question('q3', 'a:23', 'answered') } as never, done('a:23'));
    expect(heard()).toEqual(['done', 'attention', 'done']);
    // Who wants no alert for questions still hears of the end.
    app.alerts.events.attention = { notify: false, sound: { kind: 'off' } };
    stream('a', asks('q4', 'a:24'), done('a:24'));
    expect(heard()).toEqual(['done']);
  });
  it('says that a turn finished when its question alerted nobody, or long ago', () => {
    const asks = (id: string, turnId: string) => ({ type: 'itemStarted', item: { id, turnId, startedAt: 1, endedAt: null, kind: 'question', questions: [], state: 'open' } }) as never;
    const heard = () => raised.mock.calls.splice(0).map(([item]) => item.event);
    const clock = vi.spyOn(Date, 'now');
    try {
      // Seen on the screen: no alert. The user then goes to another app.
      clock.mockReturnValue(1_000_000);
      app.focused = true;
      stream('a', asks('q5', 'a:30'));
      expect(heard()).toEqual([]);
      app.focused = false;
      stream('a', done('a:30'));
      expect(heard()).toEqual(['done']);
      // The agent works on for ten minutes without the answer.
      stream('a', asks('q6', 'a:31'));
      clock.mockReturnValue(1_000_000 + 600_000);
      stream('a', done('a:31'));
      expect(heard()).toEqual(['attention', 'done']);
      // An end that was held back stays so when the stream repeats it later.
      stream('a', asks('q7', 'a:32'), done('a:32'));
      clock.mockReturnValue(1_000_000 + 1_200_000);
      stream('a', done('a:32'));
      expect(heard()).toEqual(['attention']);
      // A request that ends unanswered leaves its question open: the alert of the request counts.
      const closed = { type: 'approvalDone', requestId: 'r', decision: { optionId: 'deny', kind: 'deny', by: 'closed' } } as never;
      stream('a', approval('question'));
      clock.mockReturnValue(1_000_000 + 1_210_000);
      stream('a', closed, asks('q8', 'a:33'), done('a:33'));
      expect(heard()).toEqual(['attention']);
      stream('a', approval('question'));
      clock.mockReturnValue(1_000_000 + 3_000_000);
      stream('a', closed, asks('q9', 'a:34'), done('a:34'));
      expect(heard()).toEqual(['attention', 'done']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('is silent only while the thread itself is in front of the user', () => {
    const notified = () => raised.mock.calls.splice(0).length > 0;
    app.focused = true;
    stream('a', approval('command'));
    expect(notified()).toBe(false);
    app.chatInFront = false; // Settings, a file, CLI mode or the panel of the chat covers it
    stream('a', approval('command'));
    expect(notified()).toBe(true);
    Object.assign(app, { chatInFront: true, visibleThreadId: 'b' });
    stream('a', approval('command'));
    expect(notified()).toBe(true);
  });
  it('is silent for the thread the user reads in the small chat on the desktop, and only for that one', async () => {
    const { noteThreadOnDesk } = await load('agent/threadIndex');
    const notified = () => raised.mock.calls.splice(0).length > 0;
    noteThreadOnDesk('a');
    stream('a', approval('command'));
    expect(notified()).toBe(false);
    stream('helper', approval('command'));
    expect(notified()).toBe(true);
    noteThreadOnDesk(null);
    stream('a', approval('command'));
    expect(notified()).toBe(true);
  });
  it('asks for a thread the index does not know yet', async () => {
    const fresh = [thread('new', { asks: undefined, lastMessage: undefined })];
    // The folder of the thread asks for it too.
    list.mockResolvedValueOnce(fresh).mockResolvedValueOnce(fresh);
    stream('new', done('new:1'));
    // The words of its answer may still come: it does not wait for them long.
    await vi.waitFor(() => expect(raised).toHaveBeenCalledTimes(1), 2000);
    expect(raised.mock.calls[0][0]).toMatchObject({ threadId: 'new', label: 'tester', text: undefined });
  });
  it('reads the name of an own agent that nothing in CLI mode has read, and does not wait for it long', async () => {
    const own = (id: string, name: string) => [thread(id, { agentRef: `unimux:${name}` })];
    list.mockResolvedValueOnce(own('cli', 'recenzent-kodu')).mockResolvedValueOnce(own('cli', 'recenzent-kodu'));
    agentFiles.mockResolvedValueOnce([{
      agentRef: 'unimux:recenzent-kodu', scope: 'unimux', projectId: null, path: null, hash: '', readByClaude: false, problems: [], editable: true,
      def: { name: 'recenzent-kodu', description: '', color: null, unimux: { provider: null, displayName: 'Recenzent kodu' } },
    }]);
    stream('cli', approval('command'));
    await vi.waitFor(() => expect(raised).toHaveBeenCalledTimes(1), 2000);
    expect(raised.mock.calls[0][0].label).toBe('Recenzent kodu');
    raised.mockClear();
    list.mockResolvedValueOnce(own('slow', 'inny')).mockResolvedValueOnce(own('slow', 'inny'));
    agentFiles.mockImplementationOnce(() => new Promise(() => undefined));
    stream('slow', approval('command'));
    await vi.waitFor(() => expect(raised).toHaveBeenCalledTimes(1), 2000);
    expect(raised.mock.calls[0][0].label).toBe('inny');
  });
  it('says nothing of the answer of a helper, but of its question and its failure', () => {
    stream('helper', done('h:1'));
    expect(raised).not.toHaveBeenCalled();
    stream('helper', approval('command'));
    stream('helper', ended('h:2', { status: 'failed', kind: 'limit', message: 'x' }));
    expect(raised.mock.calls.map(([item]) => item.event)).toEqual(['attention', 'error']);
  });
  it('has the folder of the thread read again when its agent stops, also when nothing alerts', async () => {
    app.focused = true;
    stream('a', { type: 'textDelta', itemId: 'i', text: 'x' } as never);
    stream('a', ended('a:9', { status: 'interrupted' }));
    await vi.waitFor(() => expect(refreshed.mock.calls).toEqual([['p1', undefined]]));
    const own = [{ ...thread('own'), worktree: { path: 'C:/p-wt-chat-1', branch: 'mc/chat-1' } }];
    // The alert asks for the thread too.
    list.mockResolvedValueOnce(own).mockResolvedValueOnce(own);
    stream('own', approval('command'));
    await vi.waitFor(() => expect(refreshed.mock.lastCall).toEqual(['p1', 'C:/p-wt-chat-1']));
    expect(refreshed).toHaveBeenCalledTimes(2);
  });
});
