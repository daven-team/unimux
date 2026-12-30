// @vitest-environment jsdom
// What code paints is painted again when the theme changes under it: the caption buttons, the marks of the find in a terminal and
// CodeMirror's own colours.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sshThemeById } from '../src/shared/sshThemes';
import { themeColors } from '../src/renderer/src/theme/themeColors';
import { mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let CaptionButtons: any; let find: any; let terminals: any; let editors: Record<string, any>;
let isLight = false;
const listeners = new Set<() => void>();
const fills: string[] = [];

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', windowsBuild: 26100, on: () => () => undefined, windowControls: { isMaximized: async () => false, setCaptionArea: () => undefined } } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('__MC_TAURI__', {});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query.includes('light') && isLight; },
    addEventListener: (_: string, l: () => void) => { if (query.includes('scheme')) listeners.add(l); },
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    addListener() {}, removeListener() {},
  }));
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  h = (await import('react')).createElement;
  ({ CaptionButtons } = await load('components/CaptionButtons'));
  find = await load('terminals/terminalFind');
  ({ terminals } = await load('terminals/TerminalManager'));
  const { CodeEditor } = await load('components/CodeEditor');
  const { SqlEditor } = await load('components/db/SqlEditor');
  const TextCodeEditor = (await load('components/TextCodeEditor')).default;
  const onChange = vi.fn();
  editors = {
    file: h(CodeEditor, { id: 'f', path: 'a.ts', text: 'x', wrap: false, onChange }),
    query: h(SqlEditor, { text: 'select 1', label: 'SQL 1', onChange }),
    note: h(TextCodeEditor, { value: 'x', language: 'text', ariaLabel: 'Note', onChange }),
    onChange,
  };
}, 120_000);

let mounted: Mounted | null = null;
beforeEach(() => { isLight = false; fills.length = 0; });
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.restoreAllMocks(); });
const turn = (light: boolean) => act(async () => { isLight = light; for (const l of [...listeners]) l(); });

it('paints the caption buttons in the theme on the screen, with the pointer nowhere near', async () => {
  const context = new Proxy({} as Record<string, unknown>, { get: (all, key: string) => (key === 'fillRect' ? () => fills.push(String(all.fillStyle)) : all[key] ?? (() => undefined)) });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  mounted = await mount(h(CaptionButtons));
  const { dark, light } = { dark: themeColors('dark').caption, light: themeColors('light').caption };
  expect(new Set(fills)).toEqual(new Set([dark.symbol]));
  fills.length = 0;
  await turn(true);
  expect(new Set(fills)).toEqual(new Set([light.symbol]));
});

describe('the find in a terminal', () => {
  const marks = async (theme?: string) => {
    const { term } = terminals.ensure('c', { fontSize: 13, agent: false });
    terminals.setTheme('c', theme && sshThemeById(theme));
    await new Promise<void>((done) => term.write('one two one', done));
    const painted: any[] = [];
    vi.spyOn(term, 'getSelection').mockReturnValue('one');
    vi.spyOn(term, 'registerDecoration').mockImplementation((options: any) => { painted.push([options.backgroundColor, options.foregroundColor]); return { dispose() {} } as never; });
    find.openTerminalFind('c');
    mounted = await mount(h(find.TerminalFind, { cellId: 'c' }));
    return painted;
  };
  afterEach(() => terminals.dispose('c'));
  const looks = (theme: 'light' | 'dark') => { const { match, current, currentText } = themeColors(theme).find; return [[match, undefined], [current, currentText]]; };

  it('marks in the colours of the theme, and again after a change', async () => {
    const painted = await marks();
    expect(painted).toEqual(looks('dark'));
    painted.length = 0;
    await turn(true);
    expect(painted).toEqual(looks('light'));
  });

  it('leaves the view where the user scrolled to when only the theme changes', async () => {
    await marks();
    const { term } = terminals.ensure('c', { fontSize: 13, agent: false });
    await act(async () => { await new Promise<void>((done) => term.write('\r\n'.repeat(100), done)); });
    const scroll = vi.spyOn(term, 'scrollToLine');
    // The search has two matches: a step goes to the other one and scrolls to it.
    await act(async () => { document.querySelector<HTMLElement>('.terminal-find input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(scroll).toHaveBeenCalledTimes(1);
    term.scrollToBottom();
    scroll.mockClear();
    await turn(true);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('marks by the ground of the terminal where it has a theme of its own', async () => {
    isLight = true;
    expect(await marks('unimux-fjord')).toEqual(looks('dark'));
  });
});

describe('an editor', () => {
  it('lays selected code on the token of a selection, without the fill of the current line under it', async () => {
    mounted = await mount(editors.query);
    const { EditorView } = await import('@codemirror/view');
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
    const rules = [...document.querySelectorAll('style')].flatMap((style) => (style.textContent ?? '').split('\n')).filter((rule) => rule.includes('.cm-selectionBackground') && rule.includes('var('));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) expect(rule).toContain('{background-color: var(--accent-soft);}');
    const selecting = () => view.dom.classList.contains('cm-selecting');
    expect(selecting()).toBe(false);
    await act(async () => view.dispatch({ selection: { anchor: 0, head: 6 } }));
    expect(selecting()).toBe(true);
    await act(async () => view.dispatch({ selection: { anchor: 2 } }));
    expect(selecting()).toBe(false);
  });

  it.each(['file', 'query', 'note'])('tells CodeMirror which theme it is, and changes no text (%s)', async (kind) => {
    mounted = await mount(editors[kind]);
    const { EditorView } = await import('@codemirror/view');
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
    const isDark = () => view.state.facet(EditorView.darkTheme);
    expect(isDark()).toBe(true);
    await turn(true);
    expect(isDark()).toBe(false);
    await turn(false);
    expect(isDark()).toBe(true);
    expect(editors.onChange).not.toHaveBeenCalled();
    // One that is gone hears of nothing more.
    const told = vi.spyOn(view, 'dispatch');
    await turn(true);
    expect(told).toHaveBeenCalledTimes(1);
    await mounted.unmount();
    mounted = null;
    await turn(false);
    expect(told).toHaveBeenCalledTimes(1);
  });
});
