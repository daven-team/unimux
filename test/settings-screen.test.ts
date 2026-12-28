// @vitest-environment jsdom
// Settings over the whole window: the way in, the one X that closes them, what stays under them, and who else may leave them.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
// The page itself is test/settings-page.test.ts; here it is a field with something typed in it.
vi.mock('../src/renderer/src/components/SettingsPage', async () => {
  const { createElement } = await import('react');
  return { SettingsPage: () => createElement('input', { 'data-testid': 'draft', 'aria-label': 'Draft' }) };
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (file: string) => import(/* @vite-ignore */ `../src/renderer/src/${file}`);
let store: any; let settings: any; let rail: any; let files: any; let agent: any;
let Window: any; let h: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
    providers: { list: async () => [] },
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  ({ createElement: h } = await import('react'));
  store = await load('store');
  settings = await load('settings/openSettings');
  rail = await load('shell/railView');
  files = await load('files');
  agent = await load('agent/agentUi');
  const { SettingsScreen } = await load('settings/SettingsScreen');
  // The window of App.tsx: the covered parts, and Settings beside them.
  Window = () => {
    const isUnder = store.useStore((st: any) => st.ui.settingsActive);
    return h('div', null,
      h('div', { 'data-under-settings': true, inert: isUnder },
        h('button', { 'data-testid': 'titlebar-settings', onClick: () => settings.openSettings() }, 'Settings'),
        h('textarea', { 'data-testid': 'work', 'aria-label': 'Work' })),
      h(SettingsScreen));
  };
}, 60_000);

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const run = (f: () => unknown) => act(async () => { await f(); });
const isOpen = () => store.getUi().settingsActive;
/** Past the way out, and past the first load of the page. */
const settle = () => act(async () => { await new Promise((done) => { setTimeout(done, 150); }); });
const open = async (...where: unknown[]) => {
  await run(() => settings.openSettings(...where));
  await vi.waitFor(async () => { await act(async () => undefined); expect($('draft')).not.toBeNull(); });
};

beforeEach(async () => {
  store.setUi({ settingsActive: false, settingsSection: null, railView: null });
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  mounted = await mount(h(Window));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('Settings over the window', () => {
  it('open from the title bar with a named X, reached first, and with the app under them inert', async () => {
    expect($('settings-screen')).toBeNull();
    await run(() => $('titlebar-settings')!.click());
    await open();
    const screen = $('settings-screen')!;
    expect(screen.contains(document.activeElement)).toBe(true);
    expect([$('settings-close')!.getAttribute('aria-label'), $('settings-close')!.tagName]).toEqual(['Close settings', 'BUTTON']);
    expect(screen.querySelector('button, input')).toBe($('settings-close'));
    expect($('work')!.closest('[inert]')).not.toBeNull();
    expect(await axeViolations(screen)).toEqual([]);
  });

  it('close with the X alone: Escape and a press beside the page change nothing', async () => {
    await open();
    for (const el of [document.activeElement!, $('draft')!, document.body]) await press(el, 'Escape');
    await run(() => { for (const type of ['pointerdown', 'mousedown', 'click']) $('settings-drag')!.dispatchEvent(new MouseEvent(type, { bubbles: true })); });
    expect(isOpen()).toBe(true);
    await run(() => $('settings-close')!.click());
    expect([isOpen(), $('work')!.closest('[inert]')]).toEqual([false, null]);
    await settle();
    expect($('settings-screen')).toBeNull();
  });

  it('give the focus back to where it was, also when something short-lived opened them', async () => {
    $('work')!.focus();
    const row = document.createElement('button');
    document.body.appendChild(row);
    row.focus();
    await open();
    row.remove();
    await run(() => $('settings-close')!.click());
    expect(document.activeElement).toBe($('work'));
  });

  it('give the focus to their button when what had it is gone', async () => {
    const cell = document.createElement('button');
    $('work')!.parentElement!.appendChild(cell);
    cell.focus();
    await open();
    cell.remove();
    await run(() => $('settings-close')!.click());
    expect(document.activeElement).toBe($('titlebar-settings'));
  });

  it('stay on the screen when a section is asked for again', async () => {
    await open();
    const screen = $('settings-screen');
    await run(() => settings.openSettings('advanced'));
    expect([$('settings-screen'), isOpen(), store.getUi().settingsSection.section]).toEqual([screen, true, 'advanced']);
    // Without a section they only come up.
    const { seq } = store.getUi().settingsSection;
    await run(() => settings.openSettings());
    expect(store.getUi().settingsSection.seq).toBe(seq);
  });
});

describe('the other ways out', () => {
  it.each([
    ['a page', () => rail.openRailView('usage')], ['the grid', () => files.showTerminalTabs()], ['the limits', async () => (await load('shell/usageActions')).showLimits()],
  ])('%s shows itself', async (_, go) => {
    await open();
    await run(go);
    expect(isOpen()).toBe(false);
  });

  it('keep what was typed for the next time, which the X does not', async () => {
    await open();
    await typeInto($('draft') as HTMLInputElement, 'half');
    await run(() => rail.openRailView('usage'));
    await settle();
    expect([$('settings-screen')!.hidden, $('settings-screen')!.hasAttribute('inert')]).toEqual([true, true]);
    await open();
    expect([$('settings-screen')!.hidden, ($('draft') as HTMLInputElement).value]).toEqual([false, 'half']);
    await run(() => $('settings-close')!.click());
    await settle();
    await open();
    expect(($('draft') as HTMLInputElement).value).toBe('');
  });

  it('are not open to an agent: what it shows waits under Settings', async () => {
    await open();
    await run(() => settings.underSettings(async () => { await Promise.resolve(); rail.openRailView('usage'); }));
    expect([isOpen(), store.getUi().railView]).toEqual([true, 'usage']);
    await run(() => settings.underSettings(async () => { throw new Error('no'); }).catch(() => undefined));
    await run(() => rail.openRailView('skills'));
    expect(isOpen()).toBe(false);
  });
});

it('the keys of a file under Settings wait for it too', async () => {
  const { default: FileEditor, FileEditor: Named } = await load('components/FileEditor');
  files.useFileStore.setState({ activeFileId: 'f', documents: [{ id: 'f', projectId: '', name: 'a.txt', relativePath: 'a.txt', status: 'ready', kind: 'text', text: 'new', savedText: 'old', diskText: 'old' }] });
  const editor = await mount(h(Named ?? FileEditor));
  const save = async () => {
    const e = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true });
    await run(() => document.body.dispatchEvent(e));
    return e.defaultPrevented;
  };
  await open();
  expect(await save()).toBe(false);
  await run(() => settings.closeSettings());
  expect(await save()).toBe(true);
  await editor.unmount();
  files.useFileStore.setState({ activeFileId: null, documents: [] });
});

it('a chat under Settings is not the one the user looks at', async () => {
  store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent' } }));
  agent.useAgentUi.setState({ visibleThreadId: 't' });
  const { loadFeatures } = await load('features');
  vi.stubGlobal('mc', new Proxy((globalThis as any).mc, { get: (t, key) => (key === 'features' ? async () => ({ agentMode: true }) : t[key]) }));
  await run(() => loadFeatures());
  expect(agent.isThreadInFront('t')).toBe(true);
  await open();
  expect(agent.isThreadInFront('t')).toBe(false);
});

// jsdom has no layout, and App.tsx needs the whole app: these read the files.
describe('the window around them', () => {
  const read = (path: string) => readFileSync(`src/renderer/src/${path}`, 'utf8');
  it('App covers the title bar, the body and the status bar', () => {
    const covered = read('App.tsx').split('\n').filter((line) => line.includes('data-under-settings inert={isUnderSettings}'));
    expect(covered.map((line) => /titleBar|app-body|statusBar/.exec(line)?.[0])).toEqual(['titleBar', 'app-body', 'statusBar']);
  });
  it('the X is a full target under the row of the window buttons, and nothing moves with reduced motion', () => {
    const css = read('settings/settingsScreen.css');
    expect(Number(/--settings-close: (\d+)px/.exec(read('theme/tokens.css'))![1])).toBeGreaterThanOrEqual(36);
    expect(css).toMatch(/\.settings-screen \{[^}]*position: fixed; inset: 0;[^}]*grid-template-rows: var\(--titlebar\) minmax\(0, 1fr\)/);
    expect(css.slice(css.indexOf('prefers-reduced-motion'))).toMatch(/\.settings-screen, .*\{ animation: none; \}/);
  });
});
