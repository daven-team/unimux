// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSkillRef, type SkillEntry } from '../src/shared/skills';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

// CodeMirror needs a layout; a plain field stands in for it.
vi.mock('../src/renderer/src/components/LazyTextCodeEditor', async () => {
  const { createElement } = await import('react');
  return {
    LazyTextCodeEditor: ({ value, onChange, ariaLabel }: { value: string; onChange: (text: string) => void; ariaLabel: string }) => createElement('textarea', {
      'data-testid': 'text', value, 'aria-label': ariaLabel, onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    }),
  };
});

const skill = (skillRef: string, o: Partial<SkillEntry> = {}): SkillEntry => {
  const { scope, projectId, name } = parseSkillRef(skillRef)!;
  return { skillRef, scope, projectId: projectId ?? null, name, description: `About ${name}`, path: `C:\\${scope}\\${name}\\SKILL.md`, hash: `${name}#1`, enabled: true, readBy: ['claude'], mirrors: [], usedBy: [], problems: [], ...o };
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let store: any; let parts: any[]; let Section: any; let SectionContext: any;
let mounted: Mounted;
let skills: SkillEntry[] = [];
const listeners: Array<() => void> = [];
const api = { save: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(), overrideForProject: vi.fn(), extend: vi.fn(), resolveMirror: vi.fn() };

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const field = (testId: string) => q(testId) as HTMLInputElement;
const changed = () => act(async () => { for (const cb of [...listeners]) cb(); });
const menuOf = async (slug: string) => {
  await click(`skill-menu-${slug}`);
  return [...document.querySelectorAll('.ui-menu [data-testid^="skill-menu-"]')].map((el) => el.getAttribute('data-testid')!.slice('skill-menu-'.length));
};

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      revealPath: vi.fn(),
      on: (_channel: string, cb: () => void) => { listeners.push(cb); return () => { listeners.splice(listeners.indexOf(cb), 1); }; },
      skills: {
        list: async () => skills,
        read: async (ref: string) => { const entry = skills.find((s) => s.skillRef === ref); return entry ? { ok: true, entry, text: `---\nname: ${entry.name}\ndescription: d\n---\nBody\n` } : { ok: false, code: 'notFound' }; },
        ...api,
      },
      // Agent mode was not opened, so nothing has read the names of the agents.
      catalog: { list: async () => [{ agentRef: 'unimux:reviewer', scope: 'unimux', projectId: null, problems: [], def: { unimux: { displayName: 'Recenzent kodu' } } }] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  parts = [(await load('catalog/SkillsPage')).SkillsPage, (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost];
  Section = (await load('settings/sections/SkillsSection')).SkillsSection;
  SectionContext = (await load('components/SettingRow')).SettingsSectionContext;
});

beforeEach(async () => {
  for (const f of Object.values(api)) f.mockReset().mockResolvedValue({ ok: true, entry: skill('user:lint') });
  skills = [
    skill('user:lint', { readBy: ['claude', 'codex', 'gemini'], usedBy: ['unimux:reviewer'], mirrors: [{ provider: 'codex', dir: 'C:\\a\\lint', status: 'modifiedLocally' }, { provider: 'gemini', dir: 'C:\\a\\lint', status: 'modifiedLocally' }] }),
    skill('project:p:deploy', { enabled: false, readBy: [] }),
  ];
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en' },
    projects: [{ ...s.projects[0], id: 'p', name: 'Shop', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }],
    activeProjectId: 'p',
  }));
  mounted = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
});
afterEach(async () => { await mounted.unmount(); });

describe('the skills page', () => {
  it('shows who reads a skill, what is off and what is wrong, the project first', async () => {
    expect([...document.querySelectorAll('[data-testid^="skill-row-"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['skill-row-project-p-deploy', 'skill-row-user-lint']);
    expect(q('skill-row-project-p-deploy').textContent).toContain('disabled');
    // Its agents are not told about it at all.
    expect(q('skill-problems-project-p-deploy')).toBeNull();
    skills = [...skills, skill('user:format', { problems: [{ code: 'notReadByProvider', field: null, detail: 'codex' }] })];
    await changed();
    expect(q('skill-problems-user-format').textContent).toBe('An agent with this skill runs on Codex. This provider does not read it by itself, so the agent gets the path to the file.');
    const lint = q('skill-row-user-lint').textContent!;
    expect(lint).toContain('read byClaude');
    expect(lint).toContain('Codex: changed locally');
    expect(await axeViolations(q('skills-page'))).toEqual([]);
    await typeInto(q('skills-search').querySelector('input')!, 'dep');
    expect(q('skill-row-user-lint')).toBeNull();
  });

  it('leads to the skills of the gallery, also when it is empty', async () => {
    const { useGalleryTab } = await load('starterGallery/openGallery');
    const Tab = () => React.createElement('i', { 'data-testid': 'tab' }, useGalleryTab());
    const tab = await mount(React.createElement(Tab));
    await click('skills-gallery');
    expect(store.getUi().railView).toBe('gallery');
    expect(q('tab').textContent).toBe('skills');
    await tab.unmount();
    store.setUi({ railView: null });
    skills = [];
    await changed();
    await click('skills-empty-gallery');
    expect(store.getUi().railView).toBe('gallery');
    store.setUi({ railView: null });
  });

  it('makes every missing copy with one button', async () => {
    skills = [skill('user:lint', { readBy: ['claude'], mirrors: [{ provider: 'codex', dir: 'C:\\c\\lint', status: 'missing' }, { provider: 'cursor', dir: 'C:\\a\\lint', status: 'missing' }, { provider: 'gemini', dir: 'C:\\a\\lint', status: 'missing' }] })];
    await changed();
    expect(q('skill-row-user-lint').textContent).toContain('read byClaude');
    expect(q('skill-row-user-lint').querySelector('.ui-callout')).toBeNull();
    await click('skill-copy-make-user-lint');
    expect(api.resolveMirror.mock.calls).toEqual([['user:lint', 'codex', 'overwrite'], ['user:lint', 'cursor', 'overwrite']]);
  });

  it('asks once about a copy two providers read', async () => {
    expect(document.querySelectorAll('[data-testid^="skill-copy-keep-"]')).toHaveLength(1);
    await click('skill-copy-keep-user-lint-codex');
    await click('skill-copy-overwrite-user-lint-codex');
    expect(api.resolveMirror.mock.calls).toEqual([['user:lint', 'codex', 'keep'], ['user:lint', 'codex', 'overwrite']]);
  });

  it('writes a new skill into the project it was begun in, also when another project came to the front meanwhile', async () => {
    await click('skill-new');
    await typeInto(field('skill-editor-name'), 'made');
    await typeInto(q('skill-editor-description').querySelector('textarea') ?? (q('skill-editor-description') as HTMLTextAreaElement), 'About it');
    await act(async () => { store.update((s: any) => ({ ...s, projects: [...s.projects, { ...s.projects[0], id: 'p2', path: 'C:\\p2' }], activeProjectId: 'p2' })); });
    await click('skill-editor-save');
    expect(api.save.mock.calls.map(([ref]) => ref)).toEqual(['project:p:made']);
  });

  it('writes a new skill into the project', async () => {
    await click('skill-new');
    expect(q('skill-editor').querySelector('.catalog-skill-editor__text > .ui-field__label')!.textContent).toBe(field('text').getAttribute('aria-label'));
    expect(await axeViolations(q('skill-editor'))).toEqual([]);
    await click('skill-editor-save');
    expect([api.save.mock.calls.length, document.activeElement]).toEqual([0, q('skill-editor-name')]);
    await typeInto(field('skill-editor-name'), 'test');
    await typeInto(field('skill-editor-description'), 'Use when: testing');
    await typeInto(field('text'), 'Run it.');
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('project:p:test', '---\nname: test\ndescription: "Use when: testing"\n---\n\nRun it.\n', null);
    expect(q('skill-editor')).toBeNull();
  });

  it('keeps the editor open while it loads the file again behind another page', async () => {
    const { RailViewHost } = await load('shell/RailViewHost');
    const shown = (active: string | null) => React.createElement(RailViewHost, { active, pages: [{ id: 'skills', view: parts[0] }] });
    await mounted.rerender(shown('skills'));
    await click('skill-edit-user-lint');
    await typeInto(field('text'), 'mine');
    api.save.mockResolvedValue({ ok: false, code: 'conflict' });
    await click('skill-editor-save');
    await mounted.rerender(shown(null));
    await click('skill-editor-reload');
    expect(field('text').value).toBe('---\nname: lint\ndescription: d\n---\nBody\n');
    await click('skill-editor-cancel');
    expect([q('skill-editor'), q('rail-view-skills')]).toEqual([null, null]);
  });

  it('keeps the typed text on a conflict until the user loads the file', async () => {
    await click('skill-edit-user-lint');
    await typeInto(field('text'), 'mine');
    api.save.mockResolvedValue({ ok: false, code: 'conflict' });
    await changed();
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('user:lint', 'mine', 'lint#1');
    expect([q('skill-editor-conflict') !== null, field('text').value]).toEqual([true, 'mine']);
    await click('skill-editor-reload');
    expect([q('skill-editor-conflict'), field('text').value]).toEqual([null, '---\nname: lint\ndescription: d\n---\nBody\n']);
  });

  it('copies a skill under a name of its own', async () => {
    expect(await menuOf('user-lint')).toEqual(['edit', 'duplicate', 'override', 'extend', 'enabled', 'reveal', 'remove']);
    await click('skill-menu-duplicate');
    expect(field('skill-editor-name').value).toBe('lint-2');
    await typeInto(field('skill-editor-name'), 'lint-js');
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('user:lint-js', '---\nname: lint-js\ndescription: d\n---\nBody\n', null);
  });

  it('turns on, overrides, extends and deletes', async () => {
    expect(await menuOf('project-p-deploy')).toEqual(['edit', 'duplicate', 'extend', 'enabled', 'reveal', 'remove']);
    await click('skill-menu-enabled');
    expect(api.setEnabled).toHaveBeenCalledWith('project:p:deploy', true);
    await menuOf('user-lint');
    await click('skill-menu-override');
    expect(api.overrideForProject).toHaveBeenCalledWith('user:lint', 'p');
    await click('skill-editor-cancel');
    await menuOf('user-lint');
    await click('skill-menu-extend');
    await typeInto(field('skill-extend-name'), 'Bad');
    await click('skill-extend-create');
    expect(api.extend).not.toHaveBeenCalled();
    api.extend.mockResolvedValue({ ok: false, code: 'exists' });
    await typeInto(field('skill-extend-name'), 'lint-more');
    await click('skill-extend-create');
    expect(q('skill-extend').textContent).toContain('A skill with this name already exists');
    api.extend.mockResolvedValue({ ok: true, entry: skill('user:lint') });
    await click('skill-extend-create');
    expect(q('skill-extend')).toBeNull();
    await click('skill-editor-cancel');
    await menuOf('user-lint');
    await click('skill-menu-remove');
    expect(q('dialog-confirm').textContent).toContain('The folder C:\\user\\lint goes to the trash with all its files. Agents that use it: Recenzent kodu.');
    await click('confirm-cancel');
    expect(api.remove).not.toHaveBeenCalled();
    await menuOf('user-lint');
    await click('skill-menu-remove');
    api.remove.mockResolvedValue({ ok: false, code: 'noBin' });
    await click('confirm-ok');
    expect(api.remove.mock.calls).toEqual([['user:lint', 'lint#1', false]]);
    // The trash did not take it: nothing is deleted for good without another yes.
    expect(q('dialog-confirm').textContent).toContain('Delete for good?');
    expect(document.activeElement, 'an Enter meant for the first question says no').toBe(q('confirm-cancel'));
    api.remove.mockResolvedValue({ ok: true });
    await click('confirm-ok');
    expect(api.remove.mock.calls.slice(1)).toEqual([['user:lint', 'lint#1', true]]);
  });

  it('is short in Settings and opens the page', async () => {
    await mounted.unmount();
    mounted = await mount(React.createElement(SectionContext.Provider, { value: 'skills' }, React.createElement(Section)));
    expect(q('settings-skill-user-lint').textContent).toContain('lint');
    expect(q('settings-skills-changed').textContent).toBe('Changed locally: 1');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click('settings-skills-open');
    expect(store.getUi().railView).toBe('skills');
  });
});
