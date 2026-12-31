// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentRefSlug, agentStatus, builtinAgents, closeThreadTab, openThreadTab, setCatalogAgents,
} from '../src/renderer/src/agent/agentDirectory';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const t = (id: string, o: Partial<Record<string, unknown>> = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o }) as any;
const agent = (name: string, o: object = {}) => ({ agentRef: `project:p:${name.toLowerCase()}`, name, provider: 'claude', color: '#dda68c', face: 'cat' as const, builtin: false, ready: true, scope: 'unimux' as const, ...o });

describe('agent directory', () => {
  it('lists one built-in agent per enabled provider with an agent transport', () => {
    const views = [
      { id: 'claude', enabled: true, agentReady: true }, { id: 'codex', enabled: false, agentReady: false },
      { id: 'opencode', enabled: true, agentReady: false },
    ] as any;
    expect(builtinAgents(views).map((a) => [a.agentRef, a.ready])).toEqual([['builtin:claude', true], ['builtin:opencode', false]]);
    expect(agentRefSlug('project:abc:reviewer')).toBe('project-abc-reviewer');
  });
  it('rates an agent by its most urgent thread', () => {
    expect(agentStatus([t('a', { status: 'working' }), t('b', { needsYou: true })])).toBe('needsYou');
    expect(agentStatus([t('a', { status: 'error' }), t('b', { status: 'resuming' })])).toBe('working');
    expect(agentStatus([t('a', { status: 'error' })])).toBe('error');
    expect(agentStatus([t('a', { status: 'stopped' })])).toBe('idle');
    expect(agentStatus([t('a', { status: 'stopped', unseenFailure: 'process-exited' })])).toBe('error');
    expect(agentStatus([])).toBe('idle');
  });
  it('keeps at most 20 tabs and never drops the active one', () => {
    const open = Array.from({ length: 20 }, (_, i) => `t${i}`);
    expect(openThreadTab(open, 'new', 't0')).toEqual(['t0', ...open.slice(2), 'new']);
    expect(openThreadTab(open, 't5', null)).toEqual(open);
    // The one left longest ago goes, not the one opened first; before it one that was never looked at.
    const shown = ['t0', ...open.slice(3).reverse(), 't2', 't1'];
    expect(openThreadTab(open, 'new', 't0', shown)).toEqual([...open.filter((t) => t !== 't1'), 'new']);
    expect(openThreadTab(open, 'new', 't0', shown.filter((t) => t !== 't9'))).not.toContain('t9');
    expect(closeThreadTab(['a', 'b'], 'a')).toEqual(['b']);
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let store: any; let ui: any; let files: any; let split: any; let Main: any; let List: any; let ChatTab: any; let MenuHost: any; let openAgentDraft: any; let RightPanel: any;
let mounted: Mounted;
const listeners: Record<string, Array<(change: any) => void>> = {};
const start = vi.fn(); const visible = vi.fn(); const read = vi.fn(); const send = vi.fn(); const list = vi.fn(async () => [] as object[]); const rename = vi.fn(); const archive = vi.fn();
let providerRows: object[] = [];

const view = (id: string, displayName: string, o: object = {}) => ({ id, displayName, status: 'connected', enabled: true, signedIn: true, agentReady: true, runningSessions: 0, updatable: true, ...o });
const emit = (channel: string, ...args: any[]) => act(async () => { for (const cb of listeners[channel] ?? []) (cb as any)(...args); });
const upsert = (...threads: object[]) => emit('chat:threads', { upserts: threads, removed: [] });

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: (change: unknown) => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      chat: { start, visible, read, send, list, rename, archive, models: async () => ({ source: 'none', models: [] }) },
      providers: { list: async () => providerRows, secretNames: async () => [] },
      ledger: { costs: async () => ({}), report: async () => ({ toDay: '', series: [], totals: { tokens: 0 } }) },
      routines: { list: async () => [] },
      catalog: { list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  ui = await load('agent/agentUi');
  files = await load('files');
  split = await load('splitView');
  ({ AgentMain: Main } = await load('agent/AgentMain'));
  ({ AgentList: List } = await load('agent/AgentList'));
  ({ ChatTab } = await load('shell/ChatTab'));
  ({ ContextMenuHost: MenuHost } = await load('ui/ContextMenu'));
  ({ RightPanel } = await load('shell/RightPanel'));
  ({ openAgentDraft } = await load('agent/agentDraft'));
  await (await load('features')).loadFeatures();
});

beforeEach(async () => {
  for (const f of [start, visible, send]) f.mockReset();
  rename.mockReset().mockResolvedValue({ ok: true });
  archive.mockReset();
  send.mockResolvedValue({ ok: true });
  read.mockReset().mockImplementation(async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }));
  providerRows = [view('claude', 'Claude'), view('codex', 'Codex', { agentReady: false, signedIn: false })];
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null, composerSeed: null });
  store.setUi({ settingsActive: false });
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en', agentModeNoticeSeen: true, appMode: 'agent', stripScope: 'all', agentMode: undefined },
    projects: ['p', 'q'].map((id) => ({ ...s.projects[0], id, name: id.toUpperCase(), path: `C:\\${id}`, tabs: [], activeTabId: null, archive: [] })),
    activeProjectId: 'p',
  }));
  mounted = await mount(React.createElement('div', null, React.createElement(ChatTab), React.createElement(List), React.createElement(Main), React.createElement(RightPanel), React.createElement(MenuHost)));
});
afterEach(async () => {
  await mounted.unmount();
  await emit('chat:threads', { upserts: [], removed: known.splice(0) });
  setCatalogAgents([]);
});

const known: string[] = [];
const have = async (...threads: any[]) => { known.push(...threads.map((x) => x.id)); await upsert(...threads); };
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const items = (prefix: string) => [...document.querySelectorAll(`[data-testid^="${prefix}"]`)].map((el) => el.getAttribute('data-testid')!).filter((id) => !id.endsWith('-plus')).map((id) => id.slice(prefix.length));
const labels = (el: Element) => [...el.querySelectorAll('[role="img"]')].map((x) => [x.getAttribute('aria-label'), x.getAttribute('title')]);
const openTabs = () => store.getS().settings.agentMode?.openThreads ?? [];

describe('agent list', () => {
  it('shows the face, the name and the job of the agents of the user, and of the others only those with a chat', async () => {
    await act(async () => setCatalogAgents([agent('Reviewer', { provider: 'codex', face: 'owl', job: 'Reads changes' }), agent('Theirs', { scope: 'project' })]));
    expect(items('agent-item-')).toEqual(['project-p-reviewer']);
    const row = q('agent-item-project-p-reviewer');
    expect([row.textContent, row.getAttribute('aria-label')]).toEqual(['ReviewerReads changes', 'Reviewer, Reads changes']);
    expect(row.querySelector('[data-agent-icon]')).toMatchObject({ dataset: { agentIcon: 'owl', mood: 'idle' } });
    // The mark of the provider needs a larger face.
    expect(q('agent-list').querySelector('[data-provider-icon]')).toBeNull();
    expect(row.querySelector('[title]')?.getAttribute('title')).toBe('Reviewer\nreviewer\nReads changes\nOwn agent, runs on Codex\nSaved in unimux');
    await have(t('a', { agentRef: 'builtin:codex', provider: 'codex' }), t('b', { agentRef: 'project:p:theirs', createdAt: 2, updatedAt: 2 }));
    expect(items('agent-item-')).toEqual(['project-p-theirs', 'builtin-codex', 'project-p-reviewer']);
    expect(await axeViolations(q('agent-list'))).toEqual([]);
  });

  it('greets with the agent in an empty chat, and a right click puts an example into the message without sending it', async () => {
    const own = agent('Reviewer', { face: 'owl', job: 'Reads <b>changes</b>', starters: ['Check my changes', 'Check the last commit'] });
    await act(async () => setCatalogAgents([own, agent('Plain', { scope: 'project' }), agent('Mine', { agentRef: 'unimux:mine', scope: 'unimux' })]));
    await click(q('agent-item-project-p-reviewer'));
    expect(q('chat-welcome').querySelector('h3')!.textContent).toBe('Hi, I’m Reviewer.');
    expect(q('chat-welcome').textContent).toContain('Reads <b>changes</b>');
    expect(await axeViolations(q('chat-welcome'))).toEqual([]);
    const field = () => document.querySelector('[data-testid="chat-composer"]') as HTMLTextAreaElement;
    const fill = (i: number) => act(async () => { q(`chat-starter-${i}`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await fill(0);
    expect(field().value).toBe('Check my changes');
    // Another example takes its place, but nothing the user wrote is lost.
    await fill(1);
    expect(field().value).toBe('Check the last commit');
    await typeInto(field(), 'Be quick.');
    await click(q('chat-starter-0'));
    expect(field().value).toBe('Be quick.\n\nCheck my changes');
    expect([start.mock.calls.length, send.mock.calls.length]).toEqual([0, 0]);

    const examples = () => [...q('chat-welcome').querySelectorAll('.ui-choice__label')].map((b) => b.textContent);
    const every = ['Check my changes and point out mistakes', 'Show me around this project'];
    const look = 'Look around and suggest first tasks';
    // Only one that can change its own file offers to be set up in a talk.
    await act(async () => { ui.openDraft('project:p:plain'); });
    expect(examples()).toEqual([...every, look]);
    await click(q('agent-item-unimux-mine'));
    expect(examples()).toEqual([...every, 'Let’s settle how you should work', look]);
    await act(async () => { ui.openDraft('builtin:claude'); });
    expect(examples()).toEqual([...every, look]);
  });

  it('sends an example with one click, which stands in the chat at once; what was written before stays', async () => {
    let answer = (_: object) => {};
    start.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await act(async () => { ui.openDraft('builtin:claude'); });
    // The second click of a double click, and one more, do nothing.
    const row = q('chat-starter-0');
    await click(row);
    await click(row);
    expect(start.mock.calls.map(([r]) => r.initialMessage.text)).toEqual(['Check my changes and point out mistakes']);
    expect([q('chat-welcome'), q('chat-first-message').textContent]).toEqual([null, 'Check my changes and point out mistakes']);
    expect(document.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"]')!.readOnly).toBe(true);

    await act(async () => { ui.openDraft('builtin:codex'); });
    await typeInto(document.querySelector('[data-testid="chat-composer"]')!, 'Only here.');
    await click(q('chat-starter-0'));
    expect(start).toHaveBeenCalledTimes(1);
    expect(document.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"]')!.value).toBe('Only here.\n\nCheck my changes and point out mistakes');
    await typeInto(document.querySelector('[data-testid="chat-composer"]')!, '');
    await act(async () => answer({ ok: false, code: 'failed' }));
    await act(async () => { ui.openDraft('builtin:claude'); });
    await typeInto(document.querySelector('[data-testid="chat-composer"]')!, '');
  });

  it('replaces only an example it put there, never the end of a sentence of the user', async () => {
    const { withStarter } = await import(/* @vite-ignore */ `${src}ui/ExampleList`);
    const starters = ['Run tests', 'Fix it.\n\nRun tests', 'Check'];
    expect(withStarter('Before you commit, Run tests', 'Check', starters)).toBe('Before you commit, Run tests\n\nCheck');
    expect(withStarter('Run tests ', 'Check', starters)).toBe('Check');
    expect(withStarter('Be quick.\n\nRun tests', 'Check', starters)).toBe('Be quick.\n\nCheck');
    // The longest one that fits is the one that was put there.
    expect(withStarter('Be quick.\n\nFix it.\n\nRun tests', 'Check', starters)).toBe('Be quick.\n\nCheck');
  });

  it('greets in a thread in which nothing was said yet, once its messages were read', async () => {
    await act(async () => setCatalogAgents([agent('Lead', { job: 'Splits the work', starters: ['Plan the release'] })]));
    let answer!: (page: object) => void;
    read.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await have(t('empty', { agentRef: 'project:p:lead' }));
    await act(async () => { ui.openThread('empty'); });
    expect(q('chat-welcome')).toBeNull();
    await act(async () => answer({ ok: true, page: { threadId: 'empty', events: [], cursor: null, hasOlder: false, wireSeq: 0 } }));
    expect(q('chat-welcome').textContent).toContain('Hi, I’m Lead.Splits the work');
    expect(await axeViolations(q('agent-main'))).toEqual([]);
    await click(q('chat-starter-0'));
    expect(send).toHaveBeenCalledWith('empty', { text: 'Plan the release', attachments: [] }, 'steer');
    const { chatWire } = await import(/* @vite-ignore */ `${src}agent/wire`);
    chatWire().push({ seq: 1, threads: [{ threadId: 'empty', events: [{ type: 'userMessage', itemId: 'u1', text: 'hi', attachments: [] }] }] });
    await vi.waitFor(async () => { await act(async () => undefined); expect(q('chat-welcome')).toBeNull(); });
    // In one that an agent, an automation or a group made the user did not come to begin something.
    for (const [i, by] of [{ spawn: { by: 'thread', parentThreadId: 'empty', depth: 1 } }, { automation: { kind: 'routine', id: 'r' } }, { channelId: 'c' }].entries()) {
      await have(t(`made-${i}`, { agentRef: 'project:p:lead', ...by }));
      await act(async () => { ui.openThread(`made-${i}`); });
      expect([q('chat-welcome').querySelector('h3')!.textContent, q('chat-first-steps')]).toEqual(['Lead', null]);
    }
    // An archived one takes no message.
    await have(t('old', { agentRef: 'project:p:lead', archived: true }));
    await act(async () => { ui.openThread('old'); });
    expect(q('chat-welcome')).toBeNull();
  });

  it('tells agents of one name apart by their files, also from a built-in one', async () => {
    await act(async () => setCatalogAgents([
      agent('Reviewer', { agentRef: 'unimux:rev-fast' }), agent('Reviewer', { agentRef: 'unimux:rev-slow' }),
      agent('claude', { agentRef: 'user:mine', scope: 'user' }), agent('Tester', { agentRef: 'user:tester', scope: 'user' }),
    ]));
    await have(t('a', { agentRef: 'user:mine' }), t('b', { agentRef: 'user:tester' }));
    const marks = (slug: string) => q(`agent-item-${slug}`).querySelector('.list-row__mark')?.textContent;
    expect(['unimux-rev-fast', 'unimux-rev-slow', 'user-mine', 'user-tester'].map(marks)).toEqual([' rev-fast, unimux', ' rev-slow, unimux', ' mine, For me', undefined]);
    expect(q('agent-item-unimux-rev-fast').getAttribute('aria-label')).toBe('Reviewer, rev-fast, unimux');
    expect(await axeViolations(q('agent-list'))).toEqual([]);
  });

  it.each([
    ['a provider that is not ready', 'notReady', '--text-muted'],
    ['an agent file that cannot be used', 'broken', '--status-danger'],
  ])('gives %s a mark of another colour and shape than work', async (_, status, colour) => {
    const css = readFileSync('src/renderer/src/agent/agentList.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, selector]) => selector!.trim() === `.agent-mark--${status}` || selector!.trim() === '.agent-mark::before').map(([, , body]) => body!).join(' ');
    expect(rules).toContain(`color: var(${colour})`);
    expect(rules).toContain('background: transparent');
    // The yellow of the tokens is work.
    expect(rules).not.toMatch(/--status-(working|warning)/);
  });

  it('has one mark on the rows under an agent, and says it in words', async () => {
    await have(t('quiet'), t('side', { updatedAt: 2, unread: 3, lastMessage: { from: 'agent', text: 'Ready', at: 2 } }), t('busy', { updatedAt: 3, status: 'working' }), t('bad', { updatedAt: 4, status: 'error', unseenFailure: 'process-exited' }));
    await press(q('agent-item-builtin-claude'), 'ArrowRight');
    const states = (id: string) => [...q(`thread-item-${id}`).querySelectorAll('[data-state]')].map((x) => x.getAttribute('data-state'));
    expect(['quiet', 'side', 'busy', 'bad'].map(states)).toEqual([[], [], ['working'], ['error']]);
    expect(q('thread-item-side').getAttribute('aria-label')).toMatch(/^side, Unread: 3, /);
    expect(q('thread-item-busy').getAttribute('aria-label')).toMatch(/^busy, Working, /);
    expect(await axeViolations(q('agent-list'))).toEqual([]);
  });

  it('goes back from an empty thread to the main chat of the agent, which has no row but that of the agent', async () => {
    await have(t('kept', { isMain: true }));
    await click(q('agent-item-builtin-claude'));
    await act(async () => { ui.openDraft('builtin:claude'); });
    expect(items('thread-item-')).toEqual([]);
    await click(q('agent-item-builtin-claude'));
    expect([ui.useAgentUi.getState().visibleThreadId, ui.useAgentUi.getState().draft]).toEqual(['kept', null]);
    // A newer thread takes neither the click nor the row; it stands behind one row until it has news.
    await have(t('second', { createdAt: 2, updatedAt: 2 }));
    await click(q('agent-item-builtin-claude'));
    expect([ui.useAgentUi.getState().visibleThreadId, items('thread-item-'), q('thread-older-toggle').textContent]).toEqual(['kept', [], 'Threads (1)']);
    await have(t('second', { createdAt: 2, updatedAt: 2, unread: 1 }));
    expect([items('thread-item-'), q('thread-older-toggle')]).toEqual([['second'], null]);
  });

  it('renames a thread in its row from its menu, without opening it', async () => {
    await have(t('Prices'), t('Docs', { createdAt: 2 }));
    await press(q('agent-item-builtin-claude'), 'ArrowRight');
    const open = async () => {
      await act(async () => { q('thread-item-Docs').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
      await click(q('thread-menu-rename'));
      return q('thread-rename-field') as HTMLInputElement;
    };
    let field = await open();
    expect([field.value, document.activeElement === field]).toEqual(['Docs', true]);
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await click(field);
    await typeInto(field, 'x');
    await press(field, 'Escape');
    expect([q('thread-rename-field'), document.activeElement === q('thread-item-Docs'), rename.mock.calls.length]).toEqual([null, true, 0]);
    field = await open();
    await typeInto(field, ' Guide ');
    await press(field, 'Enter');
    expect(rename.mock.calls).toEqual([['Docs', 'Guide']]);
    expect(ui.useAgentUi.getState().visibleThreadId).toBeNull();
  });

  it('opens the main chat of an agent, or an empty one that starts nothing', async () => {
    await act(async () => setCatalogAgents([agent('Tester')]));
    await have(t('newer', { updatedAt: 9 }), t('s', { updatedAt: 2, isMain: true }));
    await click(q('agent-item-builtin-claude'));
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: 's', draft: null, selectedAgentRef: 'builtin:claude' });
    expect(visible).toHaveBeenLastCalledWith('s');
    expect(document.activeElement).toBe(q('chat-composer'));
    await click(q('agent-item-project-p-tester'));
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: { agentRef: 'project:p:tester', projectId: 'p', model: null, permission: null } });
    expect(q('agent-item-project-p-tester').getAttribute('aria-selected')).toBe('true');
    expect(visible).toHaveBeenLastCalledWith(null);
    expect(start).not.toHaveBeenCalled();
    // The plus of the row is a thread beside the main chat.
    await click(q('agent-item-builtin-claude-plus'));
    expect(ui.useAgentUi.getState().draft.agentRef).toBe('builtin:claude');
  });

  it('folds the quiet threads with the keyboard and the archived ones apart', async () => {
    await have(t('main', { isMain: true }), t('m'), t('n', { updatedAt: 2 }), t('old', { archived: true }));
    const row = q('agent-item-builtin-claude');
    expect([row.getAttribute('aria-expanded'), items('thread-item-')]).toEqual([null, []]);
    await press(row, 'ArrowRight');
    expect([row.getAttribute('aria-expanded'), items('thread-item-')]).toEqual(['true', ['n', 'm']]);
    expect(q('thread-archived-toggle').textContent).toBe('Archive (1)');
    await click(q('thread-archived-toggle'));
    expect(items('thread-item-')).toEqual(['n', 'm', 'old']);
    await press(row, 'ArrowLeft');
    expect(items('thread-item-')).toEqual([]);
  });

  it('searches names and titles', async () => {
    await have(t('Prices'), t('Docs', { createdAt: 2 }));
    await typeInto(q('agent-search').querySelector('input')!, 'pric');
    expect([!!q('thread-item-Prices'), !!q('thread-item-Docs'), !!q('agent-item-builtin-codex')]).toEqual([true, false, false]);
    await typeInto(q('agent-search').querySelector('input')!, 'zzz');
    expect(q('agent-list').textContent).toContain('No results');
  });

  it('keeps the chats of an agent that is gone, and starts nothing with it', async () => {
    const ref = 'unimux:reviewer';
    await have(t('Login', { agentRef: ref, status: 'working', updatedAt: 3 }), t('Prices', { agentRef: ref, updatedAt: 2 }), t('Pi', { agentRef: 'builtin:pi', provider: 'pi', archived: true }));
    // Until the files were read, it may still come.
    await act(async () => setCatalogAgents([], false));
    expect(q('agent-item-unimux-reviewer')).toBeNull();
    await act(async () => setCatalogAgents([]));
    const row = q('agent-item-unimux-reviewer');
    expect(row.querySelector('.list-row__line')!.textContent).toBe('This agent is gone');
    expect(q('agent-item-unimux-reviewer-plus')).toBeNull();
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['agent-menu-leave', 'agent-menu-remove']);
    await press(document.querySelector('[role="menu"]')!, 'Escape');
    await click(row);
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: 'Login', draft: null });
    expect(q('thread-older-toggle').textContent).toBe('Threads (1)');
    await press(row, 'ArrowRight');
    expect(q('thread-item-Prices')).not.toBeNull();
    expect(q('chat-agent').textContent).toBe('reviewer');
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await typeInto(q('agent-search').querySelector('input')!, 'login');
    expect(q('thread-item-Login')).not.toBeNull();
    // What is archived is only searched for.
    expect(q('agent-item-builtin-pi')).toBeNull();
    await typeInto(q('agent-search').querySelector('input')!, 'pi');
    expect([q('agent-item-builtin-pi').querySelector('.list-row__line')!.textContent, !!q('thread-item-Pi')]).toEqual(['Provider turned off', true]);
    await click(q('agent-item-builtin-pi'));
    expect(ui.useAgentUi.getState().draft).toBeNull();
  });
});

describe('the chats without tabs', () => {
  const tab = () => q('workspace-tab-chat');

  it('have one tab, with the face of the chat in front and its state only from beside', async () => {
    await act(async () => setCatalogAgents([agent('Reviewer', { face: 'owl' })]));
    await have(t('a'), t('b', { agentRef: 'project:p:reviewer', createdAt: 2, status: 'working' }));
    await act(async () => { ui.openThread('a'); });
    await act(async () => { ui.openThread('b'); });
    expect([tab().textContent, tab().getAttribute('aria-current'), labels(tab())]).toEqual(['Chatb, Reviewer', 'page', []]);
    expect([tab().title, tab().getAttribute('role'), tab().tabIndex]).toEqual(['b, Reviewer', 'button', 0]);
    expect(tab().querySelector('[data-agent-icon]')!.getAttribute('data-agent-icon')).toBe('owl');
    await act(async () => { files.useFileStore.setState({ documents: [{ id: 'f', projectId: 'p' }], activeFileId: 'f' }); });
    expect([tab().getAttribute('aria-current'), labels(tab()).length]).toEqual([null, 1]);
    await click(tab());
    expect([tab().getAttribute('aria-current'), ui.useAgentUi.getState().visibleThreadId]).toEqual(['page', 'b']);
    await act(async () => { files.useFileStore.setState({ documents: [], activeFileId: null }); });
  });

  it('are walked with Ctrl+Tab together with the open files, a new chat too, and never as something to close', async () => {
    const [strip, switcher, { TabSwitcher }] = [await load('workspaceStrip'), await load('tabSwitcher'), await load('components/TabSwitcher')];
    const list = await mount(React.createElement(TabSwitcher));
    const step = async () => {
      const held = new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true });
      await act(async () => switcher.stepTabSwitch(1, held));
      await act(async () => { await new Promise((done) => setTimeout(done, switcher.SWITCHER_DELAY_MS + 20)); });
      const names = [...document.querySelectorAll('[data-testid="tab-switcher-name"]')].map((el) => el.textContent);
      await act(async () => switcher.commitTabSwitch());
      return names;
    };
    try {
      await have(t('a', { title: 'Alpha' }), t('b', { title: 'Beta', createdAt: 2 }), t('other', { title: 'Elsewhere', projectId: 'q' }));
      await act(async () => { ui.openThread('other'); });
      await act(async () => { ui.openThread('a'); });
      await act(async () => { ui.openThread('b'); });
      await act(async () => { files.useFileStore.setState({ documents: [{ id: 'f', projectId: 'p', name: 'notes.txt', text: '', savedText: '' }], activeFileId: 'f' }); });
      // From a file the first press is back in the chat in front, the next one in the file again.
      expect((await step()).slice(0, 3)).toEqual(['notes.txt', 'Beta', 'Alpha']);
      expect([files.useFileStore.getState().activeFileId, ui.useAgentUi.getState().visibleThreadId]).toEqual([null, 'b']);
      await step();
      expect(files.useFileStore.getState().activeFileId).toBe('f');
      await act(async () => { ui.openDraft('builtin:codex'); });
      expect((await step()).slice(0, 2)).toEqual(['Codex', 'notes.txt']);
      await act(async () => { ui.openThread('a'); });
      expect([strip.frontKey(), strip.walkedFront()]).toEqual([null, 'chat:a']);
      strip.closeFrontTab();
      expect(ui.useAgentUi.getState().visibleThreadId).toBe('a');
    } finally {
      await list.unmount();
      await act(async () => { files.useFileStore.setState({ documents: [], activeFileId: null }); });
    }
  });

  it('come back with the chat the user left, though others changed later', async () => {
    await have(t('a', { updatedAt: 1 }), t('b', { updatedAt: 2 }), t('c', { updatedAt: 3 }), t('d', { projectId: 'q', updatedAt: 4 }));
    for (const id of ['b', 'c', 'd', 'a']) await act(async () => { ui.openThread(id); });
    const restart = async () => {
      const saved = store.getS().activeProjectId;
      await act(async () => { ui.useAgentUi.setState({ visibleThreadId: null }); ui.followProject(saved); });
      return ui.useAgentUi.getState().visibleThreadId;
    };
    expect(await restart()).toBe('a');
    await act(async () => { ui.closeTab('a'); });
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('c');
    // Saved before the app remembered it: the tab that changed last.
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { openThreads: ['b', 'a', 'c'], shownThreads: 'x' } } }));
    expect(await restart()).toBe('c');
  });

  it('keep the ones in use when there are more than fit, however long ago they were opened', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);
    await have(...[...ids, 'new1', 'new2'].map((id) => t(id)));
    for (const id of [...ids, 'c0', 'new1', 'new2']) await act(async () => { ui.openThread(id); });
    expect(openTabs()).toEqual(expect.arrayContaining(['c0', 'new1', 'new2']));
    expect([openTabs().includes('c1'), openTabs().includes('c2')]).toEqual([false, false]);
  });

  it('follow the project: a thread of another one switches to it, and back to the last tab', async () => {
    await have(t('a'), t('b', { projectId: 'q' }));
    await act(async () => { ui.openThread('a'); });
    await act(async () => { ui.openThread('b'); });
    expect(store.getS().activeProjectId).toBe('q');
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('b');
    await act(async () => { store.update((s: any) => ({ ...s, activeProjectId: 'p' })); });
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('a');
  });
});

describe('chat view', () => {
  it('starts the thread of a draft with its first message', async () => {
    await act(async () => { ui.openDraft('builtin:claude'); });
    start.mockResolvedValue({ ok: true, thread: t('fresh', { title: '' }) });
    known.push('fresh');
    await typeInto(q('chat-composer') as HTMLTextAreaElement, 'hello');
    await press(q('chat-composer'), 'Enter');
    expect(start).toHaveBeenCalledWith({ threadId: expect.any(String), agentRef: 'builtin:claude', projectId: 'p', model: undefined, permission: undefined, initialMessage: { text: 'hello', attachments: [] }, place: 'main' });
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: 'fresh', draft: null });
    expect(openTabs()).toEqual(['fresh']);
    expect(document.activeElement).toBe(q('chat-composer'));
  });

  it('starts a thread beside the main chat of the project, and starts that one over once it is put away', async () => {
    archive.mockResolvedValue({ ok: true });
    await have(t('main', { isMain: true }));
    await act(async () => { ui.openDraft('builtin:claude'); });
    start.mockResolvedValue({ ok: true, thread: t('fresh', { title: '' }) });
    known.push('fresh');
    await typeInto(q('chat-composer') as HTMLTextAreaElement, 'hello');
    await press(q('chat-composer'), 'Enter');
    expect(start.mock.lastCall![0].place).toBe('thread');
    // `/new` typed in the main chat asks nothing; in a thread it leaves everything where it is.
    const { startNewChat } = await load('agent/newChat');
    await act(async () => startNewChat('fresh'));
    expect([archive.mock.calls, ui.useAgentUi.getState().draft.agentRef]).toEqual([[], 'builtin:claude']);
    await act(async () => { ui.openThread('main'); });
    await act(async () => startNewChat('main'));
    expect([archive.mock.calls, ui.useAgentUi.getState().visibleThreadId]).toEqual([[['main', true]], null]);
    archive.mockResolvedValue({ ok: false, code: 'refused' });
    await act(async () => { ui.openThread('main'); });
    await act(async () => startNewChat('main'));
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('main');
  });

  it('keeps the message of a draft that did not start', async () => {
    await act(async () => { ui.openDraft('builtin:claude'); });
    start.mockResolvedValue({ ok: false, code: 'signedOut', message: 'sign in' });
    await typeInto(q('chat-composer') as HTMLTextAreaElement, 'hello');
    await press(q('chat-composer'), 'Enter');
    expect((q('chat-composer') as HTMLTextAreaElement).value).toBe('hello');
    expect(ui.useAgentUi.getState().draft).not.toBeNull();
  });

  it('shows a start that takes its time in its thread, and goes back to the draft when it is refused', async () => {
    await act(async () => { ui.openDraft('builtin:claude'); });
    let answer = (_: unknown) => {};
    start.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await typeInto(q('chat-composer') as HTMLTextAreaElement, 'hello');
    await press(q('chat-composer'), 'Enter');
    const { threadId } = start.mock.lastCall![0];
    known.push(threadId);
    await emit('chat:threads', { upserts: [t(threadId, { status: 'starting' })], removed: [] });
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: threadId, draft: null });
    // The live line says that it wakes up.
    await act(async () => { await new Promise((done) => setTimeout(done, 700)); });
    expect(q('chat-live-text').textContent).toBe('Waking up');
    expect(q('chat-stop')).not.toBeNull();
    await emit('chat:threads', { upserts: [], removed: [threadId] });
    await act(async () => answer({ ok: false, code: 'signedOut', message: 'sign in' }));
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: { agentRef: 'builtin:claude' } });
    expect(openTabs()).toEqual([]);
    expect((q('chat-composer') as HTMLTextAreaElement).value).toBe('hello');
    expect(q('chat-failure')).not.toBeNull();
  });

  /** Sends the first message of a draft, whose thread shows before the start is answered. */
  async function slowStart(text: string): Promise<{ threadId: string; answer: (result: object) => Promise<void> }> {
    let resolve = (_: unknown) => {};
    start.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    await typeInto(q('chat-composer') as HTMLTextAreaElement, text);
    await press(q('chat-composer'), 'Enter');
    const { threadId } = start.mock.lastCall![0];
    await have(t(threadId, { status: 'starting' }));
    return { threadId, answer: (result) => act(async () => resolve(result)) };
  }
  const composer = () => q('chat-composer') as HTMLTextAreaElement;

  it('gives an empty new draft of the same agent while the first message still starts, and leaves the user there', async () => {
    await act(async () => { ui.openDraft('builtin:claude'); });
    const { threadId, answer } = await slowStart('hello');
    await act(async () => { ui.openDraft('builtin:claude'); });
    expect([composer().value, composer().readOnly]).toEqual(['', false]);
    await typeInto(composer(), 'something else');
    await act(async () => { ui.closeTab(threadId); });
    await answer({ ok: true, thread: t(threadId) });
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: { agentRef: 'builtin:claude' } });
    expect(composer().value).toBe('something else');
    expect(openTabs()).toEqual([]);

    // A refused one comes back above it.
    await typeInto(composer(), '');
    const second = await slowStart('first');
    await act(async () => { ui.openDraft('builtin:claude'); });
    await typeInto(composer(), 'next');
    const third = await slowStart('next');
    await act(async () => { ui.openDraft('builtin:claude'); });
    await second.answer({ ok: false, code: 'signedOut', message: 'sign in' });
    expect(composer().value).toBe('first');
    await third.answer({ ok: true, thread: t(third.threadId) });
    expect(composer().value).toBe('first');
    await typeInto(composer(), '');
  });

  it('stays in a thread that took another message when its start is refused, with the first one in the composer', async () => {
    await act(async () => { ui.openDraft('builtin:claude'); });
    const { threadId, answer } = await slowStart('hello');
    send.mockResolvedValue({ ok: true });
    await typeInto(composer(), 'second');
    await press(composer(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, { text: 'second', attachments: [] }, 'steer');
    list.mockResolvedValueOnce([t(threadId, { status: 'error' })]);
    await answer({ ok: false, code: 'notInstalled', message: 'no program' });
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: threadId, draft: null });
    expect(openTabs()).toEqual([threadId]);
    expect(composer().value).toBe('hello');
    expect(q('chat-failure')).not.toBeNull();
    await act(async () => { ui.openDraft('builtin:claude'); });
    expect([composer().value, q('chat-failure')]).toEqual(['', null]);
  });

  it('leaves the user where they went while the draft was starting', async () => {
    await have(t('a'));
    await act(async () => { ui.openDraft('builtin:claude'); });
    let answer = (_: unknown) => {};
    start.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    known.push('late');
    await typeInto(q('chat-composer') as HTMLTextAreaElement, 'hello');
    await press(q('chat-composer'), 'Enter');
    await act(async () => { ui.openThread('a'); });
    await act(async () => answer({ ok: true, thread: t('late') }));
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('a');
    expect(openTabs()).toEqual(['a', 'late']);
  });

  it('tells the app that no thread is seen while the chat is covered', async () => {
    await have(t('a'));
    await act(async () => { ui.openThread('a'); });
    expect(visible).toHaveBeenLastCalledWith('a');
    await act(async () => { store.setUi({ settingsActive: true }); });
    expect(visible).toHaveBeenLastCalledWith(null);
    await act(async () => { store.setUi({ settingsActive: false }); });
    expect(visible).toHaveBeenLastCalledWith('a');
    await emit('window:shown', false);
    expect(visible).toHaveBeenLastCalledWith(null);
    await emit('window:shown', true);
  });

  it('covers the chat only with the file in front, also while CLI mode has the split view on', async () => {
    await have(t('a'));
    await act(async () => {
      files.useFileStore.setState({ documents: [{ id: 'f', projectId: 'p' }], activeFileId: 'f' });
      split.useSplitStore.setState({ on: true, recent: { p: ['f'] } });
    });
    await act(async () => { ui.openThread('a'); });
    expect(q('workspace-tab-chat').getAttribute('aria-current')).toBe('page');
    expect(visible).toHaveBeenLastCalledWith('a');
    await act(async () => { files.useFileStore.setState({ activeFileId: 'f' }); });
    expect(q('workspace-tab-chat').getAttribute('aria-current')).toBeNull();
    await act(async () => {
      files.useFileStore.setState({ documents: [], activeFileId: null });
      split.useSplitStore.setState({ on: false, recent: {} });
    });
  });

  it('shows what is known about a thread, money in the format of the language', async () => {
    await have(t('a', { model: 'opus', permission: 'full', costUsd: 1.84, tokens: { inputUncached: 1200, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: 340, reasoning: null } }), t('b', { createdAt: 2 }));
    await act(async () => { ui.openThread('a'); });
    const head = () => [q('chat-agent').getAttribute('aria-label'), q('chat-agent').getAttribute('aria-pressed')];
    expect(head()).toEqual(['Claude: settings and details', 'false']);
    await click(q('chat-agent'));
    expect(head()[1]).toBe('true');
    const used = () => q('chat-details-cost') && ['title', 'value'].map((part) => q('chat-details-cost').querySelector(`.ui-item-${part}`)?.textContent);
    await vi.waitFor(() => expect(used()).toEqual(['Usage', '$1.84']));
    expect(['agent-panel-model', 'agent-panel-permission'].map((row) => q(row).textContent)).toEqual([expect.stringContaining('Opus'), 'PermissionsFull access']);
    expect(await axeViolations(q('agent-main'))).toEqual([]);
    await act(async () => { ui.openThread('b'); });
    expect([used(), q('agent-panel-permission').textContent]).toEqual([null, 'PermissionsAsks']);
    // The same click closes it again, as with the tiles.
    await click(q('chat-agent'));
    expect(q('right-panel')).toBeNull();
  });
});

describe('a thread whose messages cannot be read', () => {
  it('says so and reads them again', async () => {
    read.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'disk error' });
    await have(t('broken'));
    await act(async () => { ui.openThread('broken'); });
    expect(q('chat-read-failure').textContent).toBe('Could not load the conversation.Try againSzczegóły');
    await click(q('chat-read-failure').querySelector('[aria-expanded]')!);
    expect(q('chat-read-failure').textContent).toContain('disk error');
    expect(await axeViolations(q('agent-main'))).toEqual([]);
    await click(q('chat-read-again'));
    expect(q('chat-read-failure')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('a chat opened with a prepared message', () => {
  const field = () => q('chat-composer') as HTMLTextAreaElement;
  const setMode = (appMode: string) => act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })); });

  it('shows the thread with the text in the composer, unsent, the caret at its end', async () => {
    await have(t('a', { projectId: 'q' }));
    await setMode('cli');
    await act(() => openAgentDraft({ threadId: 'a' }, 'Refresh the card'));
    expect(store.getS()).toMatchObject({ activeProjectId: 'q', settings: { appMode: 'agent' } });
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: 'a', composerSeed: null });
    expect(field().value).toBe('Refresh the card');
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([16, 16]);
    expect(send).not.toHaveBeenCalled();
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith('a', { text: 'Refresh the card', attachments: [] }, 'steer');
  });

  it('gives the text to the thread on the screen, also when it is there already', async () => {
    await have(t('a'));
    await act(async () => { ui.openThread('a'); });
    for (let i = 0; i < 2; i += 1) {
      await act(() => openAgentDraft({ agentRef: 'builtin:claude', projectId: 'p' }, 'same'));
      expect([field().value, field().selectionStart, ui.useAgentUi.getState().composerSeed]).toEqual(['same', 4, null]);
      field().blur();
    }
  });

  it('opens a draft in the project of the agent and starts nothing', async () => {
    await act(() => openAgentDraft({ agentRef: 'builtin:claude', projectId: 'q' }, 'hi'));
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: { agentRef: 'builtin:claude', projectId: 'q' }, composerSeed: null });
    expect(store.getS().activeProjectId).toBe('q');
    expect(field().value).toBe('hi');
    expect(start).not.toHaveBeenCalled();
  });

  describe('while the first message of the same draft is on its way', () => {
    let answer = (_: object) => {};
    beforeEach(async () => {
      start.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      await act(() => openAgentDraft({ agentRef: 'builtin:claude', projectId: 'p' }, 'first'));
      await press(field(), 'Enter');
      await act(() => openAgentDraft({ agentRef: 'builtin:claude', projectId: 'p' }, 'prepared'));
      expect([field().value, q('chat-first-message').textContent]).toEqual(['', 'first']);
    });

    it('goes to the thread the draft becomes', async () => {
      known.push('new');
      await act(async () => answer({ ok: true, thread: t('new') }));
      expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: 'new', composerSeed: null });
      expect(field().value).toBe('prepared');
      await act(async () => ui.openDraft('builtin:claude', 'p'));
      expect(field().value).toBe('');
    });

    it('goes below a message that did not go out', async () => {
      await act(async () => answer({ ok: false, code: 'capReached' }));
      expect(q('chat-failure')).not.toBeNull();
      expect(field().value).toBe('first\nprepared');
      expect(ui.useAgentUi.getState().composerSeed).toBeNull();
    });
  });

  it('moves nothing when the thread or the project is gone', async () => {
    await setMode('cli');
    await expect(openAgentDraft({ threadId: 'gone' }, 'x')).rejects.toThrow('unknown thread');
    await expect(openAgentDraft({ agentRef: 'builtin:claude', projectId: 'gone' }, 'x')).rejects.toThrow('unknown project');
    expect(store.getS()).toMatchObject({ activeProjectId: 'p', settings: { appMode: 'cli' } });
    expect(ui.useAgentUi.getState()).toMatchObject({ draft: null, composerSeed: null });
  });
});
