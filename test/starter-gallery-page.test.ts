// @vitest-environment jsdom
// The gallery page: what it shows, what it writes and what it never writes over.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import { parseSkillRef, type SkillEntry } from '../src/shared/skills';
import type { Workflow } from '../src/shared/workflows';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));
vi.mock('../src/renderer/src/components/LazyTextCodeEditor', async () => {
  const { createElement } = await import('react');
  return { LazyTextCodeEditor: ({ value, ariaLabel }: { value: string; ariaLabel: string }) => createElement('textarea', { 'data-testid': 'text', value, 'aria-label': ariaLabel, readOnly: true }) };
});

/** Outside the node TypeScript project, so it is imported through a computed path. */
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);

const builtin = (name: string): AgentEntry => ({ agentRef: `builtin:${name}`, scope: 'builtin', editable: false, path: null, hash: '', projectId: null, readByClaude: false, problems: [], def: { name, description: '', instructions: '', unimux: null } }) as unknown as AgentEntry;
const agent = (name: string, def: Partial<AgentDefinition> = {}): AgentEntry => ({
  ...builtin(name), agentRef: `unimux:${name}`, scope: 'unimux', editable: true, path: `C:\\data\\agents\\${name}.md`, def: { ...builtin(name).def, ...def },
});
const skillEntry = (skillRef: string, text: string, enabled = true): SkillEntry => {
  const { scope, projectId, name } = parseSkillRef(skillRef)!;
  return { skillRef, scope, projectId: projectId ?? null, name, description: /^description: (.*)$/m.exec(text)?.[1] ?? '', path: `C:\\${scope}\\skills\\${name}\\SKILL.md`, hash: '1', enabled, readBy: [], mirrors: [], usedBy: [], problems: [] };
};

let agents: AgentEntry[];
/** The providers the user turned on. */
let providers: string[];
let skills: Map<string, { entry: SkillEntry; text: string }>;
let workflows: Workflow[];
/** The refs whose write the disk refuses. */
let broken: string[];
const listeners = new Map<string, Set<() => void>>();
const changed = (channel: string) => { for (const cb of [...listeners.get(channel) ?? []]) cb(); };
const saveAgent = vi.fn(async (ref: string, def: AgentDefinition, _hash: string | null) => {
  if (broken.includes(ref)) return { ok: false, code: 'io' };
  if (agents.some((a) => a.agentRef === ref)) return { ok: false, code: 'exists' };
  const entry = agent(def.name, def);
  agents.push(entry);
  changed('catalog:changed');
  return { ok: true, entry };
});
const saveSkill = vi.fn(async (ref: string, text: string, _hash: string | null) => {
  if (broken.includes(ref)) return { ok: false, code: 'io' };
  if (skills.has(ref)) return { ok: false, code: 'exists' };
  const entry = skillEntry(ref, text);
  skills.set(ref, { entry, text });
  changed('skills:changed');
  return { ok: true, entry };
});
const saveWorkflow = vi.fn(async (workflow: Workflow) => ({ ok: true, workflow: { ...workflow, id: 'w1', version: 1 } }));

let React: any; let store: any; let parts: any[]; let content: any; let gallery: any; let agentUi: any; let contents: any; let page: Mounted;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const type = (testId: string, text: string) => typeInto((q(testId).matches('input') ? q(testId) : q(testId).querySelector('input')) as HTMLInputElement, text);
const path = () => document.querySelector('.starter-preview__facts .starter-preview__path')?.textContent;

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      on: (channel: string, cb: () => void) => {
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set.add(cb));
        return () => set.delete(cb);
      },
      features: async () => ({ agentMode: true }),
      catalog: { list: async () => [...providers.map(builtin), ...agents], save: saveAgent },
      skills: {
        list: async () => [...skills.values()].map(({ entry }) => entry),
        read: async (ref: string) => (skills.has(ref) ? { ok: true, ...skills.get(ref) } : { ok: false, code: 'notFound' }),
        save: saveSkill,
      },
      workflows: { list: async () => workflows, save: saveWorkflow },
      routines: { list: async () => [] },
      chat: { list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
      loadSnapshot: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  await (await load('features')).loadFeatures();
  content = await load('starterGallery/content/index');
  gallery = await load('starterGallery/openGallery');
  agentUi = await load('agent/agentUi');
  contents = await load('agent/composerContent');
  parts = [(await load('starterGallery/GalleryPage')).default, (await load('ui/ConfirmDialog')).ConfirmHost];
}, 60_000);

const show = async (tab: string, id?: string) => {
  await act(async () => { gallery.openGallery(tab); });
  if (id) await click(`gallery-open-${id}`);
};

beforeEach(async () => {
  agents = [];
  providers = ['claude', 'codex'];
  skills = new Map();
  workflows = [];
  broken = [];
  for (const f of [saveAgent, saveSkill, saveWorkflow]) f.mockClear();
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en', appMode: 'cli', agentTools: true, defaultProvider: undefined },
    projects: [{ ...s.projects[0], id: 'p', name: 'Shop', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }],
    activeProjectId: 'p',
    snippets: [],
  }));
  agentUi.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null, composerSeed: null });
  page = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
  await show('agents');
});
afterEach(() => page.unmount());

describe('the gallery page', () => {
  it('shows the items of each tab and finds one by a word, with the number of hits on every tab', async () => {
    expect(document.querySelectorAll('[data-testid^="gallery-item-"]')).toHaveLength(content.STARTER_AGENTS.length);
    expect(await axeViolations(page.container)).toEqual([]);
    await type('gallery-search', 'commit');
    expect(q('gallery-item-code-reviewer')).not.toBeNull();
    expect(q('gallery-item-docs-writer')).toBeNull();
    expect(q('gallery-tab-prompts').textContent).toMatch(/[1-9]$/);
    await click('gallery-tab-prompts');
    expect(q('gallery-item-split-commits')).not.toBeNull();
    await type('gallery-search', 'zzz');
    expect(q('gallery-none').textContent).toContain('zzz');
  });

  it('shows the whole text of every item before it is added', async () => {
    const plain = (text: string) => text.replace(/[\s#*`|>-]|\d+\./g, '');
    for (const item of [...content.STARTER_AGENTS, ...content.STARTER_SKILLS]) {
      await show(item.kind === 'agent' ? 'agents' : 'skills', item.id);
      const whole = plain(item.kind === 'agent' ? item.instructions : item.text.split('\n---\n').slice(1).join('\n---\n'));
      expect(plain(q('gallery-text').textContent!), item.id).toContain(whole.slice(-200));
      expect(plain(q('gallery-text').textContent!).length, item.id).toBeGreaterThan(whole.length * 0.95);
      // What the user reads first is in the language of the app; the English is for the agent, and says so.
      expect(document.querySelector('.starter-preview__facts')!.textContent, item.id).not.toContain(item.description);
      expect(q('gallery-text').textContent).toContain(`This is for the agent to read. It answers you in your language.${item.description}`);
      await click('gallery-close');
    }
    await show('prompts', 'handover');
    expect(q('gallery-text').textContent).toContain(content.STARTER_PROMPTS.find((p: any) => p.id === 'handover').texts.en);
    await click('gallery-close');
    await show('workflows', 'plan-approve-build');
    expect(document.querySelector('.starter-preview__input')!.textContent).toBe('task: what the agent has to do and how you will know that it is done');
    for (const { text = '' } of Object.values(content.STARTER_WORKFLOWS.find((w: any) => w.id === 'plan-approve-build').flow.texts.en) as { text?: string }[]) expect(q('gallery-text').textContent).toContain(text);
    expect(await axeViolations(q('gallery-preview'))).toEqual([]);
  });

  it('adds an agent with its skills, on the chosen provider and with the permission to ask', async () => {
    await show('agents', 'release-assistant');
    expect(await axeViolations(q('gallery-preview'))).toEqual([]);
    expect(q('gallery-skill-release-checklist').textContent).toContain('will be added');
    expect([...document.querySelectorAll('.starter-preview__facts .starter-preview__path')].map((el) => el.textContent)).toEqual([
      'unimux/agents/release-assistant.md', '~/.claude/skills/release-checklist/SKILL.md', '~/.claude/skills/commit-message/SKILL.md',
    ]);
    await click('gallery-provider');
    await click('select-option-codex');
    await click('gallery-add');
    expect(saveSkill.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([['user:release-checklist', null], ['user:commit-message', null]]);
    expect(saveAgent).toHaveBeenCalledTimes(1);
    const [ref, def, hash] = saveAgent.mock.calls[0];
    expect([ref, hash]).toEqual(['unimux:release-assistant', null]);
    expect(def.unimux).toMatchObject({ provider: 'codex', permission: 'ask', model: null, skills: ['release-checklist', 'commit-message'] });
    // Its face comes along, in the language of the app.
    expect(def.unimux).toMatchObject({ icon: 'frog', displayName: 'Release assistant', title: 'Prepares a release step by step' });
    expect(def.unimux!.starters[0]).toBe('Check whether the project is ready for a release.');
    expect(q('gallery-added').textContent).toContain('C:\\data\\agents\\release-assistant.md');
    expect(document.activeElement).toBe(q('gallery-start'));

    await click('gallery-start');
    expect(q('gallery-preview')).toBeNull();
    expect(agentUi.useAgentUi.getState().draft).toMatchObject({ agentRef: 'unimux:release-assistant', projectId: 'p' });
    expect(store.getS().settings.appMode).toBe('agent');
    expect(store.getUi().railView).toBeNull();
    // The card knows it too, and the skill that came along.
    expect(q('gallery-has-release-assistant')).not.toBeNull();
    await click('gallery-tab-skills');
    expect(q('gallery-has-commit-message')).not.toBeNull();
    expect(q('gallery-has-bug-report')).toBeNull();
  });

  it('says what the agent does without a question on the chosen provider', async () => {
    await page.unmount();
    providers = ['claude', 'codex', 'pi'];
    page = await mount(React.createElement(parts[0]));
    await click('gallery-open-security-reader');
    expect(q('gallery-rights').textContent).toBe('The agent asks before it changes or runs anything.');
    await click('gallery-provider');
    await click('select-option-codex');
    expect(q('gallery-rights').textContent).toMatch(/^Codex changes files of the project and runs commands in it without asking\./);
    await click('gallery-provider');
    await click('select-option-pi');
    expect(q('gallery-rights').textContent).toMatch(/^Pi does not ask for approval.*full access/);
    // The one that is there already runs on its own provider.
    await click('gallery-add');
    expect(q('gallery-rights').textContent).toMatch(/^Pi does not/);
  });

  it('says for which CLIs a new skill makes unimux copy the skills, and nothing when there are none', async () => {
    await show('agents', 'release-assistant');
    expect(q('gallery-copies').textContent).toContain('copies of all your skills for Codex');
    await click('gallery-close');
    await show('skills', 'bug-report');
    expect(q('gallery-copies').textContent).toContain('for Codex');
    await page.unmount();
    providers = ['claude', 'opencode'];
    page = await mount(React.createElement(parts[0]));
    await show('skills', 'bug-report');
    expect(q('gallery-copies')).toBeNull();
  });

  it('counts only an agent of the user that has nothing the gallery does not show', async () => {
    const { addedAgent, agentDefinition } = await load('starterGallery/drafts');
    const item = content.STARTER_AGENTS[0];
    const def: AgentDefinition = agentDefinition(item, 'mine', 'Mine', 'codex', 'en');
    const entry = (part: Partial<AgentDefinition> = {}, scope = 'unimux') => ({ ...agent('mine', { ...def, ...part }), scope });
    expect(addedAgent(item, [entry()])).toBeDefined();
    expect(addedAgent(item, [entry({}, 'user')])).toBeDefined();
    const more = [{ mcpServers: ['db'] }, { subagents: ['x'] }, { strictMcp: true }].map((own) => entry({ unimux: { ...def.unimux!, ...own } }));
    for (const other of [entry({}, 'project'), entry({ tools: ['Bash'] }), ...more]) expect(addedAgent(item, [other])).toBeUndefined();
  });

  it('starts from the default provider of the user', async () => {
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, defaultProvider: 'codex' } })); });
    await show('agents', 'docs-writer');
    expect(q('gallery-provider').textContent).toContain('Codex');
  });

  it('offers a free name when the name is taken and refuses the taken one', async () => {
    await page.unmount();
    agents = [agent('docs-writer', { instructions: 'My own.' })];
    page = await mount(React.createElement(parts[0]));
    expect(q('gallery-has-docs-writer')).toBeNull();
    await click('gallery-open-docs-writer');
    expect((q('gallery-name') as HTMLInputElement).value).toBe('docs-writer-2');
    expect(path()).toBe('C:\\data\\agents\\docs-writer-2.md');
    await type('gallery-name', 'docs-writer');
    expect((q('gallery-add') as HTMLButtonElement).disabled).toBe(true);
    await type('gallery-name', 'Docs Writer');
    expect((q('gallery-add') as HTMLButtonElement).disabled).toBe(true);
    await type('gallery-name', 'my-docs');
    await click('gallery-add');
    expect(saveAgent.mock.calls[0][0]).toBe('unimux:my-docs');
    expect(agents.find((a) => a.agentRef === 'unimux:docs-writer')!.def.instructions).toBe('My own.');
    expect(q('gallery-added')).not.toBeNull();
  });

  it('leaves the skills of the user as they are: the agent uses a skill of the same name', async () => {
    await page.unmount();
    const [own, off] = ['release-checklist', 'commit-message'];
    for (const [name, enabled] of [[own, true], [off, false]] as const) skills.set(`user:${name}`, { entry: skillEntry(`user:${name}`, 'mine', enabled), text: 'mine' });
    page = await mount(React.createElement(parts[0]));
    await click('gallery-open-release-assistant');
    expect(q(`gallery-skill-${own}`).textContent).toContain('will use yours');
    expect(q(`gallery-skill-${off}`).textContent).toContain('turned off');
    await click('gallery-add');
    expect(skills.get(`user:${own}`)!.text).toBe('mine');
    expect(skills.get(`user:${off}`)!.text).toBe('mine');
    expect(agents.map((a) => a.agentRef)).toEqual(['unimux:release-assistant']);
  });

  it('says what was added and what was not, and adds the rest on the next try', async () => {
    broken = ['user:commit-message'];
    await show('agents', 'release-assistant');
    await click('gallery-add');
    expect(saveAgent).not.toHaveBeenCalled();
    expect(q('gallery-failure').textContent).toMatch(/Could not add the skill commit-message.*Skills added: release-checklist\..*The agent was not added\./);
    broken = ['unimux:release-assistant'];
    await click('gallery-add');
    expect(q('gallery-failure').textContent).toContain('Could not add the agent release-assistant');
    broken = [];
    await click('gallery-add');
    expect(q('gallery-failure')).toBeNull();
    expect(q('gallery-added')).not.toBeNull();
    expect([...skills.keys()]).toEqual(['user:release-checklist', 'user:commit-message']);
  });

  it('leads from an added agent to all of its settings, beside a chat with it', async () => {
    const right = await load('shell/rightPanelStore');
    await show('agents', 'release-assistant');
    await click('gallery-add');
    await click('gallery-edit');
    expect([agentUi.useAgentUi.getState().draft?.agentRef, store.getS().settings.appMode, right.useRightPanel.getState().tab]).toEqual(['unimux:release-assistant', 'agent', 'agent']);
    expect([store.getUi().railView, q('gallery-preview')]).toEqual([null, null]);
  });

  it('adds a skill for every project or for this one, under a free name that its file has too', async () => {
    await page.unmount();
    skills.set('project:p:bug-report', { entry: skillEntry('project:p:bug-report', 'mine'), text: 'mine' });
    page = await mount(React.createElement(parts[0]));
    await show('skills', 'bug-report');
    expect((q('gallery-name') as HTMLInputElement).value).toBe('bug-report');
    await click('gallery-scope-project');
    expect((q('gallery-name') as HTMLInputElement).value).toBe('bug-report-2');
    expect(path()).toBe('C:\\project\\skills\\bug-report-2\\SKILL.md');
    await click('gallery-add');
    const [ref, text] = saveSkill.mock.calls[0];
    expect(ref).toBe('project:p:bug-report-2');
    expect(text).toContain('---\nname: bug-report-2\n');
    expect(skills.get('project:p:bug-report')!.text).toBe('mine');
    // It counts as the skill of the gallery under its new name, and opens for editing.
    expect(q('gallery-has-bug-report')).not.toBeNull();
    await click('gallery-edit');
    expect((q('text') as HTMLTextAreaElement).value).toBe(text);
  });

  it('adds a skill for every project next to one of this project, and one that is turned off again', async () => {
    await page.unmount();
    const { text } = content.STARTER_SKILLS.find((s: any) => s.id === 'bug-report');
    skills.set('project:p:bug-report', { entry: skillEntry('project:p:bug-report', text), text });
    page = await mount(React.createElement(parts[0]));
    await show('skills', 'bug-report');
    expect(q('gallery-add')).not.toBeNull();
    // The other place has it, and the choice of the place stays with its focus.
    q('gallery-scope-project').focus();
    await click('gallery-scope-project');
    expect(q('gallery-added')).not.toBeNull();
    expect(document.activeElement).toBe(q('gallery-scope-project'));
    await click('gallery-scope-user');
    await click('gallery-add');
    expect(saveSkill.mock.calls[0][0]).toBe('user:bug-report');
    expect(document.activeElement).toBe(q('gallery-edit'));

    await page.unmount();
    skills = new Map([['user:bug-report', { entry: skillEntry('user:bug-report', text, false), text }]]);
    page = await mount(React.createElement(parts[0]));
    expect(q('gallery-has-bug-report')).toBeNull();
    await click('gallery-open-bug-report');
    expect(q('gallery-disabled')).not.toBeNull();
    expect((q('gallery-name') as HTMLInputElement).value).toBe('bug-report-2');
  });

  it('adds a skill that this project has only behind a link out of it, which no agent is told about', async () => {
    await page.unmount();
    const { text } = content.STARTER_SKILLS.find((s: any) => s.id === 'bug-report');
    const entry = { ...skillEntry('project:p:bug-report', text), problems: [{ code: 'leadsOutside', detail: 'C:\\other' }] } as ReturnType<typeof skillEntry>;
    skills.set('project:p:bug-report', { entry, text });
    page = await mount(React.createElement(parts[0]));
    await show('skills', 'bug-report');
    expect(q('gallery-has-bug-report')).toBeNull();
    await click('gallery-scope-project');
    expect(q('gallery-added')).toBeNull();
    expect((q('gallery-name') as HTMLInputElement).value).toBe('bug-report-2');
  });

  it('adds a prompt that only another project has', async () => {
    const { texts } = content.STARTER_PROMPTS.find((p: any) => p.id === 'plan-first');
    const inProject = (projectId: string) => store.update((s: any) => ({ ...s, snippets: [{ id: 's1', name: 'Plan first', text: texts.en, autoSend: false, projectId }] }));
    await act(async () => inProject('other'));
    await show('prompts', 'plan-first');
    expect(q('gallery-has-plan-first')).toBeNull();
    expect(q('gallery-add')).not.toBeNull();
    await act(async () => inProject('p'));
    expect(q('gallery-has-plan-first')).not.toBeNull();
    expect(q('gallery-add')).toBeNull();
  });

  it('adds a prompt once and shows it in the library', async () => {
    store.update((s: any) => ({ ...s, snippets: [{ id: 's1', name: 'Plan first', text: 'mine', autoSend: false }] }));
    await show('prompts', 'plan-first');
    await click('gallery-add');
    const [added, mine] = store.getS().snippets;
    expect(mine).toMatchObject({ name: 'Plan first', text: 'mine' });
    expect(added).toMatchObject({ name: 'Plan first (2)', autoSend: false });
    expect(added.text).toContain('{{task}}');
    expect(q('gallery-add')).toBeNull();
    // Still the same prompt after a change of the language.
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'de' } })); });
    expect(q('gallery-has-plan-first')).not.toBeNull();
    await click('gallery-edit');
    // Beside the page, and only for as long as it is open.
    expect([store.getUi().pageRight, store.getS().libraryOpen]).toEqual(['gallery', false]);
  });

  it('opens a workflow in the editor and saves nothing before the user does', async () => {
    await show('workflows', 'review-before-commit');
    await click('gallery-add');
    expect(saveWorkflow).not.toHaveBeenCalled();
    await click('workflow-save');
    expect(saveWorkflow.mock.calls[0][0]).toMatchObject({ id: '', version: 0, projectId: 'p', trigger: 'manual', name: 'Review before a commit' });
    expect(saveWorkflow.mock.calls[0][0].steps[0]).toMatchObject({ kind: 'prompt', target: { kind: 'agent', agentRef: 'builtin:claude' } });
    expect(store.getUi().railView).toBe('workflows');
  });

  it('knows a workflow that is there already, whoever does its steps', async () => {
    await page.unmount();
    const { workflowDraft } = await load('starterGallery/drafts');
    const item = content.STARTER_WORKFLOWS[0];
    workflows = [{ ...workflowDraft(item, 'fr', 'unimux:x', 'Ma revue', 'p'), id: 'w', version: 3 }];
    page = await mount(React.createElement(parts[0]));
    await show('workflows');
    expect(q(`gallery-has-${item.id}`)).not.toBeNull();
    expect(q(`gallery-has-${content.STARTER_WORKFLOWS[1].id}`)).toBeNull();
  });

  it('prepares a request for an agent, sends nothing and keeps what was begun in the composer', async () => {
    expect((q('gallery-ask-agent') as HTMLButtonElement).disabled).toBe(true);
    await type('gallery-wish', 'checks my SQL');
    contents.changeContent('draft:builtin:claude:p', { text: 'My half of a message' });
    await click('gallery-ask-agent');
    const { composerSeed, draft } = agentUi.useAgentUi.getState();
    expect(draft).toMatchObject({ agentRef: 'builtin:claude', projectId: 'p' });
    expect(composerSeed.key).toBe('draft:builtin:claude:p');
    expect(composerSeed.text).toMatch(/^My half of a message\n\nCreate a new agent in unimux: checks my SQL\n/);
    // A second request takes the place of the first, and what the user wrote stays.
    contents.changeContent('draft:builtin:claude:p', { text: composerSeed.text });
    await type('gallery-wish', 'checks my Go');
    await click('gallery-ask-agent');
    const { text } = agentUi.useAgentUi.getState().composerSeed;
    expect(text).toMatch(/^My half of a message\n\nCreate a new agent in unimux: checks my Go\n/);
    expect(text.match(/Create a new agent/g)).toHaveLength(1);
    // One that the user changed is theirs.
    contents.changeContent('draft:builtin:claude:p', { text: `${text} Be brief.` });
    await click('gallery-ask-agent');
    expect(agentUi.useAgentUi.getState().composerSeed.text.match(/Create a new agent/g)).toHaveLength(2);
    contents.changeContent('draft:builtin:claude:p', { text: '' });
    await click('gallery-ask-agent');
    expect(agentUi.useAgentUi.getState().composerSeed.text).toMatch(/^Create a new agent/);
  });

  it('asks only an agent that has the unimux tools', async () => {
    await page.unmount();
    providers = ['pi', 'codex'];
    store.update((s: any) => ({ ...s, settings: { ...s.settings, defaultProvider: 'pi' } }));
    page = await mount(React.createElement(parts[0]));
    await type('gallery-wish', 'checks my SQL');
    await click('gallery-ask-agent');
    expect(agentUi.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:codex' });
    await page.unmount();
    providers = ['pi'];
    page = await mount(React.createElement(parts[0]));
    expect((q('gallery-wish') as HTMLInputElement).disabled).toBe(true);
    expect(q('gallery-no-tools').textContent).toContain('Pi has no unimux tools');
  });

  it('lets an agent create one also when an earlier version turned the unimux tools off', async () => {
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, agentTools: false } })); });
    expect((q('gallery-wish') as HTMLInputElement).disabled).toBe(false);
    await type('gallery-wish', 'reads logs');
    await click('gallery-ask-agent');
    expect(agentUi.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:claude', projectId: 'p' });
  });
});
