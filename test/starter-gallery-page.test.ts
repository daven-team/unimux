// @vitest-environment jsdom
// The ready skills, prompts and workflows where such a thing is made: what they show, what they write and what they never write over.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import { parseSkillRef, type SkillEntry } from '../src/shared/skills';
import type { Workflow } from '../src/shared/workflows';
import { axeViolations, mount, type Mounted } from './helpers/dom';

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

let React: any; let store: any; let parts: Record<string, any>; let content: any; let gallery: any; let agentUi: any; let page: Mounted;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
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
  // The shelves of the prompts and of the workflows stand in the Library and on the page of the workflows.
  const { ShelfHost } = await load('starterGallery/ShelfHost');
  const shelf = (kind: string) => () => React.createElement(ShelfHost, { kind });
  parts = { skills: (await load('catalog/SkillsPage')).default, prompts: shelf('prompts'), workflows: shelf('workflows') };
  await Promise.all(['PromptShelf', 'WorkflowShelf'].map((file) => load(`starterGallery/${file}`)));
}, 60_000);

/** Opens the shelf of a kind anew, and one thing of it. */
const show = async (tab: string, id?: string) => {
  await page?.unmount();
  page = await mount(React.createElement(parts[tab]));
  await act(async () => { gallery.openGallery(tab); });
  if (tab !== 'skills') await act(() => vi.waitFor(() => expect(q('shelf')).not.toBeNull()));
  if (id) await click(`starter-${id}`);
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
  await show('skills');
});
afterEach(() => page.unmount());

describe('the ready things', () => {
  it('leads to each kind where it is made', async () => {
    store.setUi({ railView: null });
    await act(async () => gallery.openGallery('skills'));
    expect([store.getUi().railView, q('shelf')]).toEqual(['skills', null]);
    expect(document.querySelectorAll('[data-testid^="starter-add-"]')).toHaveLength(content.STARTER_SKILLS.length);
    await show('prompts');
    expect(document.querySelectorAll('[data-testid^="starter-add-"]')).toHaveLength(content.STARTER_PROMPTS.length);
    expect(await axeViolations(q('shelf'))).toEqual([]);
    // The library stands beside the page that is open.
    expect(store.getUi()).toMatchObject({ railView: 'skills', pageRight: 'skills' });
    await show('workflows');
    expect(store.getUi().railView).toBe('workflows');
    // A workflow needs an agent first, so its row only shows it.
    expect(document.querySelectorAll('[data-testid^="starter-add-"]')).toHaveLength(0);
    await page.unmount();
    page = await mount(React.createElement(parts.workflows));
    expect(q('shelf'), 'a shelf left with its page').toBeNull();
  });

  it('shows the whole text of every item before it is added', async () => {
    const plain = (text: string) => text.replace(/[\s#*`|>-]|\d+\./g, '');
    for (const item of content.STARTER_SKILLS) {
      await show('skills', item.id);
      const whole = plain(item.text.split('\n---\n').slice(1).join('\n---\n'));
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

  it('opens a ready skill at once, whatever is still being read', async () => {
    const list = vi.spyOn(window.mc.catalog, 'list').mockReturnValue(new Promise(() => undefined));
    await click('starter-bug-report');
    expect([q('gallery-text') !== null, (q('gallery-add') as HTMLButtonElement).disabled]).toEqual([true, false]);
    list.mockRestore();
  });

  it('goes on at the next ready skill when one was added in its preview', async () => {
    const shown = () => [...document.querySelectorAll('[data-testid^="starter-add-"]')];
    const next = shown()[1].getAttribute('data-testid')!;
    const first = shown()[0].getAttribute('data-testid')!.slice('starter-add-'.length);
    q(`starter-${first}`).focus();
    await click(`starter-${first}`);
    await click('gallery-add');
    await click('gallery-close');
    expect(document.activeElement).toBe(q(next));
    expect(document.querySelector('[role="status"].sr-only')!.textContent).toMatch(/^Skill added: /);
  });

  it('adds a skill for every project or for this one, under a free name that its file has too', async () => {
    await page.unmount();
    skills.set('project:p:bug-report', { entry: skillEntry('project:p:bug-report', 'mine'), text: 'mine' });
    await show('skills', 'bug-report');
    expect(path()).toBe('~/.claude/skills/bug-report/SKILL.md');
    await click('gallery-scope-project');
    expect(path()).toBe('C:\\project\\skills\\bug-report-2\\SKILL.md');
    await click('gallery-add');
    const [ref, text] = saveSkill.mock.calls[0];
    expect(ref).toBe('project:p:bug-report-2');
    expect(text).toContain('---\nname: bug-report-2\n');
    expect(skills.get('project:p:bug-report')!.text).toBe('mine');
    // The preview stays open and leads to the editor.
    expect(q('gallery-added')).not.toBeNull();
    await click('gallery-edit');
    expect((q('text') as HTMLTextAreaElement).value).toBe(text);
  });

  it('has on the shelf what the user does not have, on or off, and what no agent is told about', async () => {
    const { text } = content.STARTER_SKILLS.find((s: any) => s.id === 'bug-report');
    const on = () => q('starter-bug-report') !== null;
    skills.set('project:p:mine', { entry: skillEntry('project:p:mine', text), text });
    await show('skills');
    expect(on(), 'the same one under another name').toBe(false);
    const other = text.replace(/^description: .*$/m, 'description: Mine');
    skills = new Map([['user:bug-report', { entry: skillEntry('user:bug-report', other, false), text: other }]]);
    await show('skills');
    expect([on(), q('skill-row-user-bug-report') !== null], 'changed and turned off').toEqual([false, true]);
    // Behind a link that leads out of the project.
    skills = new Map([['project:p:bug-report', { entry: { ...skillEntry('project:p:bug-report', text), problems: [{ code: 'leadsOutside', field: null, detail: 'C:\\other' }] }, text }]]);
    await show('skills', 'bug-report');
    await click('gallery-scope-project');
    expect(path()).toBe('C:\\project\\skills\\bug-report-2\\SKILL.md');
  });

  it('adds a prompt that only another project has', async () => {
    const { texts } = content.STARTER_PROMPTS.find((p: any) => p.id === 'plan-first');
    const inProject = (projectId: string) => store.update((s: any) => ({ ...s, snippets: [{ id: 's1', name: 'Plan first', text: texts.en, autoSend: false, projectId }] }));
    await act(async () => inProject('other'));
    await show('prompts', 'plan-first');
    expect(q('starter-has-plan-first')).toBeNull();
    expect(q('gallery-add')).not.toBeNull();
    await act(async () => inProject('p'));
    expect(q('starter-has-plan-first')).not.toBeNull();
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
    expect(q('starter-has-plan-first')).not.toBeNull();
    store.setUi({ railView: 'skills' });
    await click('gallery-edit');
    // Beside the page, and only for as long as it is open.
    expect([store.getUi().pageRight, store.getS().libraryOpen, q('shelf')]).toEqual(['skills', false, null]);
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
    await show('workflows');
    expect(q(`starter-has-${item.id}`)).not.toBeNull();
    expect(q(`starter-has-${content.STARTER_WORKFLOWS[1].id}`)).toBeNull();
  });

});
