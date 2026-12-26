// @vitest-environment jsdom
// What a cell tells the island on the desktop, and the answer that comes back (TerminalManager.ts `askOf`, `answerPermission`).
import { beforeAll, describe, expect, it, vi } from 'vitest';

const path = '../src/renderer/src/terminals/TerminalManager';
let terminals: any;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (all: any, key: string) => all[key] ?? (() => new Promise(() => undefined)) }));
  ({ terminals } = await import(/* @vite-ignore */ path));
}, 60_000);

const DIALOG = [' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)'];

/** A cell of Claude Code that asks for a permission, with `screen` in its terminal. */
function cell(screen: string[], tracker: object = {}) {
  const line = (y: number) => ({ translateToString: () => screen[y] ?? '' });
  terminals.entries.set('c', {
    agent: true, codex: false, remote: false, replaying: 0, askEpoch: 4, win32: false,
    term: { rows: screen.length, buffer: { active: { baseY: 0, getLine: line } } },
    tracker: { status: 'waiting', lastReason: 'attention', isHooked: true, detail: { kind: 'permission', tool: 'Bash' }, ...tracker },
  });
  const typed: string[] = [];
  terminals.userInput = () => undefined;
  terminals.post = ({ data }: { data: string }) => typed.push(data);
  return typed;
}

describe('a cell and the island on the desktop', () => {
  it('says what it waits for, with a token only for a permission that may be answered', () => {
    cell([]);
    expect(terminals.askOf('c')).toEqual({ need: 'permission', tool: 'Bash', token: expect.stringMatching(/\.4$/) });
    cell([], { detail: { kind: 'question' } });
    expect(terminals.askOf('c')).toEqual({ need: 'question', tool: undefined });
    cell([], { detail: { kind: 'permission', tool: 'ExitPlanMode' } });
    expect(terminals.askOf('c')).not.toHaveProperty('token');
    cell([], { status: 'working' });
    expect(terminals.askOf('c')).toEqual({});
    expect(terminals.askOf('gone')).toEqual({});
  });

  it('types the answer only into the dialog about the command the island showed', () => {
    const typed = cell(DIALOG);
    const { token } = terminals.askOf('c');
    expect(terminals.answerPermission('c', token, 'allow', 'rm -rf /')).toBe(false);
    expect(terminals.answerPermission('c', token, 'allow', '')).toBe(false);
    expect(terminals.answerPermission('c', token, 'allow', null)).toBe(false);
    expect(terminals.answerPermission('c', 'x.3', 'allow', 'rm -rf build')).toBe(false);
    expect(typed).toEqual([]);
    expect(terminals.answerPermission('c', token, 'allow', 'rm -rf build')).toBe(true);
    // A notification shows no command.
    expect(terminals.answerPermission('c', token, 'deny')).toBe(true);
    expect(typed).toEqual(['\r', '\x1b']);
  });
});
