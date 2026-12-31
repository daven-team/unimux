// @vitest-environment jsdom
// The mouse and the clipboard of a terminal (TerminalManager.ts, shared/terminalClipboard.ts): what is copied, what a program that
// takes the mouse hears, and what a terminal gets back when the start of its output is gone.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIPBOARD_AFTER_USE_MS, clipboardText, startsInAlternateScreen } from '../src/shared/terminalClipboard';
import { PENDING_OUTPUT_CHARS } from '../src/shared/terminalLimits';

const path = '../src/renderer/src/terminals/TerminalManager';
let terminals: any;
const copied: string[] = [];
let scaleChanged = () => {};
const sent: Array<{ t: string; id: string; data?: string; rows?: number }> = [];
const TRACKING = '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h';
const encoded = (text: string) => Buffer.from(text).toString('base64');

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const mc: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, clipboardWrite: (text: string) => copied.push(text), clipboardRead: async () => 'from the clipboard' };
  vi.stubGlobal('mc', new Proxy(mc, { get: (all, key: string) => all[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, addEventListener: (_: string, run: () => void) => { if (query.startsWith('(resolution')) scaleChanged = run; }, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('requestIdleCallback', () => 0);
  ({ terminals } = await import(/* @vite-ignore */ path));
  terminals.port = { postMessage: (m: any) => sent.push(m), onmessage: null, start() {}, close() {} };
}, 60_000);

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));
const open = (id: string) => {
  const e = terminals.ensure(id, { fontSize: 13, agent: true });
  const box = document.createElement('div');
  document.body.append(box);
  terminals.attach(id, box);
  return e;
};
const print = (e: any, data: string) => new Promise<void>((done) => e.term.write(data, done));
const mouse = (target: EventTarget, type: string, button = 0) => target.dispatchEvent(new MouseEvent(type, { button, bubbles: true, cancelable: true }));
const written = () => sent.filter((m) => m.t === 'write').map((m) => m.data);

beforeEach(() => { copied.length = 0; sent.length = 0; terminals.setCopyOnSelect(true); });
afterEach(() => { for (const id of [...terminals.entries.keys()]) terminals.dispose(id); document.body.replaceChildren(); });

describe('a selection in the terminal', () => {
  it('is copied when the button is released, also outside of the terminal', async () => {
    const e = open('a');
    await print(e, 'hello world');
    mouse(e.host, 'mousedown');
    e.term.select(0, 0, 5);
    expect(copied).toEqual([]);
    mouse(document.body, 'mouseup');
    await tick();
    expect(copied).toEqual(['hello']);
  });

  it('is copied only when the mouse made it now, and not with the setting off', async () => {
    const e = open('a');
    await print(e, 'hello world');
    e.term.select(0, 0, 5); // find in the terminal selects like this
    await tick();
    mouse(e.host, 'mousedown');
    mouse(window, 'mouseup');
    await tick();
    expect(copied, 'a click on what was selected before').toEqual([]);
    terminals.setCopyOnSelect(false);
    mouse(e.host, 'mousedown');
    e.term.select(0, 0, 3);
    mouse(window, 'mouseup');
    await tick();
    expect(copied).toEqual([]);
  });
});

describe('the clipboard of a program (OSC 52)', () => {
  it('takes its text after the user did something there', async () => {
    const e = open('a');
    mouse(e.host, 'mousedown');
    await print(e, `\x1b]52;c;${encoded('zażółć\nline 2')}\x07`);
    expect(copied).toEqual(['zażółć\nline 2']);
  });

  it('takes nothing from a program nobody used, from history, and never answers what is on it', async () => {
    const e = open('a');
    await print(e, `\x1b]52;c;${encoded('sneaked in')}\x07`);
    e.usedAt = performance.now() - CLIPBOARD_AFTER_USE_MS - 1;
    await print(e, `\x1b]52;c;${encoded('sneaked in')}\x07`);
    e.usedAt = performance.now();
    e.replaying = 1;
    await print(e, `\x1b]52;c;${encoded('old')}\x07`);
    e.replaying = 0;
    await print(e, '\x1b]52;c;?\x07');
    expect(copied).toEqual([]);
    expect(written()).toEqual([]);
  });

  it('reads only whole payloads', () => {
    expect(clipboardText(`c;${encoded('x')}`)).toBe('x');
    expect(clipboardText(`;${encoded('x')}`)).toBe('x');
    for (const bad of ['c;?', 'c;', 'c', 'c;%%%', `c;${'A'.repeat(5 * 1024 * 1024)}`]) expect(clipboardText(bad), bad.slice(0, 10)).toBeNull();
  });
});

describe('the right button in a program that takes the mouse', () => {
  it('pastes once: the program does not hear of it', async () => {
    const e = open('a');
    await print(e, TRACKING);
    const seen = vi.fn();
    e.term.element.addEventListener('mousedown', seen);
    mouse(e.term.element, 'mousedown', 2);
    expect(seen).not.toHaveBeenCalled();
    mouse(e.term.element, 'contextmenu', 2);
    await tick();
    expect(written()).toEqual(['from the clipboard']);
    mouse(e.term.element, 'mousedown', 0);
    expect(seen, 'the left one is the program\'s').toHaveBeenCalledTimes(1);
  });
});

describe('a terminal whose first output is gone', () => {
  it('knows a history that begins in the alternate screen', () => {
    expect(['\x1b[?1049h\x1b[?1003hx', '\x1b[?47h'].map(startsInAlternateScreen)).toEqual([true, true]);
    expect(['', 'x\x1b[?1049h', '\x1b[?1003h\x1b[?1049h'].map(startsInAlternateScreen)).toEqual([false, false, false]);
  });

  it('lets the program draw all of its screen again after such a history, and leaves the others alone', async () => {
    const e = open('a');
    terminals.onHostMessage({ t: 'replay', id: 'a', data: `\x1b[?1049h${TRACKING}part` });
    await tick(20);
    expect(e.term.modes.mouseTrackingMode).toBe('any');
    await tick(200);
    const rows = e.term.rows;
    expect(sent.filter((m) => m.t === 'resize').map((m) => m.rows)).toEqual([rows - 1, rows]);
    sent.length = 0;
    open('b');
    terminals.onHostMessage({ t: 'replay', id: 'b', data: `prompt> tool\x1b[?1049h${TRACKING}all of it` });
    await tick(200);
    expect(sent.filter((m) => m.t === 'resize')).toEqual([]);
  });

  it('asks for the replay when it could not keep the output before it was opened', async () => {
    const chunk = 'x'.repeat(PENDING_OUTPUT_CHARS / 4);
    terminals.onHostMessage({ t: 'data', id: 'late', data: `\x1b[?1049h${TRACKING}` });
    for (let i = 0; i < 6; i++) terminals.onHostMessage({ t: 'data', id: 'late', data: chunk });
    terminals.onHostMessage({ t: 'data', id: 'short', data: `${TRACKING}all` });
    open('late');
    const short = open('short');
    await tick(20);
    expect(sent.filter((m) => m.t === 'replay')).toEqual([{ t: 'replay', id: 'late' }]);
    expect(short.term.modes.mouseTrackingMode).toBe('any');
  });
});

it('fits the rows again when the scale of the display changes and the box does not', async () => {
  const [shown, parked] = [open('a'), open('b')];
  shown.attachedTo = document.body;
  parked.attachedTo = null;
  const fitted = vi.spyOn(terminals, 'queueFit').mockImplementation(() => {});
  for (let times = 1; times <= 2; times++) { // the watch goes on after the first change
    scaleChanged();
    await tick(5);
    expect(fitted.mock.calls.map(([e]: any) => e.id)).toEqual(Array(times).fill('a'));
  }
  fitted.mockRestore();
  shown.attachedTo = null;
});

describe('a click with a hand that is not still', () => {
  const at = (target: EventTarget, type: string, clientX: number) => target.dispatchEvent(new MouseEvent(type, { button: 0, buttons: 1, clientX, clientY: 10, bubbles: true, cancelable: true }));
  /** xterm measures nothing in jsdom: what it would report for these places. */
  const report = (e: any, data: string) => e.term._core.coreService.triggerDataEvent(data, true);

  it('stays one click where the press was, also over the edge of a cell', async () => {
    const e = open('a');
    await print(e, TRACKING);
    at(e.host, 'mousedown', 100);
    report(e, '\x1b[<0;22;34M');
    at(window, 'mousemove', 102);
    report(e, '\x1b[<32;23;34M');
    at(window, 'mouseup', 102);
    report(e, '\x1b[<0;23;34m');
    expect(written()).toEqual(['\x1b[<0;22;34M', '\x1b[<0;22;34m']);
    await tick();
    report(e, '\x1b[<35;23;34M');
    expect(written().pop(), 'a move after it').toBe('\x1b[<35;23;34M');
  });

  it('is a drag from five pixels on, with every report as it is', async () => {
    const e = open('a');
    await print(e, TRACKING);
    at(e.host, 'mousedown', 100);
    report(e, '\x1b[<4;22;34M');
    at(window, 'mousemove', 105);
    report(e, '\x1b[<36;23;34M');
    at(window, 'mousemove', 100);
    report(e, '\x1b[<36;22;34M');
    at(window, 'mouseup', 100);
    report(e, '\x1b[<4;22;34m');
    expect(written()).toEqual(['\x1b[<4;22;34M', '\x1b[<36;23;34M', '\x1b[<36;22;34M', '\x1b[<4;22;34m']);
  });
});
