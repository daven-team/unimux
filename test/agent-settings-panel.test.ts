// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry, UnimuxAgentFields } from '../src/shared/catalog';
import type { SkillEntry } from '../src/shared/skills';
import { axeViolations, blur, mount, press, typeInto, type Mounted } from './helpers/dom';

// CodeMirror needs a layout; a plain field stands in for it. Like the editor it shows its keys to its page first and takes Ctrl+Enter for a new line.
vi.mock('../src/renderer/src/components/LazyTextCodeEditor', async () => {
  const { createElement, useEffect, useRef } = await import('react');
  type Props = { value: string; onChange: (text: string) => void; ariaLabel: string; autoFocus?: boolean; onKeyDown?: (e: unknown) => void; onApi?: (api: { focus: () => void } | null) => void };
  return {
    LazyTextCodeEditor: ({ value, onChange, ariaLabel, autoFocus, onKeyDown, onApi }: Props) => {
      const field = useRef<HTMLTextAreaElement>(null);
      useEffect(() => {
        if (autoFocus) field.current!.focus();
        onApi?.({ focus: () => field.current!.focus() });
        return () => onApi?.(null);
      }, []);
      return createElement('textarea', { ref: field, 'data-testid': 'instructions', value, 'aria-label': ariaLabel, onChange: (e: { target: { value: string } }) => onChange(e.target.value),
        onKeyDownCapture: onKeyDown, onKeyDown: (e: { key: string; ctrlKey: boolean; preventDefault: () => void }) => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); onChange(`${value}\n`); } } });
    },
  };
});

const OWN = 'unimux:helper';
const PROJECT = 'project:p:helper';
const fields = (o: Partial<UnimuxAgentFields> = {}): UnimuxAgentFields => ({
  provider: 'claude', model: null, effort: null, permission: 'ask', skills: [], mcpServers: [], icon: null, color: null, displayName: null, title: null, starters: [], subagents: [], strictMcp: null, extra: { budget: 5 }, ...o,
});
function entry(agentRef: string, unimux: Partial<UnimuxAgentFields> = {}, def: Partial<AgentDefinition> = {}, o: Partial<AgentEntry> = {}): AgentEntry {
  const [scope, ...rest] = agentRef.split(':');
  const name = rest.at(-1)!;
  return {
    agentRef, scope: scope as AgentEntry['scope'], projectId: scope === 'project' ? rest[0] : null, path: scope === 'builtin' ? null : `C:\\${scope}\\${name}.md`, hash: 'h1',
    def: { name, description: 'Reads diffs', tools: ['Read'], model: null, color: null, instructions: '# You read diffs.\nSlowly.', unimux: fields(unimux), extra: { maxTurns: 5 }, ...def },
    readByClaude: scope === 'project', problems: [], editable: scope !== 'builtin', ...o,
  };
}
const skill = (name: string, enabled = true): SkillEntry => ({
  skillRef: `user:${name}`, scope: 'user', projectId: null, name, description: '', path: '', hash: 'h', enabled, readBy: ['claude'], mirrors: [], usedBy: [], problems: [],
});
const BUILTIN = [entry('builtin:claude'), entry('builtin:codex', { provider: 'codex' })];

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let store: any; let ui: any; let index: any; let panel: any; let unsaved: any; let openAgentSettings: any; let Header: any; let AgentTab: any; let feed: any; let hosts: any[];
let mounted: Mounted;
let files: AgentEntry[] = [];
let count = 0;
let routines: any[] = [];
let channels: any[] = [];
const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
const listSkills = vi.fn(); const save = vi.fn(); const setModel = vi.fn(); const setPermission = vi.fn(); const remove = vi.fn(); const saveRoutine = vi.fn(); const saveChannel = vi.fn();

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const field = (testId: string) => q(testId) as HTMLInputElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
/** Opens a page of the panel, from another one or from its rows. */
const go = async (page: string) => { if (q('agent-panel-back')) { await click(q('agent-panel-back')); await settle(); } await click(q(`agent-panel-${page}`)); await settle(); };
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const pick = async (trigger: string, option: string) => { await click(q(trigger)); await click(q(option)); await settle(); };
const changed = async () => { await act(async () => { for (const cb of listeners['catalog:changed'] ?? []) cb(); }); await settle(); };
/** The rows by the name of their card. */
const shownRows = () => Object.fromEntries([...document.querySelectorAll('.ui-row-card')].map((card) => [
  card.querySelector('h4')?.textContent ?? '', [...card.querySelectorAll('.ui-item')].map((row) => [row.querySelector('.ui-item-title')!.textContent, row.querySelector('.ui-item-value, .ui-item-meta')?.textContent].filter(Boolean).join(': ')),
]));
const routine = (id: string, agentRef: string, enabled = true) => ({
  id, name: id, enabled, target: { kind: 'agent', agentRef, projectId: 'p' }, prompt: 'x', schedule: { kind: 'daily', time: '07:30' }, timezone: 'local', nextRuns: [], lastRun: null,
});
const VIEWS = [['claude', 'Claude'], ['codex', 'Codex'], ['pi', 'Pi']].map(([id, displayName]) => ({ id, displayName, status: 'connected', enabled: true, signedIn: true, agentReady: true, runningSessions: 0, updatable: true }));
/** The file as it is on the disk. */
const disk = (agentRef = OWN) => files.find((f) => f.agentRef === agentRef)!;
const write = (agentRef: string, def: Partial<AgentDefinition>, hash: string) => { files = files.map((f) => (f.agentRef === agentRef ? { ...f, hash, def: { ...f.def, ...def } } : f)); };
/** Answers the question about what was typed. */
const answerDrop = async (answer: string | null) => { await act(async () => store.getUi().dialog.onChoose(answer)); await settle(); };
/** Saves wait until they are let go, one by one. */
function holdSaves(): () => Promise<void> {
  const waiting: Array<() => void> = [];
  const answer = save.getMockImplementation()!;
  save.mockImplementation(async (...args) => { await new Promise<void>((resolve) => waiting.push(resolve)); return answer(...args); });
  return async () => { await act(async () => waiting.shift()!()); await settle(); };
}
/** What the question on the screen says. */
const question = () => q('dialog-confirm')?.textContent ?? null;
const ALSO_LATER = 'It also applies to new chats with this agent and to its automations.';
const lastChoice = () => store.getS().settings.agentMode?.lastChoice ?? {};
const threadOf = (agentRef: string, o: object = {}) => ({
  id: `s${++count}`, agentRef, projectId: 'p', cwd: 'C:/p', title: 'T', titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: count, updatedAt: count, archived: false, unread: 0, needsYou: false, ...o,
});
/** What the service says of a chat. */
const tell = (thread: object) => act(async () => { for (const cb of listeners['chat:threads'] ?? []) cb({ upserts: [thread], removed: [] }); });
/** Puts a chat in front, as a click on its row does. */
async function chat(agentRef: string, o: object = {}): Promise<any> {
  const thread = threadOf(agentRef, o);
  await tell(thread);
  await act(async () => ui.useAgentUi.setState({ visibleThreadId: thread.id, draft: null }));
  await settle();
  return thread;
}
async function draft(agentRef: string): Promise<void> {
  await act(async () => ui.openDraft(agentRef, 'p'));
  await settle();
}
const draftNow = () => ui.useAgentUi.getState().draft;

function Front() {
  feed(VIEWS);
  const { visibleThreadId, draft: waiting } = ui.useAgentUi();
  const thread = index.useThread(visibleThreadId) ?? null;
  return React.createElement('div', null, React.createElement('input', { 'data-testid': 'composer' }), (thread || waiting) && React.createElement(Header, { thread, draft: thread ? null : waiting }), React.createElement(AgentTab));
}

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      getUsage: async () => ({ providers: [] }),
      on: (channel: string, cb: () => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      chat: {
        visible: () => undefined, list: async () => [], setModel, setPermission, rename: async () => ({ ok: true }),
        channels: { list: async () => channels, save: saveChannel },
        read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }),
        models: async (id: string) => ({ source: 'known', models: id === 'claude' ? [{ id: 'default', label: 'Default', default: true }, { id: 'big', label: 'Big', efforts: ['low', 'high'] }, { id: 'small', label: 'Small' }] : [{ id: 'gpt', label: 'GPT' }] }),
      },
      providers: { list: async () => VIEWS, secretNames: async () => [] },
      catalog: {
        list: async () => [...BUILTIN, ...files],
        read: async (ref: string) => { const found = files.find((f) => f.agentRef === ref); return found ? { ok: true, entry: found } : { ok: false, code: 'notFound' }; },
        save, remove,
      },
      ledger: { costs: async () => ({}), report: async () => ({ toDay: '', series: [], totals: { tokens: 1_200_000 } }) },
      routines: { list: async () => routines, save: saveRoutine },
      workflows: { list: async () => [] },
      voice: { status: async () => ({ isThere: true, packs: [], languages: [] }), sample: async () => ({ ok: false, fault: 'cancelled' }) },
      skills: { list: listSkills },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  ui = await load('agent/agentUi');
  index = await load('agent/threadIndex');
  panel = await load('shell/rightPanelStore');
  unsaved = await load('shell/unsavedEdits');
  ({ openAgentSettings } = await load('agent/openAgentSettings'));
  ({ ChatHeader: Header } = await load('agent/ChatHeader'));
  AgentTab = (await load('agent/AgentTab')).default;
  feed = (await load('catalog/agentFeed')).useCatalogFeed;
  hosts = [
    (await load('agent/AgentList')).AgentList, (await load('catalog/agentEditorHost')).AgentEditorHost,
    (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost, (await load('ui/Toast')).ToastHost,
  ];
  await (await load('features')).loadFeatures();
  (await load('agent/providerReady')).noteProviderViews(VIEWS);
  await index.initThreadIndex();
  panel.setChatOpen(true);
  await load('catalog/AgentEditor');
});

let hash = 1;
beforeEach(async () => {
  listSkills.mockReset().mockResolvedValue([skill('lint'), skill('git-review'), skill('off', false)]);
  for (const f of [setModel, setPermission]) f.mockReset().mockResolvedValue({ ok: true });
  // Like the catalog: only the file that was read is written, and each write gives it another hash.
  save.mockReset().mockImplementation(async (ref: string, def: AgentDefinition, expected: string | null) => {
    if (disk(ref).hash !== expected) return { ok: false, code: 'conflict' };
    write(ref, def, `h${++hash}`);
    return { ok: true, entry: disk(ref) };
  });
  routines = [];
  channels = [];
  saveChannel.mockReset().mockImplementation(async (channel: any) => { channels = channels.map((c) => (c.id === channel.id ? channel : c)); return { ok: true, channel }; });
  saveRoutine.mockReset().mockResolvedValue({ ok: true });
  files = [entry(OWN), entry(PROJECT)];
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null, composerSeed: null });
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en', appMode: 'agent', agentMode: undefined, providers: undefined },
    projects: [{ ...s.projects[0], id: 'p', name: 'P', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }],
    activeProjectId: 'p',
  }));
  mounted = await mount(React.createElement('div', null, ...[...hosts, Front].map((part, i) => React.createElement(part, { key: i }))));
  await changed();
});
afterEach(async () => {
  await act(async () => { for (const ref of [OWN, PROJECT]) await (await load('catalog/agentFile')).forgetTyped(ref); });
  await mounted.unmount();
  for (const cb of listeners['chat:threads'] ?? []) cb({ upserts: [], removed: Array.from({ length: count }, (_, i) => `s${i + 1}`) });
});

describe('the agent of the user', () => {
  it('shows who it is and its settings, each with what is chosen', async () => {
    write(OWN, { unimux: fields({ skills: ['lint'], permission: 'auto', displayName: 'Ada', starters: ['One', 'Two'] }) }, 'h0');
    routines = [routine('r1', OWN), routine('r2', OWN, false), routine('r3', 'builtin:claude')];
    await chat(OWN);
    expect([q('agent-panel').querySelector('h3')!.textContent, q('agent-panel').querySelector('.agent-panel__line')!.textContent]).toEqual(['Ada', 'Reads diffs']);
    // The permissions are those of the chat.
    expect(shownRows()).toEqual({
      Work: ['Model: Default model', 'Permissions: Asks', 'At the limit: Asks'],
      'Who it is': ['Name and look', 'Instructions', 'Skills: 1', 'First tasks: 2'],
      'Day to day': ['Automations: 1', 'Files', 'Voice: Default', 'Notifications', 'Show results of threads', 'Usage, 30 days: 1.2M'],
      'This chat': ['More'],
    });
    expect(q('agent-panel').querySelector('.ui-button--primary')).toBeNull();
    expect(await axeViolations(q('agent-panel'))).toEqual([]);
  });

  it('writes each row by itself when it is left, and nothing but its key', async () => {
    await chat(OWN);
    const before = disk().def;
    const own = before.unimux!;
    await go('face');
    const step = async (part: Partial<UnimuxAgentFields>, def: Partial<AgentDefinition> = {}) => {
      await settle();
      expect(disk().def).toEqual({ ...before, ...def, unimux: { ...own, ...part } });
    };
    await typeInto(field('agent-panel-name'), 'Ada');
    expect(save).not.toHaveBeenCalled();
    await blur(q('agent-panel-name'));
    await step({ displayName: 'Ada' });
    await typeInto(field('agent-panel-purpose'), 'Reads\nall diffs');
    await press(q('agent-panel-purpose'), 'Enter', { shiftKey: true });
    expect(save).toHaveBeenCalledTimes(1);
    await press(q('agent-panel-purpose'), 'Enter');
    const text = { description: 'Reads\nall diffs' };
    await step({ displayName: 'Ada' }, text);
    await click(q('face-bear'));
    await step({ displayName: 'Ada', icon: 'bear' }, text);
    expect(await axeViolations(q('agent-panel-page'))).toEqual([]);
    await go('skills');
    await click(q('agent-panel-skill-add'));
    expect(q('select-option-off')).toBeNull();
    await click(q('select-option-lint'));
    await step({ displayName: 'Ada', icon: 'bear', skills: ['lint'] }, text);
    expect(await axeViolations(q('agent-panel-page'))).toEqual([]);
    await click(q('agent-panel-page').querySelector('[aria-label="Remove: lint"]')!);
    await step({ displayName: 'Ada', icon: 'bear' }, text);
    // Leaving a row that was not changed writes nothing.
    await go('look');
    save.mockClear();
    await blur(q('agent-panel-name'));
    await blur(q('agent-panel-purpose'));
    await settle();
    expect(save).not.toHaveBeenCalled();
  });

  it('sends one request at a time, each with the hash the last one left', async () => {
    await chat(OWN);
    const waiting: Array<() => void> = [];
    const answer = save.getMockImplementation()!;
    save.mockImplementation(async (...args) => { await new Promise<void>((resolve) => waiting.push(resolve)); return answer(...args); });
    await go('face');
    await click(q('face-bear'));
    await click(q('face-owl'));
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => waiting.shift()!());
    await settle();
    expect(save.mock.calls.map((call) => call[2])).toEqual(['h1', disk().hash]);
    await act(async () => waiting.shift()!());
    await settle();
    expect([disk().def.unimux!.icon, q('agent-panel-conflict')]).toEqual(['owl', null]);
  });

  it('puts an empty or a dropped text back', async () => {
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), ' ');
    await blur(q('agent-panel-name'));
    await settle();
    await typeInto(field('agent-panel-purpose'), 'x');
    await press(q('agent-panel-purpose'), 'Escape');
    expect([field('agent-panel-name').value, field('agent-panel-purpose').value, save.mock.calls.length]).toEqual(['helper', 'Reads diffs', 0]);
  });

  it('saves what was typed when another chat comes in front', async () => {
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), 'Ada');
    await chat('builtin:claude');
    expect(disk().def.unimux!.displayName).toBe('Ada');
  });

  it('changes the sentence it shows, and instructions that said the same with it', async () => {
    write(OWN, { instructions: 'Reads diffs', unimux: fields() }, 'h1');
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-purpose'), 'Reads code');
    await blur(q('agent-panel-purpose'));
    await settle();
    expect(disk().def).toMatchObject({ description: 'Reads code', instructions: 'Reads code', unimux: { title: null } });
    write(OWN, { description: 'For other agents', unimux: fields({ title: 'Reviewer' }) }, 'theirs');
    await changed();
    expect([field('agent-panel-purpose').value, field('agent-panel-purpose').maxLength]).toEqual(['Reviewer', 80]);
    await typeInto(field('agent-panel-purpose'), 'Tester');
    await blur(q('agent-panel-purpose'));
    await settle();
    // Its own instructions stay.
    expect(disk().def).toMatchObject({ description: 'For other agents', instructions: 'Reads code', unimux: { title: 'Tester' } });
  });

  it('opens the instructions over the whole panel and saves them with a button', async () => {
    await chat(OWN);
    await click(q('agent-panel-instructions'));
    expect([q('agent-panel'), (q('agent-panel-save') as HTMLButtonElement).disabled]).toEqual([null, true]);
    await typeInto(field('instructions'), 'Read them twice.');
    expect(await axeViolations(q('agent-panel-writing'))).toEqual([]);
    // Closing the window would lose it, so it asks.
    expect(unsaved.unsavedTexts()).toEqual(['Unsaved settings of the agent: helper']);
    await click(q('agent-panel-back'));
    await answerDrop(null);
    expect(field('instructions').value).toBe('Read them twice.');
    await click(q('agent-panel-save'));
    await settle();
    expect([disk().def.instructions, q('agent-panel-writing'), document.activeElement]).toEqual(['Read them twice.', null, q('agent-panel-instructions')]);
    await click(q('agent-panel-instructions'));
    await typeInto(field('instructions'), 'x');
    await press(q('instructions'), 'Escape');
    await answerDrop('yes');
    await settle();
    expect([disk().def.instructions, q('agent-panel-writing')]).toEqual(['Read them twice.', null]);
  });

  it('saves the instructions with the key of every other window, and once', async () => {
    await chat(OWN);
    for (const [at, text] of [['instructions', 'By key'], ['agent-panel-save', 'By key again']]) {
      await click(q('agent-panel-instructions'));
      await typeInto(field('instructions'), text);
      save.mockClear();
      await press(q(at), 'Enter', { ctrlKey: true, code: 'Enter' });
      await settle();
      expect([disk().def.instructions, q('agent-panel-writing'), save.mock.calls.length]).toEqual([text, null, 1]);
    }
  });

  it('says why a text of a ready agent is not shown as it was typed', async () => {
    const made = (displayName: string) => fields({ from: 'code-reviewer', displayName });
    write(OWN, { unimux: made('Recenzent') }, 'h1');
    // The catalog shows such a text in the language of the app, and keeps the one of the file when it is typed in another.
    const shows = (e: AgentEntry): AgentEntry => ({ ...e, shown: e.def.unimux!.displayName === 'Recenzent' ? { name: 'Reviewer' } : undefined });
    files = files.map((f) => (f.agentRef === OWN ? shows(f) : f));
    const hint = () => q('agent-panel-page').querySelector('.ui-field__hint')?.textContent;
    await chat(OWN);
    await go('look');
    for (const [text, said, isSaid] of [['Recenzent', 'Reviewer', true], ['Ada', 'Ada', false]] as const) {
      await typeInto(field('agent-panel-name'), text);
      expect([field('agent-panel-name').value, hint()]).toEqual([text, undefined]);
      if (text === 'Ada') files = files.map((f) => ({ ...f, shown: undefined }));
      await blur(q('agent-panel-name'));
      await settle();
      expect([field('agent-panel-name').value, hint()?.startsWith('This text belongs to the ready agent')]).toEqual([said, isSaid || undefined]);
    }
    expect(await axeViolations(q('agent-panel-page'))).toEqual([]);
  });

  it('keeps the typed text on a conflict until the file is read again', async () => {
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), 'Mine');
    write(OWN, { unimux: fields({ displayName: 'Theirs' }) }, 'theirs');
    await blur(q('agent-panel-name'));
    await settle();
    expect(q('agent-panel-conflict').textContent).toContain('The file changed outside unimux.');
    expect([field('agent-panel-name').value, disk().def.unimux!.displayName]).toEqual(['Mine', 'Theirs']);
    // The other rows go on, and nothing goes over what somebody else wrote.
    await click(q('face-bear'));
    await go('permission');
    await click(q('chat-permission-auto'));
    await settle();
    expect(disk().def.unimux).toMatchObject({ icon: 'bear', permission: 'auto', displayName: 'Theirs' });
    expect(q('agent-panel-conflict').textContent).toContain('Loading the file discards them.');
    await click(q('agent-panel-reload'));
    await settle();
    expect([q('agent-panel-conflict'), document.activeElement]).toEqual([null, q('agent-panel-look')]);
    await go('look');
    expect(field('agent-panel-name').value).toBe('Theirs');
  });

  it('has no conflict any more once the typed text is dropped', async () => {
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), 'Mine');
    write(OWN, { unimux: fields({ displayName: 'Theirs' }) }, 'theirs');
    await blur(q('agent-panel-name'));
    await settle();
    expect(q('agent-panel-conflict')).not.toBeNull();
    await press(q('agent-panel-name'), 'Escape');
    expect([field('agent-panel-name').value, q('agent-panel-conflict')]).toEqual(['Theirs', null]);
  });

  it('takes a file whose other keys changed without a word for no conflict', async () => {
    await chat(OWN);
    await click(q('agent-panel-instructions'));
    await typeInto(field('instructions'), 'An hour of work');
    write(OWN, { description: 'Theirs' }, 'theirs');
    await click(q('agent-panel-save'));
    await settle();
    expect(disk().def).toMatchObject({ description: 'Theirs', instructions: 'An hour of work' });
    expect([q('agent-panel-conflict'), q('agent-panel-writing')]).toEqual([null, null]);
  });

  it('asks before typed instructions go for those of the file, and saves nothing over them', async () => {
    await chat(OWN);
    await click(q('agent-panel-instructions'));
    await typeInto(field('instructions'), 'An hour of work');
    write(OWN, { instructions: 'Theirs' }, 'theirs');
    await click(q('agent-panel-save'));
    await settle();
    expect([q('agent-panel-conflict').textContent!.includes('Loading the file discards them.'), (q('agent-panel-save') as HTMLButtonElement).disabled]).toEqual([true, true]);
    await click(q('agent-panel-reload'));
    await answerDrop(null);
    expect(field('instructions').value).toBe('An hour of work');
    await click(q('agent-panel-reload'));
    await answerDrop('yes');
    expect([field('instructions').value, disk().def.instructions, q('agent-panel-conflict')]).toEqual(['Theirs', 'Theirs', null]);
    expect(document.activeElement).toBe(q('instructions'));
  });

  it('keeps typed instructions while the file is away, and saves them once it is back', async () => {
    await chat(OWN);
    await click(q('agent-panel-instructions'));
    await typeInto(field('instructions'), 'An hour of work');
    const away = files;
    files = [];
    await changed();
    expect([field('instructions').value, q('agent-panel-error').textContent, (q('agent-panel-save') as HTMLButtonElement).disabled]).toEqual(['An hour of work', 'This agent is gone', true]);
    await typeInto(field('instructions'), 'Two hours of work');
    expect(unsaved.unsavedTexts()).toHaveLength(1);
    files = away;
    await changed();
    expect([field('instructions').value, q('agent-panel-error')]).toEqual(['Two hours of work', null]);
    await click(q('agent-panel-save'));
    await settle();
    expect(disk().def.instructions).toBe('Two hours of work');
  });

  it('asks nobody about the text of an agent the user removed', async () => {
    await chat(OWN);
    await click(q('agent-panel-instructions'));
    await typeInto(field('instructions'), 'An hour of work');
    window.mc.chat.removalFacts = vi.fn(async () => ({ ok: true as const, facts: { plan: 'p', projects: [], routines: [], workflows: [], paused: [], groups: [], providers: [], worktrees: [], chats: 0, archived: 0, working: 0, asking: 0, queued: 0, files: 0, bytes: 0, waits: 0, cards: 0 } }));
    window.mc.chat.removeForGood = vi.fn(async () => { files = []; return { ok: true as const, answer: { left: [] } }; });
    const { removeAgent } = await load('catalog/agentRemoval');
    await act(async () => { expect(await removeAgent(OWN, async () => true)).toBe(true); });
    await changed();
    expect([unsaved.unsavedTexts(), q('agent-panel-writing')]).toEqual([[], null]);
  });

  it('stays open over what was typed while it was saving', async () => {
    await chat(OWN);
    await click(q('agent-panel-instructions'));
    await typeInto(field('instructions'), 'One');
    const letGo = holdSaves();
    await click(q('agent-panel-save'));
    await typeInto(field('instructions'), 'One two');
    await letGo();
    expect([disk().def.instructions, field('instructions')?.value]).toEqual(['One', 'One two']);
    await click(q('agent-panel-save'));
    await letGo();
    expect([disk().def.instructions, q('agent-panel-writing')]).toEqual(['One two', null]);
  });

  it('gives kept instructions no focus when the chat begins or comes back', async () => {
    await draft(OWN);
    await click(q('agent-panel-instructions'));
    expect(document.activeElement).toBe(q('instructions'));
    await typeInto(field('instructions'), 'half');
    const editor = q('instructions');
    q('composer').focus();
    await chat(OWN);
    // The first message takes nothing away from the panel.
    expect([document.activeElement, q('instructions')]).toEqual([q('composer'), editor]);
    await chat('builtin:claude');
    await chat(OWN);
    expect([field('instructions').value, document.activeElement]).toEqual(['half', q('composer')]);
  });

  it('removes two skills in a row while the first one is still being saved', async () => {
    write(OWN, { unimux: fields({ skills: ['lint', 'git-review'] }) }, 'h1');
    await chat(OWN);
    await go('skills');
    const letGo = holdSaves();
    const cross = (name: string) => q('agent-panel-page').querySelector<HTMLElement>(`[aria-label="Remove: ${name}"]`)!;
    await click(cross('lint'));
    await click(cross('git-review'));
    await letGo();
    await letGo();
    expect(disk().def.unimux!.skills).toEqual([]);
  });

  it('gives the focus of a removed skill to the next one, then to what is left', async () => {
    write(OWN, { unimux: fields({ skills: ['lint', 'gone'] }) }, 'h1');
    files = files.map((f) => ({ ...f, problems: [{ code: 'unknownSkill' as const, field: 'unimux.skills', detail: 'gone' }] }));
    listSkills.mockResolvedValue([]);
    await chat(OWN);
    await go('skills');
    const removeByKey = async (name: string) => {
      const cross = q('agent-panel-page').querySelector<HTMLElement>(`[aria-label="Remove: ${name}"]`)!;
      cross.focus();
      await click(cross);
      await settle();
    };
    await removeByKey('lint');
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Remove: gone');
    await removeByKey('gone');
    expect(document.activeElement).toBe(q('agent-panel-back'));
  });

  it('shows the skills it has also when the list of all cannot be read', async () => {
    write(OWN, { unimux: fields({ skills: ['lint'] }) }, 'h1');
    listSkills.mockRejectedValue(new Error('io'));
    await chat(OWN);
    await go('skills');
    expect(q('agent-panel-page').textContent).toContain('lint');
    expect(q('agent-panel-page').textContent).not.toContain('Not available here');
    expect(await axeViolations(q('agent-panel-page'))).toEqual([]);
    listSkills.mockResolvedValue([skill('lint'), skill('git-review')]);
    await click(q('agent-panel-skills-error').querySelector('button')!);
    await settle();
    expect([q('agent-panel-skills-error'), !!q('agent-panel-skill-add'), document.activeElement]).toEqual([null, true, q('agent-panel-back')]);
  });

  it('changes the permissions in no file where only something else was changed', async () => {
    write(OWN, { unimux: fields({ permission: 'readOnly' }) }, 'h1');
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), 'Ada');
    await blur(q('agent-panel-name'));
    await settle();
    expect(disk().def.unimux).toMatchObject({ displayName: 'Ada', permission: 'readOnly' });
  });

  it('follows the file while a field is typed into, unless the same key changed', async () => {
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), 'Mine');
    write(OWN, { description: 'Theirs' }, 'theirs');
    await changed();
    expect([field('agent-panel-name').value, field('agent-panel-purpose').value]).toEqual(['Mine', 'Theirs']);
    await blur(q('agent-panel-name'));
    await settle();
    expect(disk().def).toMatchObject({ description: 'Theirs', unimux: { displayName: 'Mine' } });
    await typeInto(field('agent-panel-name'), 'Mine again');
    write(OWN, { unimux: fields({ displayName: 'Theirs' }) }, 'theirs 2');
    await changed();
    await blur(q('agent-panel-name'));
    await settle();
    expect([!!q('agent-panel-conflict'), field('agent-panel-name').value, disk().def.unimux!.displayName]).toEqual([true, 'Mine again', 'Theirs']);
  });

  it('has what else can be done with it in its menu and in its editor', async () => {
    await chat(OWN);
    await click(q('agent-panel-menu'));
    expect([...document.querySelectorAll('[data-testid^="agent-menu-"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['agent-menu-cell', 'agent-menu-duplicate', 'agent-menu-save-project', 'agent-menu-save-user', 'agent-menu-remove']);
    await press(document.activeElement!, 'Escape');
    expect(q('agent-panel-editor')).toBeNull();
    await click(q('agent-panel-advanced'));
    await click(q('agent-panel-editor'));
    await vi.waitFor(async () => { await settle(); expect(q('agent-editor')).not.toBeNull(); });
  });
});

describe('the model and the permissions', () => {
  it('are the same here and in the head of the chat', async () => {
    const thread = await chat(OWN);
    await pick('chat-model', 'model-option-big');
    expect(setModel).toHaveBeenLastCalledWith(thread.id, { model: 'big', effort: null });
    expect(lastChoice()[OWN]).toMatchObject({ model: 'big' });
    expect(save).not.toHaveBeenCalled();
    await tell({ ...thread, model: 'big', permission: 'auto' });
    expect([q('agent-panel-model').textContent, q('agent-panel-permission').textContent]).toEqual([expect.stringContaining('Big'), 'PermissionsAuto']);
    await draft(OWN);
    expect(q('agent-panel-model').textContent).toContain('Big');
  });

  it('chosen here go into the file of an own agent and into the chat, and end what was chosen before', async () => {
    const thread = await chat(OWN);
    const before = disk().def;
    await pick('chat-model', 'model-option-small');
    await press(document.activeElement!, 'Escape');
    expect(lastChoice()[OWN]).toBeDefined();
    await pick('agent-panel-model', 'model-option-big');
    expect(setModel).toHaveBeenLastCalledWith(thread.id, { model: 'big', effort: null });
    // Claude Code reads the model of its agents there.
    expect(disk().def).toEqual({ ...before, model: 'big' });
    expect(lastChoice()[OWN]).toBeUndefined();
    await press(document.activeElement!, 'Escape');
    await pick('agent-panel-permission', 'chat-permission-auto');
    expect(setPermission.mock.calls).toEqual([[thread.id, 'auto']]);
    expect(disk().def).toEqual({ ...before, model: 'big', unimux: { ...before.unimux, permission: 'auto' } });
  });

  it('move the file to a provider that asks nobody only after a question', async () => {
    write(OWN, { unimux: fields({ permission: 'auto' }) }, 'h1');
    await changed();
    await draft(OWN);
    await click(q('agent-panel-model'));
    await click(q('model-provider-pi'));
    await settle();
    await click(q('model-option-gpt'));
    expect(question()).toContain(ALSO_LATER);
    await click(q('confirm-cancel'));
    await settle();
    expect([disk().def.unimux!.provider, save.mock.calls.length]).toEqual(['claude', 0]);
  });

  it('ask about the file also when the empty chat has full access already', async () => {
    await draft(OWN);
    await act(async () => ui.useAgentUi.setState({ draft: { ...draftNow(), permission: 'full' } }));
    await click(q('agent-panel-model'));
    await click(q('model-provider-pi'));
    await settle();
    await click(q('model-option-gpt'));
    expect(question()).toContain(ALSO_LATER);
    await click(q('confirm-cancel'));
    await settle();
    expect([disk().def.unimux!.provider, save.mock.calls.length, draftNow().provider]).toEqual(['claude', 0, undefined]);
  });

  it('move an own agent to another provider beside a chat that stays where it is, and back', async () => {
    const thread = await chat(OWN);
    const pickOf = async (provider: string, model: string) => {
      await click(q('agent-panel-model'));
      await click(q(`model-provider-${provider}`));
      await settle();
      await click(q(`model-option-${model}`));
      await settle();
      await changed();
      await click(q('agent-panel-model'));
    };
    await pickOf('codex', 'gpt');
    expect([disk().def.unimux!.provider, disk().def.unimux!.model, setModel.mock.calls.length]).toEqual(['codex', 'gpt', 0]);
    expect(q('agent-panel-new-chats').textContent).toBe('New chats with this agent: Codex, GPT');
    expect(document.body.textContent).toContain('New chats with this agent will start with Codex. This chat stays with Claude Code.');
    await pickOf('claude', 'big');
    expect([disk().def.unimux!.provider, disk().def.model, q('agent-panel-new-chats')]).toEqual(['claude', 'big', null]);
    expect(setModel.mock.calls).toEqual([[thread.id, { model: 'big', effort: null }]]);
    // One that asks nobody needs a yes here too.
    await click(q('agent-panel-model'));
    await click(q('model-provider-pi'));
    await settle();
    await click(q('model-option-gpt'));
    expect(question()).toContain(ALSO_LATER);
    await click(q('confirm-cancel'));
    await settle();
    expect(disk().def.unimux!.provider).toBe('claude');
  });

  it('offer no other provider in a chat whose agent has no file of the user', async () => {
    for (const agentRef of ['builtin:claude', PROJECT]) {
      await chat(agentRef);
      await click(q('agent-panel-model'));
      expect(q('model-provider-codex')).toBeNull();
      await press(document.activeElement!, 'Escape');
    }
  });

  it('keep the picker open while an empty chat goes from one built-in agent to another', async () => {
    await draft('builtin:claude');
    await click(q('agent-panel-model'));
    await click(q('model-provider-codex'));
    await settle();
    await click(q('model-option-gpt'));
    await settle();
    expect([draftNow().agentRef, !!q('model-picker')]).toEqual(['builtin:codex', true]);
  });

  it('that the chat refused do not go into the file', async () => {
    await chat(OWN);
    setModel.mockResolvedValue({ ok: false, code: 'busy' });
    await pick('agent-panel-model', 'model-option-big');
    expect([setModel.mock.calls.length, save.mock.calls.length]).toEqual([1, 0]);
    await press(document.activeElement!, 'Escape');
    setPermission.mockResolvedValue({ ok: false, code: 'busy' });
    await pick('agent-panel-permission', 'chat-permission-auto');
    expect([setPermission.mock.calls.length, save.mock.calls.length]).toEqual([1, 0]);
  });

  it('move an own agent to another provider before its chat began', async () => {
    await draft(OWN);
    await click(q('agent-panel-model'));
    await click(q('model-provider-codex'));
    await settle();
    await click(q('model-option-gpt'));
    await settle();
    expect(disk().def.unimux).toMatchObject({ provider: 'codex', model: 'gpt' });
    expect(draftNow()).toMatchObject({ agentRef: OWN, model: 'gpt' });
  });

  it('ask before full access', async () => {
    const thread = await chat(OWN);
    // In the head it is about this chat alone.
    await click(q('chat-header-menu'));
    await click(q('chat-permission'));
    await click(q('chat-permission-full'));
    expect([question()?.includes('Full access'), question()?.includes(ALSO_LATER)]).toEqual([true, false]);
    await click(q('confirm-cancel'));
    await pick('agent-panel-permission', 'chat-permission-full');
    expect(question()).toContain(ALSO_LATER);
    await click(q('confirm-cancel'));
    expect([setPermission.mock.calls.length, save.mock.calls.length]).toEqual([0, 0]);
    await pick('agent-panel-permission', 'chat-permission-full');
    await click(q('confirm-ok'));
    await settle();
    expect([setPermission.mock.calls, disk().def.unimux!.permission]).toEqual([[[thread.id, 'full']], 'full']);
  });

  it('of a built-in agent and of one from a project count for the chat and write no file', async () => {
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { defaultPermission: 'auto' } } })));
    for (const agentRef of ['builtin:claude', PROJECT]) {
      const thread = await chat(agentRef);
      await pick('agent-panel-model', 'model-option-big');
      expect(setModel).toHaveBeenLastCalledWith(thread.id, { model: 'big', effort: null });
      expect(lastChoice()[agentRef]).toMatchObject({ model: 'big' });
      await press(document.activeElement!, 'Escape');
      await pick('agent-panel-permission', 'chat-permission-auto');
      expect(setPermission).toHaveBeenLastCalledWith(thread.id, 'auto');
    }
    expect(save).not.toHaveBeenCalled();
    await draft('builtin:claude');
    await pick('agent-panel-permission', 'chat-permission-ask');
    expect([draftNow().permission, save.mock.calls.length]).toEqual(['ask', 0]);
  });

  it('of an agent from a project never offer more than the default', async () => {
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { defaultPermission: 'ask', permissionChosen: true } } })));
    await chat(PROJECT);
    expect(q('agent-panel').textContent).toContain('From a project');
    const offered = async () => {
      await click(q('agent-panel-permission'));
      const levels = ['ask', 'auto', 'full'].filter((level) => q(`chat-permission-${level}`));
      await press(document.activeElement!, 'Escape');
      return levels;
    };
    expect(await offered()).toEqual(['ask']);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { defaultPermission: 'auto' } } })));
    expect(await offered()).toEqual(['ask', 'auto']);
  });
});

describe('an agent without a file to change', () => {
  it('that is built in can be the start of an own one', async () => {
    await chat('builtin:claude');
    expect([q('agent-panel-look'), q('agent-panel-skills'), q('agent-panel-instructions'), q('agent-panel-face'), q('agent-panel-menu')]).toEqual([null, null, null, null, null]);
    expect(q('agent-panel').querySelector('h3')!.textContent).toBe('Claude Code');
    expect(await axeViolations(q('agent-panel'))).toEqual([]);
    await click(q('agent-panel-own'));
    await vi.waitFor(async () => { await settle(); expect(field('agent-editor-name')?.value).toBe('claude-2'); });
    // Its window would take the keys of the tests after it.
    await click(q('agent-editor-cancel'));
    await settle();
  });

  it('that is broken says what is wrong and shows no field', async () => {
    files = [entry(OWN, {}, {}, { editable: false, problems: [{ code: 'invalidFrontmatter', field: null, detail: 'line 2' }] })];
    await chat(OWN);
    expect(q('agent-editor-broken').textContent).toContain('The file cannot be read: line 2');
    expect([q('agent-panel-look'), q('agent-panel-skills'), q('agent-panel-menu')]).toEqual([null, null, null]);
    expect(await axeViolations(q('agent-panel'))).toEqual([]);
  });

  it('that is gone says so', async () => {
    await chat(OWN);
    await go('look');
    await typeInto(field('agent-panel-name'), 'Ada');
    files = [];
    await changed();
    expect(q('agent-panel').textContent).toContain('This agent is gone');
    // Nobody is asked about a name for it any more.
    expect(unsaved.unsavedTexts()).toEqual([]);
    expect([q('agent-panel-name'), q('agent-panel-look')]).toEqual([null, null]);
  });
});

describe('the pages of the panel', () => {
  const back = async (from: Element = document.activeElement!) => { await press(from, 'Escape'); await settle(); };
  const here = () => (document.activeElement as HTMLElement).dataset.testid;
  const prefs = (key = OWN) => store.getS().settings.agentMode?.agents?.[key];

  it('open from their row, and Escape gives the focus back to it', async () => {
    await chat(OWN);
    for (const [page, title] of [['look', 'Name and look'], ['skills', 'Skills'], ['starters', 'First tasks'], ['routines', 'Automations'], ['voice', 'Voice'], ['limit', 'At the limit'], ['advanced', 'More']]) {
      await click(q(`agent-panel-${page}`));
      await settle();
      const at = document.activeElement!;
      expect([page, q('agent-panel'), q('agent-panel-page').querySelector('h3')!.textContent, q('agent-panel-page').contains(at)]).toEqual([page, null, title, true]);
      expect(await axeViolations(q('agent-panel-page'))).toEqual([]);
      await back(at);
      expect([q('agent-panel-page'), here()]).toEqual([null, `agent-panel-${page}`]);
    }
  });

  it('put back what was typed with the first Escape, and leave with the next', async () => {
    write(OWN, { unimux: fields({ starters: ['One'] }) }, 'h0');
    await chat(OWN);
    await go('starters');
    q('agent-panel-starter-1').focus();
    await typeInto(field('agent-panel-starter-1'), 'Other');
    await back();
    expect(field('agent-panel-starter-1').value).toBe('One');
    await back();
    expect([here(), save.mock.calls.length]).toEqual(['agent-panel-starters', 0]);
  });

  it('save the first tasks one by one; an empty one goes and the rest moves up', async () => {
    write(OWN, { unimux: fields({ starters: ['One', 'Two', 'Three'] }) }, 'h0');
    await chat(OWN);
    await go('starters');
    const goOn = holdSaves();
    await typeInto(field('agent-panel-starter-1'), '');
    await blur(q('agent-panel-starter-1'));
    // Written while the first one is on its way: it stays what it was made of, wherever that stands then.
    await typeInto(field('agent-panel-starter-2'), 'Two  and\na half');
    await blur(q('agent-panel-starter-2'));
    await goOn();
    await goOn();
    expect(disk().def.unimux!.starters).toEqual(['Two and a half', 'Three']);
    expect([1, 2, 3].map((n) => field(`agent-panel-starter-${n}`).value)).toEqual(['Two and a half', 'Three', '']);
  });

  it('keep a typed first task that the file does not take, until it does', async () => {
    write(OWN, { unimux: fields({ starters: ['One'] }) }, 'h0');
    await chat(OWN);
    await go('starters');
    await typeInto(field('agent-panel-starter-2'), 'A long task');
    const good = files;
    // Somebody breaks the file by hand.
    files = files.map((f) => (f.agentRef === OWN ? { ...f, editable: false, problems: [{ code: 'invalidFrontmatter' as const, field: null, detail: '' }] } : f));
    await changed();
    expect([q('agent-panel-page'), unsaved.unsavedTexts().length]).toEqual([null, 1]);
    files = good;
    await changed();
    await go('starters');
    expect(field('agent-panel-starter-2').value).toBe('A long task');
    save.mockResolvedValueOnce({ ok: false, code: 'io' });
    await click(q('agent-panel-back'));
    await settle();
    await go('starters');
    expect([!!q('agent-panel-error'), field('agent-panel-starter-2').value]).toEqual([true, 'A long task']);
    await chat('builtin:claude');
    expect([disk().def.unimux!.starters, unsaved.unsavedTexts()]).toEqual([['One', 'A long task'], []]);
  });

  it('write a new first task once, also when the page goes while it is being saved', async () => {
    await chat(OWN);
    await go('starters');
    const letGo = holdSaves();
    await typeInto(field('agent-panel-starter-1'), 'My long task');
    await blur(q('agent-panel-starter-1'));
    await click(q('agent-panel-back'));
    await letGo();
    expect([disk().def.unimux!.starters, save.mock.calls.length]).toEqual([['My long task'], 1]);
  });

  it('keep what is no part of the agent in the settings, and nothing where it is as usual', async () => {
    await chat('builtin:claude');
    const key = 'builtin:claude';
    await go('voice');
    expect([...q('agent-panel-page').querySelectorAll('.agent-panel__choice label')].map((el) => el.textContent)).toEqual(['Default', 'Female 1Recommended', 'Male 1Recommended', 'Female 2', 'Male 2']);
    await click(q('agent-panel-voice-m2'));
    await go('limit');
    await click(q('agent-panel-limit-resume'));
    await click(q('agent-panel-back'));
    await settle();
    await click(q('agent-panel-bell'));
    expect(prefs(key)).toEqual({ speaker: 'm2', onLimit: 'resume', isQuiet: true });
    const rows = shownRows();
    expect([rows.Work[2], rows['Day to day'][2]]).toEqual(['At the limit: Auto-resumes', 'Voice: Male 1']);
    await click(q('agent-panel-bell'));
    await go('voice');
    await click(q('agent-panel-voice-default'));
    await go('limit');
    await click(q('agent-panel-limit-ask'));
    expect([store.getS().settings.agentMode?.agents, save.mock.calls.length]).toEqual([undefined, 0]);
  });

  it('show the automations of this agent alone, each with its switch', async () => {
    routines = [routine('r1', OWN), routine('r2', 'builtin:claude')];
    store.update((s: any) => ({ ...s, settings: { ...s.settings, routinesEnabled: true } }));
    await chat(OWN);
    await go('routines');
    expect([q('agent-panel-routine-r1')?.textContent, q('agent-panel-routine-r2')]).toEqual([expect.stringContaining('r1'), null]);
    await click(q('agent-panel-routine-on-r1'));
    await settle();
    expect(saveRoutine).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1', enabled: false }));
  });

  it('of an agent from a project only read its file', async () => {
    write(PROJECT, { unimux: fields({ starters: ['Check it'] }) }, 'h0');
    await chat(PROJECT);
    // With no skills there is nothing to open.
    expect([q('agent-panel-look'), q('agent-panel-face'), q('agent-panel-skills').matches('button')]).toEqual([null, null, false]);
    await go('starters');
    expect([q('agent-panel-page').querySelector('li')!.textContent, q('agent-panel-page').querySelector('textarea, input')]).toEqual(['Check it', null]);
    await go('instructions');
    expect([q('agent-panel-page').textContent, q('agent-panel-save')]).toEqual([expect.stringContaining('Slowly.'), null]);
  });
});

describe('the settings of a group', () => {
  const group = (more: object = {}) => ({ id: 'g', name: 'Release', projectId: 'p', leadAgentRef: OWN, memberAgentRefs: ['builtin:claude'], maxParallel: 3, maxAutoAssignmentsPerRequest: 8, ...more });
  async function open(): Promise<void> {
    channels = [group()];
    await act(async () => { await (await load('agent/channelIndex')).readChannels(); });
    await chat(OWN, { channelId: 'g', title: 'Release' });
  }
  afterEach(async () => { channels = []; await act(async () => { await (await load('agent/channelIndex')).readChannels(); }); });

  it('say who is in it and who leads, and change that and how many work at once', async () => {
    await open();
    expect(q('agent-panel').dataset.kind).toBe('group');
    expect(shownRows()).toEqual({
      Agents: ['helper (unimux): Leads', 'Claude Code', 'Add agent'], Work: ['Name: Release', 'At the same time: 3', 'Notifications'], 'This chat': ['More'],
    });
    expect(await axeViolations(q('agent-panel'))).toEqual([]);
    await pick('group-parallel', 'group-parallel-5');
    expect(channels[0].maxParallel).toBe(5);
    await click(q('agent-panel-bell'));
    expect(store.getS().settings.agentMode.agents).toEqual({ 'channel:g': { isQuiet: true } });
    await pick('group-member-menu-builtin-claude', 'group-member-lead');
    expect([channels[0].leadAgentRef, channels[0].memberAgentRefs]).toEqual(['builtin:claude', [OWN]]);
  });

  it('save its name when the page is left, also with the chat, but never an empty one', async () => {
    await open();
    await click(q('agent-panel-name-row'));
    expect(document.activeElement).toBe(q('group-name'));
    await typeInto(field('group-name'), '  ');
    await press(q('group-name'), 'Enter');
    expect([field('group-name').value, saveChannel.mock.calls.length]).toEqual(['Release', 0]);
    await typeInto(field('group-name'), 'Launch');
    await chat('builtin:claude');
    expect([channels[0].name, saveChannel.mock.calls.length]).toEqual(['Launch', 1]);
  });

  it('do not make a group anew that went while its name was written', async () => {
    await open();
    await click(q('agent-panel-name-row'));
    await typeInto(field('group-name'), 'Launch');
    channels = [];
    await act(async () => { await (await load('agent/channelIndex')).readChannels(); });
    await settle();
    expect(saveChannel).not.toHaveBeenCalled();
  });

  it('are those of the agent in the chat where a member does its part', async () => {
    channels = [group()];
    await act(async () => { await (await load('agent/channelIndex')).readChannels(); });
    await chat('builtin:claude', { channelId: 'g', automation: true });
    expect([q('agent-panel').dataset.kind, q('agent-panel-model')]).toEqual([undefined, expect.anything()]);
  });
});

describe('the row of the list', () => {
  const inFront = () => { const { visibleThreadId, draft: waiting } = ui.useAgentUi.getState(); return visibleThreadId ?? waiting?.agentRef; };
  it('opens the settings beside the main chat with the agent', async () => {
    const thread = await chat(OWN, { isMain: true });
    await chat('builtin:claude');
    await act(async () => openAgentSettings(OWN, 'p'));
    expect(inFront()).toBe(thread.id);
    expect(panel.frameNow().view.tab).toBe('agent');
    await settle();
    expect(q('agent-panel-look')).not.toBeNull();
    await act(async () => openAgentSettings(PROJECT, 'p'));
    expect(inFront()).toBe(PROJECT);
  });

  it('opens the settings of the agent that leads a group, not those of the group', async () => {
    channels = [{ id: 'g', name: 'Release', projectId: 'p', leadAgentRef: OWN, memberAgentRefs: ['builtin:claude'], maxParallel: 3, maxAutoAssignmentsPerRequest: 8 }];
    await act(async () => { await (await load('agent/channelIndex')).readChannels(); });
    const ask = async () => { await act(async () => openAgentSettings(OWN, 'p')); await settle(); return [inFront(), q('agent-panel').dataset.kind]; };
    const group = await chat(OWN, { channelId: 'g', title: 'Release' });
    expect(q('agent-panel').dataset.kind).toBe('group');
    // Its row in the panel of the group, then "Edit" in the list while another chat is in front.
    expect(await ask()).toEqual([OWN, undefined]);
    await chat('builtin:claude');
    expect(await ask()).toEqual([OWN, undefined]);
    const own = await chat(OWN, { isMain: true });
    await tell({ ...group, updatedAt: ++count });
    await act(async () => ui.useAgentUi.setState({ visibleThreadId: group.id, draft: null }));
    await settle();
    expect(await ask()).toEqual([own.id, undefined]);
    // Where it does its part in the group of another one, the chat is about the agent.
    channels = [{ ...channels[0], leadAgentRef: 'builtin:claude', memberAgentRefs: [OWN] }];
    await act(async () => { await (await load('agent/channelIndex')).readChannels(); });
    await act(async () => ui.useAgentUi.setState({ visibleThreadId: group.id, draft: null }));
    await settle();
    expect(await ask()).toEqual([group.id, undefined]);
    channels = [];
    await act(async () => { await (await load('agent/channelIndex')).readChannels(); });
  });

  it('leaves an archived chat, where nothing can be changed', async () => {
    await chat(OWN, { archived: true });
    await act(async () => openAgentSettings(OWN, 'p'));
    await settle();
    expect([inFront(), (q('agent-panel-model') as HTMLButtonElement).disabled]).toEqual([OWN, false]);
  });

  it('gives the focus to the face of the agent, which leads to its name', async () => {
    const { RightPanel } = await load('shell/RightPanel');
    const beside = await mount(React.createElement(RightPanel));
    await act(async () => { panel.closeRight(); });
    q('composer').blur();
    await act(async () => openAgentSettings(OWN, 'p'));
    await vi.waitFor(async () => { await settle(); expect(document.activeElement?.closest('.right-panel')).not.toBeNull(); });
    expect(document.activeElement!.getAttribute('data-testid')).toBe('agent-panel-face');
    await beside.unmount();
  });

  it('opens a broken file in its window, as no chat starts from it', async () => {
    files = [entry(OWN, {}, {}, { editable: false, problems: [{ code: 'invalidFrontmatter', field: null, detail: '' }] })];
    await changed();
    await act(async () => openAgentSettings(OWN, 'p'));
    await vi.waitFor(async () => { await settle(); expect(q('agent-editor')).not.toBeNull(); });
    expect(inFront()).toBeUndefined();
  });
});
