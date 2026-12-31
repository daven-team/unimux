// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry, UnimuxAgentFields } from '../src/shared/catalog';
import type { RemovalFacts } from '../src/shared/agentRemoval';
import type { SkillEntry } from '../src/shared/skills';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// CodeMirror needs a layout; a plain field stands in for it.
vi.mock('../src/renderer/src/components/LazyTextCodeEditor', async () => {
  const { createElement } = await import('react');
  return {
    LazyTextCodeEditor: ({ value, onChange, ariaLabel, onKeyDown }: { value: string; onChange: (text: string) => void; ariaLabel: string; onKeyDown: () => void }) => createElement('textarea', {
      'data-testid': 'instructions', value, 'aria-label': ariaLabel, onKeyDown, onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    }),
  };
});

const fields = (o: Partial<UnimuxAgentFields> = {}): UnimuxAgentFields => ({
  provider: null, model: null, effort: null, permission: null, skills: [], mcpServers: [], icon: null, color: null, displayName: null, title: null, starters: [], subagents: [], strictMcp: null, extra: {}, ...o,
});
function entry(agentRef: string, o: Partial<AgentEntry> = {}, def: Partial<AgentDefinition> = {}): AgentEntry {
  const [scope, ...rest] = agentRef.split(':');
  const name = rest.at(-1)!;
  return {
    agentRef, scope: scope as AgentEntry['scope'], projectId: scope === 'project' ? rest[0] : null, path: scope === 'builtin' ? null : `C:\\${scope}\\${name}.md`, hash: `${agentRef}#1`,
    def: { name, description: `About ${name}`, tools: null, model: null, color: null, instructions: '', unimux: scope === 'builtin' ? fields({ provider: name }) : null, extra: {}, ...def },
    readByClaude: scope === 'user' || scope === 'project', problems: [], editable: scope !== 'builtin', ...o,
  };
}
const skill = (skillRef: string, enabled = true): SkillEntry => ({
  skillRef, scope: 'user', projectId: null, name: skillRef.split(':').at(-1)!, description: '', path: '', hash: 'h', enabled, readBy: ['claude'], mirrors: [], usedBy: [], problems: [],
});
const BUILTIN = [entry('builtin:claude'), entry('builtin:codex')];

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let store: any; let ui: any; let host: any; let content: any; let parts: any[];
let mounted: Mounted;
let files: AgentEntry[] = [];
const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
const save = vi.fn(); const duplicate = vi.fn(); const remove = vi.fn(); const reveal = vi.fn(); const chats = vi.fn(async (_filter?: object): Promise<object[]> => []); const archive = vi.fn(); const readChat = vi.fn(); const removalFacts = vi.fn(); const removeForGood = vi.fn();
/** What the backend counts when there is nothing but the file. */
const NOTHING: RemovalFacts = {
  plan: 'plan-1', chats: 0, archived: 0, working: 0, asking: 0, queued: 0, files: 0, bytes: 0, projects: [], routines: [], workflows: [], paused: [], waits: 0, cards: 0, groups: [], providers: [], worktrees: [],
};

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const field = (testId: string) => q(testId) as HTMLInputElement;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const changed = () => act(async () => { for (const cb of listeners['catalog:changed'] ?? []) cb(); });
async function open(options: object): Promise<void> {
  await act(async () => { host.openAgentEditor({ projectId: 'p', ...options }); });
  await vi.waitFor(async () => { await settle(); expect(q('agent-editor')).not.toBeNull(); });
}
async function menu(testId: string): Promise<void> {
  await act(async () => { q(testId).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
}
const menuItems = () => [...document.querySelectorAll('[data-testid^="agent-menu-"]')].map((el) => el.getAttribute('data-testid')!.slice('agent-menu-'.length));
async function choose(testId: string, value: string): Promise<void> {
  await click(q(testId));
  await click(q(`select-option-${value}`));
}

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const view = (id: string, displayName: string) => ({ id, displayName, status: 'connected', enabled: true, signedIn: true, agentReady: true, runningSessions: 0, updatable: true });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      revealPath: reveal,
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: () => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      chat: { visible: vi.fn(), list: chats, archive, read: readChat, removalFacts, removeForGood, channels: { list: async () => [] }, models: async (id: string) => ({ source: 'known', models: id === 'claude' ? [{ id: 'default', label: 'Default' }, { id: 'sonnet', label: 'Sonnet' }] : [] }) },
      providers: { list: async () => [view('claude', 'Claude'), view('codex', 'Codex')], secretNames: async () => [] },
      catalog: {
        list: async () => [...BUILTIN, ...files],
        read: async (ref: string) => { const found = files.find((f) => f.agentRef === ref); return found ? { ok: true, entry: found } : { ok: false, code: 'notFound' }; },
        save, duplicate, remove,
      },
      ledger: { costs: async () => ({}), report: async () => ({ toDay: '', series: [] }) },
      skills: { list: async () => [skill('user:git-review'), skill('user:lint'), skill('user:off', false)] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  ui = await load('agent/agentUi');
  host = await load('catalog/agentEditorHost');
  content = await load('agent/composerContent');
  parts = [
    (await load('agent/AgentList')).AgentList, (await load('agent/AgentMain')).AgentMain, host.AgentEditorHost,
    (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost, (await load('ui/Toast')).ToastHost,
  ];
  await (await load('features')).loadFeatures();
  await load('catalog/AgentEditor');
});

beforeEach(async () => {
  for (const f of [save, duplicate, remove, reveal, removalFacts, removeForGood]) f.mockReset();
  removalFacts.mockImplementation(async () => ({ ok: true, facts: { ...NOTHING, file: files[0]?.path ?? undefined } }));
  removeForGood.mockResolvedValue({ ok: true, answer: { left: [] } });
  save.mockImplementation(async (ref: string, def: AgentDefinition) => ({ ok: true, entry: entry(ref, {}, def) }));
  files = [entry('unimux:reviewer', {}, { description: 'Reviews', extra: { permissionMode: 'plan' }, unimux: fields({ provider: 'codex', extra: { budget: 5 } }) })];
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null, composerSeed: null });
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en', appMode: 'agent', agentMode: undefined, mcpServers: [{ id: 'm', name: 'github', transport: 'stdio', command: 'x', enabled: true, scope: {} }] },
    projects: [{ ...s.projects[0], id: 'p', name: 'P', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }],
    activeProjectId: 'p',
  }));
  mounted = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
});
afterEach(async () => { await mounted.unmount(); });

describe('agents with files in the list', () => {
  /** An agent from outside of unimux is in the list once it has a chat. */
  let spoken: string[] = [];
  const chat = async (...agentRefs: string[]) => {
    spoken = agentRefs;
    await act(async () => { for (const cb of listeners['chat:threads'] ?? []) cb({ upserts: agentRefs.map((agentRef) => ({ id: agentRef, agentRef, projectId: 'p', cwd: 'C:/p', title: agentRef, titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false })), removed: [] }); });
  };
  afterEach(async () => { await act(async () => { for (const cb of listeners['chat:threads'] ?? []) cb({ upserts: [], removed: spoken.splice(0) }); }); });

  it('shows their face, name and job, and the place only to tell namesakes apart', async () => {
    files = [entry('unimux:reviewer', {}, { description: 'Reads diffs. Use it often.', unimux: fields({ provider: 'codex' }) }), entry('project:p:reviewer'), entry('user:tester', {}, { unimux: fields({ displayName: 'QA friend', title: 'Runs tests', icon: 'chart' }) })];
    await changed();
    await chat('project:p:reviewer', 'user:tester');
    const row = (slug: string) => q(`agent-item-${slug}`);
    expect(['unimux-reviewer', 'user-tester'].map((slug) => row(slug).querySelector('[data-agent-icon]')?.getAttribute('data-agent-icon'))).toEqual(['owl', 'frog']);
    expect(['unimux-reviewer', 'project-p-reviewer', 'user-tester'].map((slug) => row(slug).querySelector('.list-row__name')!.textContent)).toEqual(['reviewer unimux', 'reviewer P', 'QA friend']);
    expect(row('user-tester').querySelector('[title]')?.getAttribute('title')).toBe('QA friend\ntester\nRuns tests\nOwn agent, runs on Claude Code\nSaved for me, read by Claude Code');
    expect(await axeViolations(q('agent-list'))).toEqual([]);
  });

  it('starts a chat with the permission level of the file', async () => {
    files = [entry('unimux:wide', {}, { unimux: fields({ permission: 'auto' }) }), entry('project:p:full', {}, { unimux: fields({ permission: 'full' }) }), entry('user:open')];
    await changed();
    const level = async (agentRef: string) => { await act(async () => { ui.openDraft(agentRef); }); return ui.permissionOfDraft(ui.useAgentUi.getState().draft); };
    expect([await level('unimux:wide'), await level('project:p:full'), await level('user:open')]).toEqual(['auto', 'auto', 'auto']);
    // The user's own choice is the most an agent of a project gets.
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { defaultPermission: 'ask', permissionChosen: true } } })));
    expect([await level('unimux:wide'), await level('project:p:full'), await level('user:open')]).toEqual(['auto', 'ask', 'ask']);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: undefined } })));
  });

  it('starts nothing from a broken file and says why', async () => {
    files = [entry('user:bad', { editable: false, problems: [{ code: 'invalidFrontmatter', field: null, detail: 'line 2' }] }, { description: '' })];
    files[0] = { ...files[0]!, agentRef: 'unimux:bad', scope: 'unimux' };
    await changed();
    const row = q('agent-item-unimux-bad');
    expect(row.querySelector('.list-row__line')!.textContent).toBe('The agent file cannot be used');
    await click(row);
    await vi.waitFor(async () => { await settle(); expect(q('agent-editor')).not.toBeNull(); });
    expect(ui.useAgentUi.getState().draft).toBeNull();
    expect(q('agent-editor-broken').textContent).toContain('The file cannot be read: line 2');
    expect([q('agent-editor-save'), q('agent-editor-description'), q('agent-editor-duplicate'), q('instructions')]).toEqual([null, null, null, null]);
    expect(q('agent-editor-remove')).not.toBeNull();
    expect(await axeViolations(q('agent-editor'))).toEqual([]);
  });

  it('offers what can be done with each kind', async () => {
    files.push(entry('project:p:deploy'), entry('user:bad', { editable: false }));
    await changed();
    await chat('builtin:claude', 'project:p:deploy', 'user:bad');
    const of = async (slug: string) => { await menu(`agent-item-${slug}`); return menuItems(); };
    expect(await of('builtin-claude')).toEqual(['new-chat', 'group', 'open', 'cell', 'duplicate']);
    expect(await of('unimux-reviewer')).toEqual(['new-chat', 'group', 'open', 'cell', 'duplicate', 'remove']);
    expect(await of('project-p-deploy')).toEqual(['new-chat', 'group', 'open', 'cell', 'duplicate', 'remove']);
    expect(await of('user-bad')).toEqual(['open']);
  });

  it('removes what the question told of, once asked', async () => {
    const ask = async () => { await menu('agent-item-unimux-reviewer'); await click(q('agent-menu-remove')); await settle(); };
    await ask();
    await click(q('confirm-cancel'));
    expect(removeForGood).not.toHaveBeenCalled();
    await ask();
    expect(q('dialog-confirm').textContent).toContain('The agent’s file goes to the trash: C:\\unimux\\reviewer.md');
    // Nothing to keep, and nothing that could not be undone.
    expect([q('removal-keep-chats'), q('dialog-confirm').textContent!.includes('cannot be brought back')]).toEqual([null, false]);
    await click(q('confirm-ok'));
    expect(removeForGood.mock.calls).toEqual([[{ agentRef: 'unimux:reviewer' }, { plan: 'plan-1', keepChats: false }]]);
  });

  describe('with chats', () => {
    const ref = 'unimux:reviewer';
    const thread = (id: string, o: object = {}) => ({ id, agentRef: ref, projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'codex', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o });
    let threads: any[] = [];
    const emit = (channel: string, ...args: unknown[]) => { for (const cb of listeners[channel] ?? []) cb(...args); };
    const tell = (upserts: object[], removed: string[] = []) => act(async () => emit('chat:threads', { upserts, removed }));
    const have = async (...all: any[]) => { threads = all; await tell(all); };
    const row = () => q('agent-item-unimux-reviewer');
    const question = () => q('dialog-confirm').textContent;
    const archivedNow = () => archive.mock.calls.map(([id, archived]) => { expect(archived).toBe(true); return id; });

    beforeEach(() => {
      chats.mockImplementation(async () => threads.filter((t) => !t.archived));
      archive.mockReset().mockImplementation(async (id: string) => {
        threads = threads.map((t) => (t.id === id ? { ...t, archived: true, status: 'stopped' } : t));
        // The app tells the windows a little after it answers.
        setTimeout(() => emit('chat:threads', { upserts: threads.filter((t) => t.id === id), removed: [] }));
        return { ok: true };
      });
      readChat.mockReset().mockResolvedValue({ ok: true, page: { events: [] } });
      removalFacts.mockImplementation(async () => {
        const own = threads.filter((t) => t.agentRef === ref);
        return { ok: true, facts: { ...NOTHING, file: files[0]?.agentRef === ref ? files[0].path! : undefined, chats: own.length, archived: own.filter((t) => t.archived).length, projects: own.map((t) => t.projectId) } };
      });
      removeForGood.mockImplementation(async (_what: object, { keepChats }: { keepChats: boolean }) => {
        files = [];
        emit('catalog:changed');
        if (keepChats) for (const t of threads) await archive(t.id, true);
        else setTimeout(() => emit('chat:threads', { upserts: [], removed: threads.splice(0).map((t) => t.id) }));
        return { ok: true, answer: { left: [] } };
      });
      act(() => store.update((s: any) => ({ ...s, projects: [s.projects[0], { ...s.projects[0], id: 'q', name: 'Shop' }] })));
    });
    afterEach(async () => {
      await tell([], threads.map((t) => t.id));
      chats.mockImplementation(async () => []);
    });

    it('removes the agent with its chats in every project, and its row goes at once', async () => {
      await have(thread('Login'), thread('Prices', { projectId: 'q' }), thread('Old', { archived: true }));
      await act(async () => { ui.openThread('Login'); });
      const lastChoices = () => Object.keys(store.getS().settings.agentMode?.lastChoice ?? {});
      const choice = { provider: 'claude', model: 'haiku', effort: null, at: 1 };
      await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { ...s.settings.agentMode, lastChoice: { [ref]: choice, 'builtin:claude': choice } } } })));
      await menu('agent-item-unimux-reviewer');
      await click(q('agent-menu-remove'));
      await settle();
      expect(question()).toContain('Chats with this agent: 3, of them in the archive: 1');
      expect(question()).toContain('This includes chats in other projects: Shop.');
      expect(question()).toContain('Chats cannot be brought back.');
      expect(await axeViolations(q('dialog-confirm'))).toEqual([]);
      // An Enter that comes with the question says no.
      expect(document.activeElement).toBe(q('confirm-cancel'));
      await click(q('confirm-cancel'));
      expect(removeForGood).not.toHaveBeenCalled();
      let gone!: (result: object) => void;
      removeForGood.mockImplementation(() => new Promise((resolve) => { gone = resolve; }));
      await press(row(), 'Delete');
      await settle();
      await click(q('confirm-ok'));
      files = [];
      await changed();
      // Its chats are still there, but the user has removed it.
      expect(row()).toBeNull();
      await tell([], ['Login', 'Prices', 'Old']);
      await act(async () => gone({ ok: true, answer: { left: [{ kind: 'worktree', what: 'C:\\p-wt-a' }] } }));
      await settle();
      expect([archive.mock.calls.length, row()]).toEqual([0, null]);
      expect(document.body.textContent).toContain('Agent removed. Left over: separate copy of the files C:\\p-wt-a');
      // A new agent under its name starts without its model.
      expect(lastChoices()).toEqual(['builtin:claude']);
      expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, leavingAgents: [] });
    });

    it('keeps the chats in the archive when the user wants that', async () => {
      await have(thread('Login'));
      await press(row(), 'Delete');
      await settle();
      await click(q('removal-keep-chats'));
      expect(question()).toContain('Chats in the archive, where you can still read them: 1');
      expect(question()).not.toContain('cannot be brought back');
      await click(q('confirm-ok'));
      await settle();
      expect(removeForGood).toHaveBeenLastCalledWith({ agentRef: ref }, { plan: 'plan-1', keepChats: true });
      expect([archivedNow(), row()]).toEqual([['Login'], null]);
    });

    it('asks again when there is more than the user agreed to, and carries out the new list', async () => {
      await have(thread('Login'));
      await press(row(), 'Delete');
      await settle();
      await click(q('removal-keep-chats'));
      const more = { ...NOTHING, plan: 'plan-2', chats: 2, routines: [{ id: 'r', name: 'Nightly' }] };
      removeForGood.mockResolvedValueOnce({ ok: true, answer: { changed: more } });
      await click(q('confirm-ok'));
      await settle();
      expect(q('removal-changed').textContent).toContain('Nothing was removed yet');
      expect(question()).toContain('Automations with their history: Nightly');
      // What the user chose stays chosen.
      expect(q('removal-keep-chats').getAttribute('aria-checked')).toBe('true');
      await click(q('confirm-ok'));
      expect(removeForGood).toHaveBeenLastCalledWith({ agentRef: ref }, { plan: 'plan-2', keepChats: true });
      await settle();
    });

    it('leaves the agent in the list when nothing could be removed', async () => {
      await have(thread('Login'));
      for (const answer of [{ ok: false, code: 'refused', key: 'Lista czatów była uszkodzona, więc nie wiadomo na pewno, co do kogo należy. Nic nie usunięto. Możesz zostawić czaty w archiwum.' }, { ok: true, answer: { noBin: 'C:\\unimux\\reviewer.md' } }]) {
        removeForGood.mockResolvedValue(answer);
        await press(row(), 'Delete');
        await settle();
        await click(q('confirm-ok'));
        if (answer.ok) await click(q('confirm-cancel'));
        await settle();
        expect(row()).not.toBeNull();
      }
      expect(document.body.textContent).toContain('The list of chats was damaged');
      expect([removeForGood.mock.calls.length, ui.useAgentUi.getState().leavingAgents]).toEqual([2, []]);
    });

    it('removes one chat from its menu', async () => {
      await have(thread('Login'), thread('Prices'));
      removalFacts.mockResolvedValue({ ok: true, facts: { ...NOTHING, chats: 1, working: 1 } });
      removeForGood.mockResolvedValue({ ok: true, answer: { left: [] } });
      const { removeChat } = await load('catalog/agentRemoval');
      const { requestConfirm } = await load('ui/ConfirmDialog');
      await act(async () => { void removeChat(threads[0], requestConfirm); });
      await settle();
      expect(question()).toContain('Delete the chat “Login”?');
      expect(question()).toContain('The agent is working now. It will be stopped first.');
      expect(question()).toContain('The chat cannot be brought back.');
      expect(q('removal-keep-chats')).toBeNull();
      await click(q('confirm-ok'));
      expect(removeForGood).toHaveBeenLastCalledWith({ threadId: 'Login' }, { plan: 'plan-1', keepChats: false });
      await settle();
    });

    it('says that messages wait in the chats of one that is gone', async () => {
      readChat.mockResolvedValue({ ok: true, page: { events: [{ event: { type: 'queueChanged', items: [{ id: 'm' }] } }] } });
      files = [];
      await changed();
      for (const standstill of ['limit', 'cut-off']) {
        await have(thread('Held', { standstill }));
        await press(row(), 'Delete');
        await settle();
        expect(question()).toContain('Remove the agent reviewer from the list?');
        expect(question()).toContain('Chats with queued messages (1): Held. These messages will not be sent.');
        await click(q('confirm-cancel'));
      }
      expect(archive).not.toHaveBeenCalled();
      // One with nothing behind the limit goes as quietly as any other.
      readChat.mockResolvedValue({ ok: true, page: { events: [] } });
      await press(row(), 'Delete');
      await settle();
      expect([archivedNow(), q('dialog-confirm')]).toEqual([['Held'], null]);
    });

    it('asks once, however often Delete is pressed before the question comes', async () => {
      const twice = async () => {
        await act(async () => { for (let i = 0; i < 2; i++) row().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
        await settle();
      };
      await have(thread('Login'));
      await twice();
      await click(q('confirm-cancel'));
      expect(q('dialog-confirm')).toBeNull();
      // A cancelled one can be asked for again.
      await twice();
      await click(q('confirm-ok'));
      await settle();
      expect([q('dialog-confirm'), removeForGood.mock.calls.length]).toEqual([null, 1]);
    });

    it('says that a message begun in a new chat goes with the agent, and lets it go', async () => {
      const key = (projectId: string, agentRef = ref) => content.draftKey({ agentRef, projectId });
      const begin = (at: string, text = 'long typed text') => act(async () => content.changeContent(at, { text }));
      const other = key('p', 'unimux:reviewer-2');
      const lost = 'Unsent messages in new chats with this agent will be lost. Projects: P, Shop.';
      await begin(key('p'));
      await begin(key('q'));
      await begin(other);
      await have(thread('Login'));
      await act(async () => { ui.openThread('Login'); });
      await press(row(), 'Delete');
      await settle();
      expect(question()).toContain(lost);
      await click(q('confirm-cancel'));
      expect(content.contentOf(key('p')).text).toBe('long typed text');
      await click(row());
      await act(async () => { ui.openDraft(ref); });
      await press(row(), 'Delete');
      await settle();
      await click(q('confirm-ok'));
      await settle();
      expect([key('p'), key('q'), other].map((at) => content.contentOf(at).text)).toEqual(['', '', 'long typed text']);
      expect([row(), ui.useAgentUi.getState().draft]).toEqual([null, null]);
      await begin(other, '');

      // The same for one that is gone, though it has a single quiet chat.
      await begin(key('q'));
      await have(thread('A'));
      await press(row(), 'Delete');
      expect(question()).toContain('will be lost. Projects: Shop.');
      await click(q('confirm-ok'));
      await settle();
      expect([content.contentOf(key('q')).text, row()]).toEqual(['', null]);
    });

    it('keeps the message begun for a built-in agent until its provider is back', async () => {
      const at = content.draftKey({ agentRef: 'builtin:pi', projectId: 'p' });
      await act(async () => content.changeContent(at, { text: 'later' }));
      await have(thread('Pi', { agentRef: 'builtin:pi', provider: 'pi' }));
      await press(q('agent-item-builtin-pi'), 'Delete');
      await settle();
      expect([archivedNow(), q('dialog-confirm'), content.contentOf(at).text]).toEqual([['Pi'], null, 'later']);
      await act(async () => content.changeContent(at, { text: '' }));
    });

    it('does the same from the editor, and leaves the empty chat with the agent', async () => {
      await have(thread('Login', { projectId: 'q' }));
      await act(async () => ui.openDraft(ref, 'p'));
      expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: ref });
      await open({ agentRef: ref });
      await click(q('agent-editor-menu'));
      await click(q('agent-menu-remove'));
      await settle();
      expect(question()).toContain('Chats with this agent: 1');
      await click(q('confirm-ok'));
      await settle();
      expect([q('agent-editor'), row()]).toEqual([null, null]);
      expect(ui.useAgentUi.getState().draft).toBeNull();
    });

    it('takes one that is gone off the list, with a question only when there is more than one quiet chat', async () => {
      files = [];
      await changed();
      await have(thread('Login'));
      expect(row().textContent).toContain('This agent is gone');
      await menu('agent-item-unimux-reviewer');
      expect(menuItems()).toEqual(['leave', 'remove']);
      act(() => row().focus());
      await click(q('agent-menu-leave'));
      await settle();
      expect([archivedNow(), q('dialog-confirm'), row()]).toEqual([['Login'], null, null]);
      expect(document.activeElement?.getAttribute('data-testid')).toBe('agent-item-project-p-deploy');
      expect(document.body.textContent).toContain('The chats with reviewer are in the archive.');

      archive.mockClear();
      await have(thread('A'), thread('B', { projectId: 'q' }));
      await press(row(), 'Delete');
      expect(question()).toContain('Remove the agent reviewer from the list?');
      expect(question()).toContain('The chats with this agent (2) go to the archive');
      await click(q('confirm-cancel'));
      expect(archive).not.toHaveBeenCalled();
      // One that stays keeps the row, which says so.
      archive.mockResolvedValueOnce({ ok: false, code: 'busy' });
      await press(row(), 'Delete');
      await click(q('confirm-ok'));
      await settle();
      expect(archivedNow()).toHaveLength(2);
      expect(row()).not.toBeNull();
      expect(document.body.textContent).toContain('Chats that stayed in the list: 1.');

      archive.mockClear();
      await have(thread('Busy', { status: 'working' }));
      await press(row(), 'Delete');
      await settle();
      expect(question()).toContain('Working chats (1): Busy.');
      await click(q('confirm-cancel'));
      expect(archive).not.toHaveBeenCalled();
    });

    it('leads to the settings of a provider that is turned off', async () => {
      await have(thread('Pi', { agentRef: 'builtin:pi', provider: 'pi' }));
      await menu('agent-item-builtin-pi');
      expect(menuItems()).toEqual(['settings', 'leave']);
      await click(q('agent-menu-settings'));
      expect(store.getUi().settingsSection).toMatchObject({ section: 'providers', provider: 'pi' });
      store.setUi({ settingsActive: false });
    });
  });

  it('asks about an agent by the name the list shows, with its file below', async () => {
    files = [entry('unimux:reviewer', {}, { unimux: fields({ displayName: 'My reviewer' }) })];
    await changed();
    await menu('agent-item-unimux-reviewer');
    await click(q('agent-menu-remove'));
    await settle();
    expect(q('dialog-confirm').textContent).toContain('My reviewer');
    expect(q('dialog-confirm').textContent).toContain('C:\\unimux\\reviewer.md');
    await click(q('confirm-cancel'));
  });

  it('deletes for good only when the trash did not take the file and the user agrees again', async () => {
    removeForGood.mockResolvedValue({ ok: true, answer: { noBin: 'C:\\unimux\\reviewer.md' } });
    const ask = async () => { await menu('agent-item-unimux-reviewer'); await click(q('agent-menu-remove')); await settle(); await click(q('confirm-ok')); await settle(); };
    await ask();
    expect(q('dialog-confirm').textContent).toContain('Could not move to the trash: C:\\unimux\\reviewer.md.');
    await click(q('confirm-cancel'));
    expect(removeForGood).toHaveBeenCalledTimes(1);
    await ask();
    removeForGood.mockResolvedValue({ ok: true, answer: { left: [] } });
    await click(q('confirm-ok'));
    expect(removeForGood).toHaveBeenLastCalledWith({ agentRef: 'unimux:reviewer' }, { plan: 'plan-1', keepChats: false, isForGood: true });
    expect(q('dialog-confirm')).toBeNull();
  });
});

describe('agent editor', () => {
  it('makes a copy in the unimux folder, under a name that is right and free', async () => {
    await open({ duplicateOf: 'builtin:claude' });
    await typeInto(field('agent-editor-name'), '');
    expect(await axeViolations(q('agent-editor'))).toEqual([]);
    await click(q('agent-editor-save'));
    expect([save.mock.calls.length, document.activeElement]).toEqual([0, q('agent-editor-name')]);
    expect(q('agent-editor').textContent).toContain('Name: lowercase letters');
    await typeInto(field('agent-editor-name'), 'reviewer');
    expect(q('agent-editor').textContent).toContain('An agent with this name already exists');
    await typeInto(field('agent-editor-name'), 'tester');
    await typeInto(field('agent-editor-description'), 'Runs tests');
    await typeInto(q('instructions') as HTMLTextAreaElement, 'Run them.');
    await choose('agent-editor-model', 'sonnet');
    await choose('agent-editor-mcp-add', 'github');
    await choose('agent-editor-subagents-add', 'reviewer');
    await click(q('agent-editor-skills-add'));
    expect(q('select-option-off')).toBeNull();
    await click(q('select-option-lint'));
    await choose('agent-editor-skills-add', 'git-review');
    await click(q('agent-editor-save'));
    expect(save).toHaveBeenCalledWith('unimux:tester', {
      name: 'tester', description: 'Runs tests', tools: null, model: 'sonnet', color: null, instructions: 'Run them.', extra: {},
      unimux: fields({ provider: 'claude', mcpServers: ['github'], subagents: ['reviewer'], skills: ['lint', 'git-review'] }),
    }, null);
    expect(q('agent-editor')).toBeNull();
  });

  it('gives a new agent a name to show, a job, first tasks and a face', async () => {
    await open({ duplicateOf: 'unimux:reviewer' });
    const face = () => document.querySelector('.catalog-editor__face [data-agent-icon]')!.getAttribute('data-agent-icon');
    const chosen = () => [...document.querySelectorAll('.catalog-editor__face [aria-checked="true"]')].map((el) => el.getAttribute('aria-label'));
    // What fits the name is shown as chosen, and a click on it keeps it.
    expect([face(), chosen()[0]]).toEqual(['owl', 'Octopus']);
    await click(q('face-bear'));
    await click(q('face-color-3'));
    expect([face(), chosen()]).toEqual(['bear', ['Cube', 'Color 3']]);
    await typeInto(field('agent-editor-display-name'), 'My reviewer');
    await typeInto(field('agent-editor-job'), 'Reads diffs');
    await typeInto(field('agent-editor-starters'), '1\n2\n3\n4');
    await click(q('agent-editor-save'));
    expect([save.mock.calls.length, document.activeElement]).toEqual([0, q('agent-editor-starters')]);
    expect(q('agent-editor').textContent).toContain('At most 3 tasks');
    await typeInto(field('agent-editor-starters'), 'Check my changes\n\nCheck the branch\n');
    await click(q('agent-editor-save'));
    expect(save.mock.calls[0][1]).toEqual({
      ...files[0].def, name: 'reviewer-2', unimux: { ...files[0].def.unimux, icon: 'bear', color: expect.any(String), displayName: 'My reviewer', title: 'Reads diffs', starters: ['Check my changes', 'Check the branch'] },
    });
  });

  it('gives a copy a name of its own to show', async () => {
    files = [entry('unimux:reviewer', {}, { unimux: fields({ displayName: 'My reviewer', starters: ['x'] }) })];
    await open({ duplicateOf: 'unimux:reviewer' });
    expect(field('agent-editor-display-name').value).toBe('My reviewer (2)');
    expect(field('agent-editor-starters').value).toBe('x');
  });

  it('leaves what the panel beside the chat changes to the panel', async () => {
    const shown = () => ['agent-editor-provider', 'agent-editor-model', 'agent-editor-permission-ask', 'agent-editor-skills', 'face-bear'].filter(q);
    await open({ agentRef: 'unimux:reviewer' });
    const labels = () => [...q('agent-editor').querySelectorAll('.catalog-editor__fields > .ui-field > .ui-field__label')].slice(0, 3).map((el) => el.textContent);
    // Each value has the name it has in the panel.
    expect([shown(), labels(), !!q('agent-editor-mcp')]).toEqual([[], ['What it helps with', 'Name', 'What it does'], true]);
    await click(q('agent-editor-cancel'));
    files.push(entry('unimux:titled', {}, { unimux: fields({ title: 'Reviews' }) }));
    await open({ agentRef: 'unimux:titled' });
    expect(labels()).toEqual(['Description for other agents', 'Name', 'What it helps with']);
    await click(q('agent-editor-cancel'));
    // The panel writes no model and no permissions into the file of a project.
    files.push(entry('project:p:deploy'));
    await open({ agentRef: 'project:p:deploy' });
    expect(shown()).toEqual(['agent-editor-provider', 'agent-editor-model', 'agent-editor-permission-ask']);
    await click(q('agent-editor-cancel'));
    await open({ duplicateOf: 'unimux:reviewer' });
    expect(shown()).toHaveLength(5);
  });

  it('speaks of servers only to a user who has some', async () => {
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, mcpServers: [] } })));
    files.push(entry('unimux:old', {}, { unimux: fields({ mcpServers: ['github'] }) }));
    await open({ agentRef: 'unimux:reviewer' });
    expect([q('agent-editor-mcp'), q('agent-editor').textContent!.includes('MCP')]).toEqual([null, false]);
    await click(q('agent-editor-cancel'));
    await open({ agentRef: 'unimux:old' });
    expect(q('agent-editor-mcp').textContent).toContain('github');
  });

  it('saves an edited file with its hash and everything it does not show', async () => {
    await open({ agentRef: 'unimux:reviewer' });
    expect(q('agent-editor-name')).toBeNull();
    await typeInto(field('agent-editor-description'), 'Reviews diffs');
    await press(field('agent-editor-description'), 'Enter', { ctrlKey: true, code: 'Enter' });
    expect(save).toHaveBeenCalledWith('unimux:reviewer', { ...files[0].def, description: 'Reviews diffs' }, 'unimux:reviewer#1');
    expect(q('agent-editor')).toBeNull();
  });

  it('keeps the typed text on a conflict until the user loads the file', async () => {
    await open({ agentRef: 'unimux:reviewer' });
    await typeInto(field('agent-editor-description'), 'mine');
    save.mockResolvedValue({ ok: false, code: 'conflict' });
    files = [{ ...files[0], hash: 'other', def: { ...files[0].def, description: 'theirs' } }];
    await changed();
    expect(field('agent-editor-description').value).toBe('mine');
    await click(q('agent-editor-save'));
    expect(q('agent-editor-conflict').textContent).toContain('The file changed outside unimux.');
    expect(field('agent-editor-description').value).toBe('mine');
    await click(q('agent-editor-reload'));
    expect(field('agent-editor-description').value).toBe('theirs');
    expect(q('agent-editor-conflict')).toBeNull();
  });

  it('marks only the skills the catalog does not know, not those of another project', async () => {
    const problems = [{ code: 'unknownSkill' as const, field: 'unimux.skills', detail: 'gone' }];
    files = [entry('unimux:reviewer', { problems }, { unimux: fields({ skills: ['lint', 'of-project-b', 'gone'] }) })];
    await open({ duplicateOf: 'unimux:reviewer' });
    const marked = [...q('agent-editor-skills').querySelectorAll('[title^="Not found"]')].map((el) => el.getAttribute('title'));
    expect(marked).toEqual(['Not found: gone']);
  });

  it('calls a ready skill as its page does, and writes the name of its folder', async () => {
    const { skillChoice } = await load('catalog/skillChoice');
    const { starterSkill } = await load('starterGallery/content/skills');
    const ready = { ...skill('user:bug-report', false), description: starterSkill('bug-report').description };
    const { options, notes, nameOf } = skillChoice({ skills: ['bug-report'], scope: 'unimux' }, null, [ready, skill('user:lint')]);
    expect([options, options.map(nameOf)]).toEqual([['bug-report', 'lint'], ['Bug report', 'lint']]);
    expect(notes[0]).toContain('Bug report');
  });

  it('says what the chosen skills mean, and which of them the agent does not get', async () => {
    files = [entry('unimux:reviewer', {}, { unimux: fields({ skills: ['lint', 'off', 'of-project-b'] }) })];
    await open({ duplicateOf: 'unimux:reviewer' });
    const hint = () => q('agent-editor-skills').querySelector('.ui-field__hint')!;
    expect(hint().textContent).toBe('The agent gets the list of them when a new conversation starts and uses them when they fit the task. It may see other skills too. '
      + 'Disabled, so the agent does not get them: off. Not available here: of-project-b. The agent gets them in projects that have skills with these names.');
    expect(q('agent-editor-skills-add').getAttribute('aria-describedby')).toContain(hint().id);
    for (const name of ['off', 'of-project-b']) await click(q('agent-editor-skills').querySelector(`[aria-label="Remove: ${name}"]`)!);
    expect(hint().textContent).toMatch(/other skills too\.$/);
  });

  it('follows the file while nothing was typed', async () => {
    await open({ agentRef: 'unimux:reviewer' });
    files = [{ ...files[0], hash: 'other', def: { ...files[0].def, description: 'theirs' } }];
    await changed();
    expect(field('agent-editor-description').value).toBe('theirs');
  });

  it('asks before it drops changes', async () => {
    await open({ agentRef: 'unimux:reviewer' });
    await typeInto(field('agent-editor-description'), 'mine');
    await click(q('agent-editor-cancel'));
    await click(q('confirm-cancel'));
    expect(field('agent-editor-description').value).toBe('mine');
    await click(q('agent-editor-cancel'));
    await click(q('confirm-ok'));
    expect(q('agent-editor')).toBeNull();
  });

  it('turns its Save button only while it saves, not behind the question about removing', async () => {
    await open({ agentRef: 'unimux:reviewer' });
    const saveButton = () => { const button = q('agent-editor-save') as HTMLButtonElement; return [button.disabled, button.getAttribute('aria-busy')]; };
    await click(q('agent-editor-menu'));
    await click(q('agent-menu-remove'));
    await settle();
    expect(q('dialog-confirm')).not.toBeNull();
    expect(saveButton()).toEqual([true, null]);
    await click(q('confirm-cancel'));
    await settle();
    expect(saveButton()).toEqual([false, null]);
    save.mockReturnValue(new Promise(() => undefined));
    await click(q('agent-editor-save'));
    expect(saveButton()).toEqual([true, 'true']);
  });

  it('shows a built-in agent read-only and copies it', async () => {
    await open({ agentRef: 'builtin:codex' });
    expect([q('agent-editor-save'), q('agent-editor-menu'), q('agent-editor-remove')]).toEqual([null, null, null]);
    await click(q('agent-editor-duplicate'));
    await vi.waitFor(async () => { await settle(); expect(field('agent-editor-name')?.value).toBe('codex-2'); });
    await typeInto(field('agent-editor-name'), 'my-codex');
    await click(q('agent-editor-save'));
    expect(save.mock.calls[0][0]).toBe('unimux:my-codex');
    expect(save.mock.calls[0][1].unimux).toMatchObject({ provider: 'codex' });
    expect(save.mock.calls[0][2]).toBeNull();
  });

  it('asks before full access, and gives an agent of the project no more than the default', async () => {
    await open({ duplicateOf: 'unimux:reviewer' });
    await click(q('agent-editor-permission-full'));
    expect(document.activeElement).toBe(q('confirm-cancel'));
    await click(q('confirm-cancel'));
    expect(q('agent-editor-permission-full').getAttribute('aria-checked')).toBe('false');
    await click(q('agent-editor-permission-full'));
    await click(q('confirm-ok'));
    await click(q('agent-editor-save'));
    expect(save.mock.calls[0][1].unimux.permission).toBe('full');
    files = [entry('project:p:deploy')];
    await open({ agentRef: 'project:p:deploy' });
    const offered = () => ['ask', 'auto', 'full'].filter((level) => q(`agent-editor-permission-${level}`));
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { defaultPermission: 'ask', permissionChosen: true } } })));
    expect(offered()).toEqual(['ask']);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { defaultPermission: 'auto' } } })));
    expect(offered()).toEqual(['ask', 'auto']);
  });

  it('saves what was typed before it makes a copy, and goes on with the copy', async () => {
    await open({ agentRef: 'unimux:reviewer' });
    await typeInto(field('agent-editor-description'), 'mine');
    duplicate.mockImplementation(async () => {
      files.push(entry('project:p:reviewer', {}, { description: 'mine' }));
      return { ok: true, entry: files.at(-1) };
    });
    await click(q('agent-editor-menu'));
    await click(q('agent-menu-save-project'));
    expect(save.mock.calls[0][1].description).toBe('mine');
    expect(q('dialog-confirm').textContent).toContain('Claude Code will load this agent in every session in this project.');
    expect(duplicate).not.toHaveBeenCalled();
    await click(q('confirm-ok'));
    expect(duplicate).toHaveBeenCalledWith('unimux:reviewer', 'reviewer', 'project', 'p');
    await vi.waitFor(async () => { await settle(); expect(q('agent-editor')?.textContent).toContain('C:\\project\\reviewer.md'); });
  });
});
