// @vitest-environment jsdom
// Keys at the start of a cell (1.3.0), with the real terminals: from the moment the cell is asked to start until its process is
// there nobody gets them, so they are neither sent nor counted, and the keyboard is offered only when the program shows.
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

const sent: any[] = [];
const told: unknown[][] = [];
let port: any;
let terminals: any;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  const tell = (what: string) => (...args: unknown[]) => { told.push([what, ...args]); };
  const mc: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, startupMark: () => undefined, loadSnapshot: () => new Promise(() => undefined),
    reportDraft: tell('draft'), reportEntered: tell('entered'), reportInterrupted: tell('interrupted'),
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  const path = '../src/renderer/src/terminals/TerminalManager';
  ({ terminals } = await import(/* @vite-ignore */ path));
  port = { postMessage: (m: unknown) => sent.push(m), start() {}, close() {}, onmessage: null };
  terminals.setPort(port);
});
beforeEach(() => { sent.length = 0; told.length = 0; });

const show = (id: string, agent: boolean) => {
  terminals.ensure(id, { fontSize: 13, agent, codex: false, remote: false, approximate: false, onFontSize: () => undefined });
  terminals.attach(id, document.body.appendChild(document.createElement('div')));
};
const type = (id: string, text: string) => terminals.xterm(id).input(text, true);
const writes = () => sent.filter((m) => m.t === 'write').map((m) => m.data);
const host = (m: object) => terminals.onHostMessage(m);

it('neither sends nor counts what is typed while the process of the cell is only asked for', () => {
  show('a', true);
  terminals.prepareSpawn('a', undefined, { awaitReset: true });
  type('a', 'hi');
  type('a', '\r');
  type('a', '\x03');
  // The prompt queue and the turn of the agent would otherwise go by words that nobody got.
  expect([writes(), told, terminals.typedAt('a')]).toEqual([[], [], -Infinity]);
  host({ t: 'reset', id: 'a' });
  type('a', 'hi');
  expect([writes(), told]).toEqual([['hi'], [['draft', 'a', true]]]);
  expect(terminals.typedAt('a')).toBeGreaterThan(0);
});

it('answers no question of the process that a restart is about to end', () => {
  show('r', true);
  terminals.prepareSpawn('r', undefined, { awaitReset: true });
  host({ t: 'reset', id: 'r' });
  terminals.prepareSpawn('r', undefined, { awaitReset: true });
  type('r', '\r');
  expect(writes()).toEqual([]);
  // The start was refused: the cell is as it was.
  terminals.spawnAnswered('r', false);
  type('r', 'x');
  expect(writes()).toEqual(['x']);
});

it('offers the keyboard of a shell with its process and that of an agent when its start card goes', () => {
  const ready: string[] = [];
  show('s', false);
  terminals.whenTakesKeys('s', () => ready.push('shell'));
  terminals.prepareSpawn('s', undefined, { awaitReset: true });
  terminals.spawnAnswered('s', true);
  expect(ready, 'the answer came before the process').toEqual([]);
  host({ t: 'reset', id: 's' });
  expect(ready).toEqual(['shell']);

  show('c', true);
  terminals.prepareSpawn('c', undefined, { awaitReset: true });
  terminals.whenTakesKeys('c', () => ready.push('agent'));
  host({ t: 'reset', id: 'c' });
  terminals.spawnAnswered('c', true);
  expect(ready, 'the card covers what the CLI asks').toEqual(['shell']);
  terminals.hook('c', 'session');
  expect(ready).toEqual(['shell', 'agent']);
  // Asked for when it is there already, and only once each.
  terminals.whenTakesKeys('c', () => ready.push('again'));
  terminals.showTerminal('c');
  expect(ready).toEqual(['shell', 'agent', 'again']);
});

it('offers no keyboard of a start that failed or ended', () => {
  const ready: string[] = [];
  show('e', false);
  terminals.whenTakesKeys('e', () => ready.push('e'));
  terminals.prepareSpawn('e', undefined, { awaitReset: true });
  terminals.spawnAnswered('e', false);
  terminals.ended('e', 1);
  expect(ready).toEqual([]);
});
