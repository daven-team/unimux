// @vitest-environment jsdom
// The app's terminals follow the theme (terminals/terminalLook.ts, TerminalManager.ts): their colours, what they answer a program
// that asks for them, and the word to a program that wants to know when they change.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sshThemeById } from '../src/shared/sshThemes';
import { groundOf, terminalLook } from '../src/renderer/src/terminals/terminalLook';
// @ts-expect-error plain JS script without types
import { contrastRatio } from '../scripts/tokens-lib.mjs';

const path = '../src/renderer/src/terminals/TerminalManager';
let terminals: any;
let isLight = false;
let idle: Array<() => void> = [];
const listeners = new Set<() => void>();
const written: Array<{ id: string; data: string; reply?: boolean }> = [];

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (all: any, key: string) => all[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query.includes('light') && isLight; },
    addEventListener: (_: string, l: () => void) => { if (query.includes('scheme')) listeners.add(l); },
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    addListener() {}, removeListener() {},
  }));
  vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run));
  ({ terminals } = await import(/* @vite-ignore */ path));
  terminals.post = (m: any) => { if (m.t === 'write') written.push(m); };
}, 60_000);

const boxes: HTMLElement[] = [];
const open = (id: string, isShown = true) => {
  const e = terminals.ensure(id, { fontSize: 13, agent: true });
  if (isShown) { const box = document.createElement('div'); document.body.append(box); boxes.push(box); terminals.attach(id, box); }
  return e;
};
const turn = (light: boolean) => { isLight = light; for (const l of [...listeners]) l(); };
const print = (id: string, data: string) => new Promise<void>((done) => terminals.entries.get(id).term.write(data, done));
const said = () => written.splice(0).map((m) => (expect(m.reply).toBe(true), m.data));
const background = (id: string) => terminals.entries.get(id).term.options.theme.background;

beforeEach(() => { isLight = false; idle = []; written.length = 0; });
afterEach(() => { for (const id of [...terminals.entries.keys()]) terminals.dispose(id); for (const box of boxes.splice(0)) box.remove(); });

describe('the look of the terminals of the app', () => {
  it('lies on the ground of a cell, and in light keeps text of any colour readable', () => {
    const [dark, light] = [terminalLook('dark'), terminalLook('light')];
    expect([dark.colors.background, dark.contrast]).toEqual(['#121212', 1]);
    expect([light.colors.background, light.contrast]).toEqual(['#ffffff', 4.5]);
    expect(dark.colors).toMatchObject({ red: '#c50f1f', brightBlue: '#3b78ff' });
    expect(light.colors).toMatchObject({ red: '#c8293d', brightBlue: '#2f6fd6' });
    for (const { colors } of [dark, light]) {
      expect(contrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.brightBlack, colors.background)).toBeGreaterThanOrEqual(3);
    }
    for (const ink of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'brightBlack'] as const) expect(contrastRatio(light.colors[ink], '#ffffff'), ink).toBeGreaterThanOrEqual(4.5);
  });

  it('tells a light ground from a dark one', () => {
    expect(['#ffffff', '#fafaf7', '#121212', '#272935', undefined].map(groundOf)).toEqual(['light', 'light', 'dark', 'dark', 'dark']);
  });
});

describe('a change of the theme', () => {
  it('starts a terminal in the theme on the screen', () => {
    isLight = true;
    const { term } = open('new');
    expect([term.options.theme.background, term.options.minimumContrastRatio]).toEqual(['#ffffff', 4.5]);
  });

  it('repaints the shown terminals at once, those of a dialog too, and the parked ones one by one in idle time', () => {
    open('shown'); open('auth:l'); open('parked-1', false); open('parked-2', false);
    turn(true);
    expect(['shown', 'auth:l', 'parked-1', 'parked-2'].map(background)).toEqual(['#ffffff', '#ffffff', '#121212', '#121212']);
    const next = () => { const run = idle.splice(0); expect(run.length).toBeGreaterThan(0); for (const r of run) r(); };
    idle = idle.slice(-1);
    next();
    expect([background('parked-1'), background('parked-2')]).toEqual(['#ffffff', '#121212']);
    idle = idle.slice(-1);
    next();
    expect(background('parked-2')).toBe('#ffffff');
  });

  it('never shows a parked terminal in the old colours', () => {
    open('late', false);
    turn(true);
    open('late');
    expect(background('late')).toBe('#ffffff');
  });

  it('leaves an SSH terminal its own theme', () => {
    open('ssh');
    terminals.setTheme('ssh', sshThemeById('unimux-fjord'));
    turn(true);
    expect([background('ssh'), terminals.ground('ssh')]).toEqual(['#2b303b', 'dark']);
    terminals.setTheme('ssh', undefined);
    expect([background('ssh'), terminals.ground('ssh')]).toEqual(['#ffffff', 'light']);
  });
});

describe('a program that asks for the colours', () => {
  it('hears those on the screen', async () => {
    open('c');
    await print('c', '\x1b]11;?\x1b\\\x1b[?996n');
    expect(said()).toEqual(['\x1b]11;rgb:1212/1212/1212\x1b\\', '\x1b[?997;1n']);
    turn(true);
    await print('c', '\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b[?996n');
    expect(said()).toEqual(['\x1b]10;rgb:1a1a/1a1a/1a1a\x1b\\', '\x1b]11;rgb:ffff/ffff/ffff\x1b\\', '\x1b[?997;2n']);
  });

  it('is told of a change only while it wants to know', async () => {
    open('c'); open('quiet');
    await print('c', '\x1b[?2031h');
    turn(true);
    expect(written.map((m) => m.id)).toEqual(['c']);
    expect(said()).toEqual(['\x1b[?997;2n']);
    await print('c', '\x1b[?2031l');
    turn(false);
    expect(said()).toEqual([]);
  });

  it('hears nothing where the ground stayed as it was', async () => {
    open('ssh');
    terminals.setTheme('ssh', sshThemeById('unimux-fjord'));
    await print('ssh', '\x1b[?2031h');
    turn(true);
    expect(said()).toEqual([]);
  });

  it('is not followed by a report into the prompt of its shell', async () => {
    open('c');
    for (const end of ['\x1b]133;D;1\x07', '']) {
      await print('c', `\x1b[?2031h${end}`);
      if (!end) terminals.ended('c', 1);
      turn(!isLight);
      expect(said()).toEqual([]);
    }
  });

  it('gets no answer to a question of the history, and keeps the wish in it', async () => {
    const e = open('c');
    terminals.writeReplay(e, '\x1b[?996n\x1b[?2031h', undefined);
    await vi.waitFor(() => expect(e.replaying).toBe(0));
    expect(said()).toEqual(['\x1b[?997;1n']);
    turn(true);
    expect(said()).toEqual(['\x1b[?997;2n']);
  });

  it('hears once, after the history, of a change that came during it or before this page had the terminal', async () => {
    const e = open('c');
    const history = '\x1b[?2031h' + 'line\r\n'.repeat(50);
    terminals.writeReplay(e, history, undefined);
    terminals.writeReplay(e, history, undefined);
    turn(true);
    expect(said()).toEqual([]);
    await vi.waitFor(() => expect(e.replaying).toBe(0));
    expect(said()).toEqual(['\x1b[?997;2n']);
    terminals.writeReplay(e, '\x1b[?2031l', undefined);
    await vi.waitFor(() => expect(e.replaying).toBe(0));
    expect(said()).toEqual([]);
  });

  it('is forgotten when the terminal is reset, by a program or for a new SSH session', async () => {
    open('c');
    for (const reset of [() => print('c', '\x1bc'), () => terminals.prepareReconnect('c')]) {
      await print('c', '\x1b[?2031h');
      await reset();
      turn(!isLight);
      expect(said()).toEqual([]);
    }
  });
});
