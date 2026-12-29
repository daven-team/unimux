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
/** What a file says, where that matters. */
let texts: Record<string, string> = {};
const listeners: Array<() => void> = [];
const api = { save: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(), overrideForProject: vi.fn(), resolveMirror: vi.fn() };

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const field = (testId: string) => q(testId) as HTMLInputElement;
const toasts = () => document.querySelector('.ui-toast-host')?.textContent ?? '';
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
      on: (channel: string, cb: () => void) => {
        if (channel !== 'skills:changed') return () => undefined;
        listeners.push(cb);
        return () => { listeners.splice(listeners.indexOf(cb), 1); };
      },
      skills: {
        list: async () => skills,
        read: async (ref: string) => { const entry = skills.find((s) => s.skillRef === ref); return entry ? { ok: true, entry, text: texts[ref] ?? `---\nname: ${entry.name}\ndescription: d\n---\nBody\n` } : { ok: false, code: 'notFound' }; },
        ...api,
      },
      // Agent mode was not opened, so nothing has read the names of the agents.
      catalog: { list: async () => [{ agentRef: 'unimux:reviewer', scope: 'unimux', projectId: null, problems: [], hash: '1', editable: true, path: 'C:\\a.md', readByClaude: false, def: { name: 'reviewer', description: '', instructions: '', tools: null, model: null, color: null, extra: {}, unimux: { displayName: 'Recenzent kodu' } } }] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  (await load('catalog/views')).chooseReadyTab('skills');
  store = await load('store');
  parts = [(await load('catalog/readyPage/ReadyPage')).default, (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost, (await load('ui/Toast')).ToastHost];
});

beforeEach(async () => {
  for (const f of Object.values(api)) f.mockReset().mockResolvedValue({ ok: true, entry: skill('user:lint') });
  texts = {};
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
  it('has one calm card for a skill, the project first, and what is off or wrong in its place', async () => {
    expect([...document.querySelectorAll('[data-testid^="skill-row-"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['skill-row-project-p-deploy', 'skill-row-user-lint']);
    expect(q('skill-row-project-p-deploy').textContent).toBe('deployThis project · disabled · About deploy');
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

  it('is searched by the shown words, the ready ones with the own ones', async () => {
    const search = q('skills-search').querySelector('input')!;
    await typeInto(search, 'dep');
    expect([q('skill-row-user-lint'), q('skill-row-project-p-deploy') !== null, q('starter-bug-report')]).toEqual([null, true, null]);
    await typeInto(search, 'bug report');
    expect([q('skills-list'), q('starter-bug-report') !== null]).toEqual([null, true]);
    await typeInto(search, 'zzz');
    expect([q('skills-page').textContent!.includes('zzz'), document.querySelectorAll('[data-testid^="starter-"], [data-testid^="skill-row-"]').length]).toEqual([true, 0]);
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

  it('adds a ready skill where it was pressed, and has it on top only when the page is opened again', async () => {
    skills = [];
    await changed();
    // Nothing of the user's: the ready ones begin the page, and there is nothing to explain.
    expect([q('skills-list'), q('skills-page').dataset.pageState]).toEqual([null, 'ready']);
    expect(await axeViolations(q('skills-page'))).toEqual([]);
    api.save.mockImplementation(async (ref: string, text: string) => {
      const entry = skill(ref, { description: /^description: (.*)$/m.exec(text)![1] });
      skills = [...skills, entry];
      return { ok: true, entry };
    });
    const { starterSkill } = await load('starterGallery/content/skills');
    const { translate } = await import('../src/shared/i18n');
    const title = translate('en', starterSkill('bug-report').title);
    const place = () => [...document.querySelectorAll('[data-testid="ready-code"] .ui-item')].map((el) => el.getAttribute('data-testid'));
    const before = place();
    q('starter-add-bug-report').focus();
    await click('starter-add-bug-report');
    await changed();
    expect(api.save.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([['user:bug-report', null]]);
    expect([place(), q('starter-add-bug-report'), q('starter-has-bug-report').textContent]).toEqual([before, null, 'Added']);
    expect(document.activeElement).toBe(q('starter-bug-report'));
    expect(q('skills-list')).toBeNull();
    expect([...document.querySelectorAll('[role="status"]')].map((el) => el.textContent)).toContain(`Skill added: ${title}`);
    // Its preview does not offer it a second time.
    await click('starter-bug-report');
    expect([q('gallery-add'), q('gallery-added') !== null]).toEqual([null, true]);
    await click('gallery-close');
    await mounted.unmount();
    mounted = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
    expect([q('starter-bug-report'), q('skill-row-user-bug-report').textContent]).toEqual([null, expect.stringContaining(title)]);
    // It is deleted by the name it was chosen by, and is offered again.
    await menuOf('user-bug-report');
    await click('skill-menu-remove');
    expect(q('dialog-confirm').textContent).toContain(`Delete the skill ${title}?`);
    await click('confirm-ok');
    skills = [];
    await changed();
    expect([q('starter-add-bug-report') !== null, q('skills-list'), document.activeElement]).toEqual([true, null, q('skill-new')]);
  });

  it('says in the editor who reads a skill, and makes every missing copy with one button', async () => {
    skills = [skill('user:lint', { readBy: ['claude'], mirrors: [{ provider: 'codex', dir: 'C:\\c\\lint', status: 'missing' }, { provider: 'cursor', dir: 'C:\\a\\lint', status: 'missing' }, { provider: 'gemini', dir: 'C:\\a\\lint', status: 'missing' }] })];
    await changed();
    await click('skill-row-user-lint');
    expect(q('skill-editor-readers').textContent).toContain('Available to: Claude');
    await click('skill-copy-make-user-lint');
    expect(api.resolveMirror.mock.calls).toEqual([['user:lint', 'codex', 'overwrite'], ['user:lint', 'cursor', 'overwrite']]);
    await click('skill-editor-cancel');
  });

  it('writes over one kept copy at a time, and says what that deletes', async () => {
    const codex = { provider: 'codex', dir: 'C:\\c\\lint', status: 'kept' } as const;
    const gemini = { provider: 'gemini', dir: 'C:\\a\\lint', status: 'kept' } as const;
    skills = [skill('user:lint', { mirrors: [codex, gemini] })];
    await changed();
    await click('skill-row-user-lint');
    q('skill-look-kept-user-lint').focus();
    await click('skill-look-kept-user-lint');
    expect(q('skill-look').textContent).toContain('deletes the changes in the copy for good');
    expect(['C:\\c\\lint', 'C:\\a\\lint'].every((dir) => q('skill-look').textContent!.includes(dir))).toBe(true);
    expect(await axeViolations(q('skill-look'))).toEqual([]);
    await click('skill-copy-overwrite-user-lint-codex');
    expect(api.resolveMirror.mock.calls).toEqual([['user:lint', 'codex', 'overwrite']]);
    skills = [skill('user:lint', { mirrors: [gemini] })];
    await act(async () => { (document.activeElement as HTMLElement).blur(); });
    await changed();
    expect([q('skill-copy-overwrite-user-lint-codex'), document.activeElement]).toEqual([null, q('skill-look')]);
    await click('skill-look-close');
    expect(document.activeElement).toBe(q('skill-look-kept-user-lint'));
    await click('skill-editor-cancel');
  });

  it('keeps the focus and what was typed in the editor a copy is settled from', async () => {
    await click('skill-row-user-lint');
    await typeInto(field('text'), 'MY LONG EDIT');
    q('skill-look-copy-user-lint').focus();
    await click('skill-look-copy-user-lint');
    await click('skill-copy-keep-user-lint-codex');
    skills = [skill('user:lint', { mirrors: [{ provider: 'codex', dir: 'C:\\a\\lint', status: 'kept' }] })];
    await changed();
    expect([q('skill-look'), document.activeElement]).toEqual([null, q('skill-editor')]);
    // A row under the editor opens nothing over what is typed.
    await click('skill-row-user-lint');
    expect(field('text').value).toBe('MY LONG EDIT');
  });

  it('says which copy could not be made after a skill was saved, added or turned on', async () => {
    const failed = [{ provider: 'codex', dir: 'x', status: 'missing' }] as const;
    api.save.mockImplementation(async (ref: string) => ({ ok: true, entry: skill(ref, { mirrors: [...failed] }) }));
    const said = (n: string) => expect(toasts()).toContain(`The copy of this skill for Codex could not be saved. Open the skill to try again.${n}`);
    await click('skill-row-user-lint');
    await click('skill-editor-save');
    said('');
    await click('starter-add-bug-report');
    said('×2');
    skills = [skill('project:p:deploy', { mirrors: [...failed] })];
    await changed();
    skills = [skill('project:p:deploy', { enabled: false, mirrors: [...failed] })];
    await changed();
    await menuOf('project-p-deploy');
    skills = [skill('project:p:deploy', { mirrors: [...failed] })];
    await click('skill-menu-enabled');
    said('×3');
  });

  it('adds every ready skill that was pressed while another is still being written', async () => {
    const answers: Array<() => void> = [];
    api.save.mockImplementation((ref: string) => new Promise((resolve) => { answers.push(() => resolve({ ok: true, entry: skill(ref) })); }));
    await click('starter-add-bug-report');
    await click('starter-add-commit-message');
    expect(api.save.mock.calls.map(([ref]) => ref)).toEqual(['user:bug-report', 'user:commit-message']);
    expect(['bug-report', 'commit-message', 'test-design'].map((id) => q(`starter-add-${id}`).getAttribute('aria-busy'))).toEqual(['true', 'true', null]);
    await act(async () => { for (const answer of answers) answer(); });
    expect([q('starter-has-bug-report') !== null, q('starter-has-commit-message') !== null]).toEqual([true, true]);
  });

  it('offers a ready skill beside another skill of that name, and not beside its own with other words', async () => {
    const { starterSkill } = await load('starterGallery/content/skills');
    const { text } = starterSkill('commit-message');
    skills = [skill('user:commit-message', { description: 'My very own thing' }), skill('user:bug-report', { description: 'Mine' })];
    texts = { 'user:commit-message': '---\nname: commit-message\ndescription: My very own thing\n---\nOther.\n', 'user:bug-report': starterSkill('bug-report').text.replace(/^description: .*$/m, 'description: Mine') };
    await changed();
    expect([q('starter-commit-message') !== null, q('starter-bug-report')]).toEqual([true, null]);
    expect(q('skill-row-user-commit-message').textContent).toContain('commit-messageMy very own thing');
    await click('starter-add-commit-message');
    expect(api.save).toHaveBeenCalledWith('user:commit-message-2', text.replace('name: commit-message', 'name: commit-message-2'), null);
  });

  it('calls a duplicate and the version for the project like the ready skill they are made of', async () => {
    const { description } = (await load('starterGallery/content/skills')).starterSkill('bug-report');
    const path = 'C:\\p\\.claude\\skills\\bug-report-p\\SKILL.md';
    skills = [skill('user:bug-report', { description }), skill('user:bug-report-2', { description }), skill('user:bug-report-js', { description }), skill('project:p:bug-report-p', { description, path })];
    await changed();
    const titles = [...document.querySelectorAll('[data-testid^="skill-row-"] .ui-item-title')].map((el) => el.textContent);
    expect(titles).toEqual(['Bug report', 'Bug report', 'Bug report 2', 'bug-report-js']);
    await click('skill-row-project-p-bug-report-p');
    expect(q('skill-editor-title').textContent).toBe('Bug report (This project)');
    await click('skill-editor-cancel');
    // The project has its version: nothing is made a second time.
    expect(await menuOf('user-bug-report')).toEqual(['duplicate', 'version', 'enabled', 'reveal', 'remove']);
    await click('skill-menu-version');
    expect([q('skill-editor-title').textContent, api.overrideForProject.mock.calls]).toEqual(['Bug report (This project)', []]);
  });

  it('gives the focus to the next card when a skill is deleted, and to the button when it was the last', async () => {
    for (const [slug, next] of [['project-p-deploy', 'skill-row-user-lint'], ['user-lint', 'skill-new']]) {
      q(`skill-menu-${slug}`).focus();
      await menuOf(slug);
      await click('skill-menu-remove');
      await click('confirm-ok');
      skills = skills.filter(({ skillRef }) => skillRef.replaceAll(':', '-') !== slug);
      await changed();
      expect(document.activeElement).toBe(q(next));
    }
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
    expect(q('skill-editor').textContent).toContain('Agents will see it as: lodz-testy');
    await click('skill-editor-save');
    expect([api.save.mock.calls.length, document.activeElement]).toEqual([0, q('skill-editor-text')]);
    await typeInto(field('skill-editor-text'), '# Tests\n\nUse when: testing\n\nRun it.');
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('user:lodz-testy', '---\nname: lodz-testy\ndescription: "Use when: testing"\n---\n\n# Tests\n\nUse when: testing\n\nRun it.\n', null);
    expect(q('skill-editor')).toBeNull();
  });

  it('finds a free name for one without a letter agents can read', async () => {
    skills = [skill('user:skill')];
    await changed();
    await click('skill-new');
    await typeInto(field('skill-editor-name'), 'Проверка кода');
    expect(q('skill-editor').textContent).toContain('Agents will see it as: skill-2');
    await typeInto(field('skill-editor-text'), 'Read the changes.');
    await click('skill-editor-save');
    expect(api.save.mock.calls[0][0]).toBe('user:skill-2');
  });

  it('opens what was written in plain words as those words, and describes the skill anew', async () => {
    texts = { 'user:lint': '---\nname: lint\ndescription: "Look at the tests."\n---\n\nLook at the tests.\n\nThen the rest.\n' };
    await click('skill-row-user-lint');
    expect([field('skill-editor-text').value, q('text')]).toEqual(['Look at the tests.\n\nThen the rest.', null]);
    expect(await axeViolations(q('skill-editor'))).toEqual([]);
    await typeInto(field('skill-editor-text'), 'Look at the names.\n\nThen the rest.');
    await click('skill-editor-file');
    const file = '---\nname: lint\ndescription: "Look at the names."\n---\n\nLook at the names.\n\nThen the rest.\n';
    expect([field('text').value, q('skill-editor-text'), document.activeElement]).toEqual([file, null, q('skill-editor')]);
    await click('skill-editor-save');
    expect(api.save).toHaveBeenCalledWith('user:lint', file, 'lint#1');
    // A duplicate begins with the same words.
    await menuOf('user-lint');
    await click('skill-menu-duplicate');
    expect(field('skill-editor-text').value).toBe('Look at the tests.\n\nThen the rest.');
    await click('skill-editor-save');
    expect(api.save).toHaveBeenLastCalledWith('user:lint-2', texts['user:lint'].replace('name: lint', 'name: lint-2'), null);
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
