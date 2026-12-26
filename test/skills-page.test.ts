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
let React: any; let store: any; let parts: any[];
let mounted: Mounted;
let skills: SkillEntry[] = [];
const listeners: Array<() => void> = [];
const api = { save: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(), overrideForProject: vi.fn(), resolveMirror: vi.fn() };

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
  it('has one calm row for a skill, the project first, and what is off or wrong in its place', async () => {
    expect([...document.querySelectorAll('[data-testid^="skill-row-"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['skill-row-project-p-deploy', 'skill-row-user-lint']);
    expect(q('skill-row-project-p-deploy').textContent).toBe('deployAbout deployThis project, disabled');
    // A copy that is not there yet and a provider that gets a path are nothing to decide.
    const missing = [{ provider: 'codex', dir: 'x', status: 'missing' }] as const;
    skills = [...skills, skill('user:format', { mirrors: [...missing], problems: [{ code: 'notReadByProvider', field: null, detail: 'codex' }] }), skill('user:broken', { problems: [{ code: 'nameMismatch', field: null, detail: 'other' }] })];
    await changed();
    expect(q('skill-row-user-format').textContent).toBe('formatAbout format');
    expect(q('skill-row-user-lint').textContent).toBe('lintSomeone changed the copy for Codex, Gemini.View');
    expect(await axeViolations(q('skills-page'))).toEqual([]);
    // What cannot be saved here is shown, and repaired by hand.
    await click('skill-row-user-broken');
    expect(q('skill-editor')).toBeNull();
    await click('skill-look-user-broken');
    expect(q('skill-look-problems').textContent).toContain('The name in the file (other) differs from the folder name.');
    await click('skill-look-close');
  });

  it('can be searched from eight skills on', async () => {
    expect(q('skills-search')).toBeNull();
    skills = [...skills, ...['a', 'b', 'c', 'd', 'e', 'f'].map((name) => skill(`user:${name}`))];
    await changed();
    const search = q('skills-search').querySelector('input')!;
    await typeInto(search, 'dep');
    expect([q('skill-row-user-lint'), q('skill-row-project-p-deploy') !== null, q('skills-ready')]).toEqual([null, true, null]);
    await typeInto(search, 'zzz');
    expect(q('skills-page').textContent).toContain('zzz');
    // Below eight again, what was typed hides nothing.
    skills = skills.slice(0, 2);
    await changed();
    expect(q('skill-row-user-lint')).not.toBeNull();
  });

  it('is found again when it could not be read', async () => {
    await mounted.unmount();
    const list = vi.spyOn(window.mc.skills, 'list').mockRejectedValue(new Error('no'));
    mounted = await mount(React.createElement(parts[0]));
    expect(q('skills-page').dataset.pageState).toBe('error');
    list.mockRestore();
    await act(async () => { q('skills-page').querySelector<HTMLElement>('.ui-page__body button')!.click(); });
    expect(q('skill-row-user-lint')).not.toBeNull();
  });

  it('takes a ready skill without leaving the page, and the shelf goes on under the first one', async () => {
    skills = [];
    await changed();
    expect(q('skills-page').dataset.pageState).toBe('empty');
    expect(q('skills-page').textContent).not.toContain('SKILL.md');
    expect(await axeViolations(q('skills-page'))).toEqual([]);
    const ready = () => [...document.querySelectorAll('[data-testid^="starter-add-"]')].map((el) => el.getAttribute('data-testid')!.slice('starter-add-'.length));
    const [first, next] = ready();
    api.save.mockImplementation(async (ref: string, text: string) => {
      const entry = skill(ref, { description: /^description: (.*)$/m.exec(text)![1] });
      skills = [...skills, entry];
      return { ok: true, entry };
    });
    q(`starter-add-${first}`).focus();
    await click(`starter-add-${first}`);
    await changed();
    expect(api.save.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([[`user:${first}`, null]]);
    expect(ready()).not.toContain(first);
    expect(document.activeElement).toBe(q(`starter-add-${next}`));
    // It keeps the name it was chosen by, and is searched and deleted by it.
    const { starterSkill } = await load('starterGallery/content/skills');
    const { translate } = await import('../src/shared/i18n');
    const title = translate('en', starterSkill(first).title);
    expect(q(`skill-row-user-${first}`).textContent).toContain(title);
    expect(document.querySelector('[role="status"]')!.textContent).toBe(`Skill added: ${title}`);
    for (const id of ready()) { await click(`starter-add-${id}`); await changed(); }
    expect(q('skills-ready')).toBeNull();
    await menuOf(`user-${first}`);
    await click('skill-menu-remove');
    expect(q('dialog-confirm').textContent).toContain(`Delete the skill ${title}?`);
    await click('confirm-cancel');
  });

  it('says in the editor who reads a skill, and makes every missing copy with one button', async () => {
    skills = [skill('user:lint', { readBy: ['claude'], mirrors: [{ provider: 'codex', dir: 'C:\\c\\lint', status: 'missing' }, { provider: 'cursor', dir: 'C:\\a\\lint', status: 'missing' }, { provider: 'gemini', dir: 'C:\\a\\lint', status: 'missing' }] })];
    await changed();
    await click('skill-row-user-lint');
    expect(q('skill-editor-readers').textContent).toContain('Read by: Claude');
    await click('skill-copy-make-user-lint');
    expect(api.resolveMirror.mock.calls).toEqual([['user:lint', 'codex', 'overwrite'], ['user:lint', 'cursor', 'overwrite']]);
    skills = [skill('user:lint', { mirrors: [{ provider: 'codex', dir: 'C:\\c\\lint', status: 'kept' }] })];
    await changed();
    await click('skill-copy-replace-user-lint');
    expect(api.resolveMirror.mock.calls.slice(2)).toEqual([['user:lint', 'codex', 'overwrite']]);
    await click('skill-editor-cancel');
  });

  it('asks once about a copy two providers read, and is back at the row when it is settled', async () => {
    await click('skill-look-user-lint');
    expect(document.querySelectorAll('[data-testid^="skill-copy-keep-"]')).toHaveLength(1);
    expect(q('skill-look').textContent).toContain('C:\\a\\lint');
    expect(await axeViolations(q('skill-look'))).toEqual([]);
    await click('skill-copy-keep-user-lint-codex');
    await click('skill-copy-overwrite-user-lint-codex');
    expect(api.resolveMirror.mock.calls).toEqual([['user:lint', 'codex', 'keep'], ['user:lint', 'codex', 'overwrite']]);
    skills = [skill('user:lint')];
    await changed();
    expect(q('skill-look')).toBeNull();
    expect(document.activeElement).toBe(q('skill-row-user-lint'));
  });

  it('writes a new skill into the project it was begun in, also when another project came to the front meanwhile', async () => {
    await click('skill-new');
    await typeInto(field('skill-editor-name'), 'made');
    await typeInto(field('skill-editor-text'), 'About it');
    await click('skill-editor-scope-project');
    await act(async () => { store.update((s: any) => ({ ...s, projects: [...s.projects, { ...s.projects[0], id: 'p2', path: 'C:\\p2' }], activeProjectId: 'p2' })); });
    await click('skill-editor-save');
    expect(api.save.mock.calls.map(([ref]) => ref)).toEqual(['project:p:made']);
  });

  it('makes a new skill from a name people read and what it teaches', async () => {
    await click('skill-new');
    expect(await axeViolations(q('skill-editor'))).toEqual([]);
    await click('skill-editor-save');
    expect([api.save.mock.calls.length, document.activeElement]).toEqual([0, q('skill-editor-name')]);
    await typeInto(field('skill-editor-name'), 'Łódź: testy!');
    expect(q('skill-editor').textContent).toContain('lodz-testy');
    await click('skill-editor-save');
    expect([api.save.mock.calls.length, document.activeElement]).toEqual([0, q('skill-editor-text')]);
    await typeInto(field('skill-editor-text'), '# Tests\n\nUse when: testing\n\nRun it.');
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('user:lodz-testy', '---\nname: lodz-testy\ndescription: "Use when: testing"\n---\n\n# Tests\n\nUse when: testing\n\nRun it.\n', null);
    expect(q('skill-editor')).toBeNull();
  });

  it('keeps the editor open while it loads the file again behind another page', async () => {
    const { RailViewHost } = await load('shell/RailViewHost');
    const shown = (active: string | null) => React.createElement(RailViewHost, { active, pages: [{ id: 'skills', view: parts[0] }] });
    await mounted.rerender(shown('skills'));
    await click('skill-row-user-lint');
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
    await click('skill-row-user-lint');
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
    expect(await menuOf('user-lint')).toEqual(['duplicate', 'override', 'enabled', 'reveal', 'remove']);
    await click('skill-menu-duplicate');
    expect(field('skill-editor-name').value).toBe('lint-2');
    await typeInto(field('skill-editor-name'), 'lint-js');
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('user:lint-js', '---\nname: lint-js\ndescription: d\n---\nBody\n', null);
  });

  it('turns on, makes a version for the project and deletes', async () => {
    expect(await menuOf('project-p-deploy')).toEqual(['duplicate', 'enabled', 'reveal', 'remove']);
    await click('skill-menu-enabled');
    expect(api.setEnabled).toHaveBeenCalledWith('project:p:deploy', true);
    await menuOf('user-lint');
    await click('skill-menu-override');
    expect(api.overrideForProject).toHaveBeenCalledWith('user:lint', 'p');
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
});
