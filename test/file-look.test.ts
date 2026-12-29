// @vitest-environment jsdom
// The file surfaces on the design system (1.3.0): the preview dialog, find and replace in a project, the notices and states of a
// file tab, the brand colours of the marks.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let store: any; let files: any; let Modals: any; let FileEditor: any;
let mounted: Mounted | null = null;
const calls: unknown[][] = [];
const found = { ok: true, matches: 2, skipped: 0, scanned: 1, truncated: false, files: [{ path: 'src/a.ts', matches: [
  { line: 1, column: 1, preview: 'const one = 1;', matchStart: 6, matchLength: 3, text: 'one' },
  { line: 4, column: 3, preview: '  one();', matchStart: 2, matchLength: 3, text: 'one' },
] }] };

beforeAll(async () => {
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined,
    readProjectFile: async () => ({ kind: 'text', text: 'hello', size: 5, truncated: false }),
    searchProject: async (...args: unknown[]) => { calls.push(['search', ...args]); return found; },
    replaceInProject: async (...args: unknown[]) => { calls.push(['replace', ...args]); return { ok: true, replaced: 1, files: [] }; },
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }),
    loadSnapshot: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  files = await import(/* @vite-ignore */ `${base}files`);
  ({ Modals } = await import(/* @vite-ignore */ `${base}components/Modals`));
  ({ FileEditor } = await import(/* @vite-ignore */ `${base}components/FileEditor`));
}, 60000);

beforeEach(() => act(async () => {
  calls.length = 0;
  store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Alpha', path: 'C:/p', color: '#3b82f6', tabs: [], archive: [] }] } }));
}));
afterEach(async () => {
  await act(async () => { store.setUi({ dialog: null, modal: null }); files.useFileStore.setState({ documents: [], activeFileId: null }); });
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const open = async (modal: object) => {
  mounted = await mount(h(Modals));
  await act(async () => { store.setUi({ modal }); });
};
/** Waits in short acts: React applies the updates of an act when it ends. */
const until = async (check: () => unknown) => {
  for (let i = 0; i < 100 && !check(); i++) await act(() => new Promise<void>((done) => { setTimeout(done, 25); }));
  expect(check()).toBeTruthy();
};

describe('the preview of a file', () => {
  it('is a named dialog with the text, the wrap toggle and the actions, and Esc closes it', async () => {
    await open({ kind: 'file', projectId: 'p', relativePath: 'src/a.ts' });
    await until(() => tid('file-preview'));
    expect([tid('dialog-file-preview')!.getAttribute('role'), tid('dialog-file-preview-title')!.textContent, tid('file-preview')!.textContent]).toEqual(['dialog', 'a.ts', 'hello']);
    expect(await axeViolations(tid('dialog-file-preview')!)).toEqual([]);
    const wrap = tid('file-editor-toolbar')!.querySelector('button')!;
    await click(wrap);
    expect([wrap.getAttribute('aria-pressed'), tid('file-preview')!.classList.contains('wrap')]).toEqual(['true', true]);
    expect(tid('dialog-file-preview-foot')!.querySelectorAll('button')).toHaveLength(3);
    await press(wrap, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });
});

describe('find and replace in a project', () => {
  it('searches as you type with the toggles, and Esc closes it although the field holds text', async () => {
    await open({ kind: 'search', projectId: 'p' });
    const query = tid('find-query') as HTMLInputElement;
    expect(document.activeElement).toBe(query);
    await typeInto(query, 'one');
    await click(tid('find-toggle-case')!);
    expect(tid('find-toggle-case')!.getAttribute('aria-pressed')).toBe('true');
    await until(() => document.querySelectorAll('[data-testid="find-match"]').length === 2);
    expect(calls.at(-1)).toMatchObject(['search', 'p', { query: 'one', caseSensitive: true }]);
    expect(await axeViolations(tid('dialog-find-replace')!)).toEqual([]);
    // The name of a file folds its matches.
    await click(tid('find-file')!.querySelector('header button')!);
    expect(document.querySelectorAll('[data-testid="find-match"]')).toHaveLength(0);
    // An Esc that ends an IME composition is not a request to close.
    await press(query, 'Escape', { isComposing: true });
    expect([store.getUi().modal !== null, query.value]).toEqual([true, 'one']);
    await press(query, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });

  it('replaces one match with the typed text', async () => {
    await open({ kind: 'search', projectId: 'p' });
    await typeInto(tid('find-query') as HTMLInputElement, 'one');
    await typeInto(tid('find-replacement') as HTMLInputElement, 'two');
    await until(() => tid('find-match-replace'));
    await click(tid('find-match-replace')!);
    expect(calls.filter((c) => c[0] === 'replace')).toMatchObject([['replace', 'p', { replacement: 'two', scope: { kind: 'match', path: 'src/a.ts', line: 1, column: 1 } }]]);
  });
});

describe('a file tab', () => {
  const tab = async (doc: object) => {
    await act(async () => { files.useFileStore.setState({ documents: [{ id: 'd', projectId: 'p', relativePath: 'a.md', name: 'a.md', text: '# Hi', savedText: '# Hi', diskText: '# Hi', status: 'ready', saving: false, error: null, wrap: false, ...doc }], activeFileId: 'd' }); });
    mounted = await mount(h(FileEditor));
  };

  it('switches Markdown between the preview and the source with one radio group', async () => {
    await tab({});
    const chosen = () => tid('markdown-view-toggle')!.querySelector('[aria-checked="true"]')!;
    const before = chosen();
    expect(tid('markdown-preview')!.querySelector('h1')!.textContent).toBe('Hi');
    await click(tid('markdown-view-toggle')!.querySelector('[aria-checked="false"]')!);
    expect([chosen() === before, !!tid('markdown-preview'), !!document.querySelector('.cm-content')]).toEqual([false, false, true]);
  });

  it('has one head, where Save is only while there is something to save', async () => {
    await tab({ relativePath: 'docs/a.md', markdownView: 'source' });
    expect(document.querySelectorAll('.ui-work-head')).toHaveLength(1);
    expect(tid('file-editor-toolbar')!.textContent).toContain('docs');
    expect(tid('file-save')).toBeNull();
    // The tab has the cross; the head has none.
    expect([...tid('file-editor-toolbar')!.querySelectorAll('button')].filter((el) => /zamknij|close/i.test(el.getAttribute('aria-label') ?? ''))).toEqual([]);
    await act(async () => { files.useFileStore.setState((st: any) => ({ documents: st.documents.map((d: any) => ({ ...d, text: '# Hey' })) })); });
    expect([tid('file-save')!.dataset.action, tid('editor-save-status')!.dataset.state]).toEqual(['save', 'dirty']);
    await act(async () => { files.useFileStore.setState((st: any) => ({ documents: st.documents.map((d: any) => ({ ...d, savedText: '# Hey' })) })); });
    expect([tid('file-save'), tid('editor-save-status')!.dataset.state]).toEqual([null, undefined]);
  });

  it('gives a narrow head to the name and to Save: the views go into the menu and the way into the tooltip', async () => {
    const { ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(373);
    try {
      await act(async () => { files.useFileStore.setState({ documents: [{ id: 'd', projectId: 'p', relativePath: 'docs/a.md', name: 'a.md', text: '# Hey', savedText: '# Hi', diskText: '# Hi', status: 'ready', saving: false, error: null, wrap: false }], activeFileId: 'd' }); });
      mounted = await mount(h('div', null, h(ContextMenuHost), h(FileEditor)));
      const head = tid('file-editor-toolbar')!.querySelector('h2')!;
      expect([head.textContent, head.querySelector('[title]')!.getAttribute('title')!.endsWith('docs / a.md')]).toEqual(['a.md', true]);
      expect([tid('markdown-view-toggle'), !!tid('file-save')]).toEqual([null, true]);
      await click(tid('file-more')!);
      const views = () => [...document.querySelectorAll('[data-action^="view-"]')];
      expect(views().map((el) => [el.textContent, el.getAttribute('aria-checked')])).toEqual([['Preview', 'true'], ['Source', 'false']]);
      await click(views()[1]);
      expect(tid('markdown-preview')).toBeNull();
    } finally { width.mockRestore(); }
  });

  it('keeps the rest in its menu', async () => {
    const { ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`);
    await act(async () => { files.useFileStore.setState({ documents: [{ id: 'd', projectId: 'p', relativePath: 'a.ts', name: 'a.ts', text: 'x', savedText: 'x', diskText: 'x', status: 'ready', saving: false, error: null, wrap: false }], activeFileId: 'd' }); });
    mounted = await mount(h('div', null, h(ContextMenuHost), h(FileEditor)));
    await click(tid('file-more')!);
    expect([...document.querySelectorAll('[role^="menuitem"]')].map((el) => el.getAttribute('data-action'))).toEqual(expect.arrayContaining(['wrap', 'split-view', 'open-editor', 'copy-path']));
  });

  it('announces both conflicts as an alert, once, with the three choices', async () => {
    for (const diskConflict of ['changed', 'save']) {
      await tab({ diskConflict, text: '# Mine' });
      const alerts = [...document.querySelectorAll('[role="alert"]')];
      expect(alerts, diskConflict).toHaveLength(1);
      expect(alerts[0].contains(tid('file-disk-conflict-text')), diskConflict).toBe(true);
      expect([tid('file-disk-conflict')!.dataset.state, tid('file-disk-conflict-actions')!.querySelectorAll('button').length]).toEqual([diskConflict, 3]);
      await mounted!.unmount();
    }
  });

  it('has rows of a table as high as the css draws them', async () => {
    await tab({ relativePath: 'a.csv', name: 'a.csv', text: 'x,y\n1,2\n3,4' });
    const { ROW_H } = await import(/* @vite-ignore */ `${base}theme/tokens`);
    const rows = [...document.querySelectorAll<HTMLElement>('.data-row:not(.data-head)')];
    expect(rows.map((el) => el.style.top)).toEqual(['0px', `${ROW_H}px`]);
    expect(readFileSync('src/renderer/src/components/fileViews.css', 'utf8')).toMatch(/\.data-row \{[^}]*height: calc\(var\(--row-h\)/);
  });

  it('says why a binary file is not shown and offers what can be done', async () => {
    await tab({ relativePath: 'a.bin', name: 'a.bin', status: 'binary', text: '' });
    const empty = tid('file-editor')!.querySelector('.file-unshown')!;
    expect(empty.textContent).toContain('a.bin');
    expect(empty.querySelectorAll('button')).toHaveLength(2);
    expect(await axeViolations(tid('file-editor')!)).toEqual([]);
  });

  it('says once that a file is gone, with the ways out beside it', async () => {
    await tab({ relativePath: 'a.txt', name: 'a.txt', status: 'error', text: '', error: 'Plik lub folder już nie istnieje. Odśwież listę.' });
    const editor = tid('file-editor')!;
    expect(editor.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(editor.querySelector('.file-unshown')).toBeNull();
    const problem = tid('remote-notice')!;
    expect(problem.textContent).toContain('This file is no longer there.');
    expect([...problem.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again', 'Close tab']);
    expect(await axeViolations(editor)).toEqual([]);
  });
});

describe('brand colours', () => {
  it('every system and database mark has its colour', async () => {
    const { OS_ICONS } = await import(/* @vite-ignore */ `${base}components/ssh/osIcons`);
    for (const [os, icon] of Object.entries<{ color: string }>(OS_ICONS)) expect(icon.color, os).toMatch(/^(#[0-9a-f]{6}|currentColor)$/);
    const { DbKindIcon } = await import(/* @vite-ignore */ `${base}components/db/DbKindIcon`);
    for (const props of [{ kind: 'postgres' }, { kind: 'mysql' }, { kind: 'mysql', flavor: 'mariadb' }, { kind: 'sqlite' }, { kind: 'redis' }]) {
      const view = await mount(h(DbKindIcon, props));
      const [mark, lines] = view.container.querySelectorAll('path');
      expect(mark.getAttribute('style'), JSON.stringify(props)).toMatch(/fill: color-mix\(in srgb, #[0-9a-f]{6} var\(--ink-share\), var\(--text-primary\)\)/);
      if (lines) expect(lines.getAttribute('fill')).toBe('#ffffff');
      await view.unmount();
    }
  });
});
