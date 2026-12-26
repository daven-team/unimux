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

let React: any; let store: any; let parts: any[]; let content: any; let gallery: any; let agentUi: any; let page: Mounted;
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
  await show('skills');
});
afterEach(() => page.unmount());

describe('the gallery page', () => {
  it('shows the items of each tab and finds one by a word, with the number of hits on every tab', async () => {
    expect(document.querySelectorAll('[data-testid^="gallery-item-"]')).toHaveLength(content.STARTER_SKILLS.length);
    // The agents stand on the page of a new agent.
    expect(q('gallery-tab-agents')).toBeNull();
    expect(await axeViolations(page.container)).toEqual([]);
    await type('gallery-search', 'commit');
    expect(q('gallery-item-commit-message')).not.toBeNull();
    expect(q('gallery-item-bug-report')).toBeNull();
    expect(q('gallery-tab-prompts').textContent).toMatch(/[1-9]$/);
    await click('gallery-tab-prompts');
    expect(q('gallery-item-split-commits')).not.toBeNull();
    await type('gallery-search', 'zzz');
    expect(q('gallery-none').textContent).toContain('zzz');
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

  it('says for which CLIs a new skill makes unimux copy the skills, and nothing when there are none', async () => {
    await show('skills', 'bug-report');
    expect(q('gallery-copies').textContent).toContain('copies of all your skills for Codex');
    await page.unmount();
    providers = ['claude', 'opencode'];
    page = await mount(React.createElement(parts[0]));
    await show('skills', 'bug-report');
    expect(q('gallery-copies')).toBeNull();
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

});
