// @vitest-environment jsdom
// The keyboard at the start (1.3.0): the first cell is asked to take it before its terminal exists, gets it with the terminal,
// and who asked hears when typing works. With the real terminals.
import { beforeAll, expect, it, vi } from 'vitest';

const marks: string[] = [];
let terminals: any;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  const mc: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, startupMark: (name: string) => marks.push(name), loadSnapshot: () => new Promise(() => undefined) };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  const path = '../src/renderer/src/terminals/TerminalManager';
  ({ terminals } = await import(/* @vite-ignore */ path));
});

it('goes to the first cell once its terminal is there, and says so to the start only', async () => {
  const show = (id: string) => () => {
    terminals.ensure(id, { fontSize: 13, agent: false, codex: false, remote: false, approximate: false, onFontSize: () => undefined });
    terminals.attach(id, document.body.appendChild(document.createElement('div')));
  };
  terminals.stage('a', show('a'), true);
  terminals.stage('b', show('b'), false);
  terminals.focus('a', () => marks.push('has it'));
  expect(marks).toEqual([]);
  await vi.waitFor(() => expect(terminals.has('b')).toBe(true));
  expect(terminals.isFocused('a')).toBe(true);
  expect(marks).toEqual(['has it']);
  // Any later focus, as after a click on a notification: startup.log hears nothing.
  terminals.focus('b');
  expect(terminals.isFocused('b')).toBe(true);
  terminals.focus('a');
  expect(marks).toEqual(['has it']);
});
