import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asksOnScreen } from '../src/shared/promptLine';
import { dialogOnScreen, type LimitStopSignal } from '../src/shared/loginResume';
import { ownerStep, stoppedByOwner } from '../src/shared/sessionOwner';

/** The question of Claude Code 2.1.358 as a cell shows it, with the row `at` highlighted. */
const OPTIONS = ['Exit Claude Code', 'Change login', 'Copy to user-b@example.invalid (Org b) and continue', "Continue, and don't ask again for user-a@example.invalid (Org a) → user-b@example.invalid (Org b)"];
const row = (label: string, on: boolean) => `  ${on ? '❯' : ' '} ${label}`;
const choose = (at: number, options = OPTIONS) => [
  '● Done with the parser', '', '  This session belongs to another account', '',
  '  Started as    user-a@example.invalid (Org a)', '  Logged in as  user-b@example.invalid (Org b)', '',
  ...options.map((label, i) => row(label, i === at)), '', '  enter to confirm · esc to exit', '', '',
];
const confirm = (at: number) => [
  '  Continue this session as user-b@example.invalid (Org b)?', '',
  '  Continuing this conversation in a new account shares its history, including the files that Claude read, with that account. You',
  "  won't be asked again about sessions started as user-a@example.invalid (Org a) while you're logged in as user-b@example.invalid (Org b).", '',
  row('Continue', at === 0), row('Go Back', at === 1), '', '  enter to confirm · esc to cancel', '',
];
const PROMPT = ['● This session belongs to another account, so nothing was sent. Send a message to', '  choose which account to use.', '', '────────', '❯ ', '────────', '  ? for shortcuts'];

describe('the question about the account of a session', () => {
  it('leads to "Continue, and don\'t ask again" and then to "Continue"', () => {
    expect([0, 1, 2, 3].map((at) => ownerStep(choose(at)))).toEqual(['ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter']);
    expect([1, 0].map((at) => ownerStep(confirm(at)))).toEqual(['ArrowUp', 'Enter']);
  });

  it('counts a wrapped option once and takes no Enter before the dialog is drawn to its end', () => {
    const narrow = choose(2).flatMap((line) => (line.length > 60 ? [line.slice(0, 40), `      ${line.slice(40)}`] : [line]));
    expect(ownerStep(narrow)).toBe('ArrowDown');
    expect(ownerStep(choose(3).slice(0, 10))).toBeNull();
    expect(ownerStep(choose(-1))).toBeNull();
  });

  it('leaves the choice to the user when there is no such answer', () => {
    expect(ownerStep(choose(0, OPTIONS.slice(0, 3)))).toBe('leave');
  });

  it('is not seen in what an agent wrote', () => {
    expect(ownerStep(PROMPT)).toBeNull();
    expect(ownerStep(['● The dialog says "This session belongs to another account".', '', '❯ '])).toBeNull();
  });

  it('is a dialog for everything that types into a cell', () => {
    expect([dialogOnScreen(choose(0)), dialogOnScreen(confirm(1))]).toEqual([true, true]);
    expect(asksOnScreen(false, { rows: choose(0), cursorRow: 0, cursorCol: 0 })).toBe(true);
  });

  it('knows the turn it stopped, unless the user goes on there', () => {
    const stopped: LimitStopSignal = { started: true, status: 'waiting', failure: 'invalid_request', typed: false, queued: false, sent: false };
    expect(stoppedByOwner(stopped, PROMPT)).toBe(true);
    expect(stoppedByOwner({ ...stopped, typed: true }, PROMPT)).toBe(false);
    expect(stoppedByOwner({ ...stopped, failure: 'rate_limit' }, PROMPT)).toBe(false);
    expect(stoppedByOwner(stopped, ['● API Error: 400', '❯ '])).toBe(false);
  });
});

// The driver against a terminal that behaves like the dialog: each key moves the highlight or answers.
const fake = vi.hoisted(() => ({ sessions: 'continue' as string | undefined, cli: 'claude', ssh: false, typedAt: 0, keys: [] as string[], screen: [] as string[], press: (_key: string) => {} }));
vi.mock('../src/renderer/src/store', () => ({
  getS: () => ({
    settings: { accountSwitch: { sessions: fake.sessions } }, profiles: [{ id: 'p', cli: fake.cli }],
    projects: [{ id: 'x', tabs: [{ id: 't', cells: [{ id: 'c', profileId: 'p', ...(fake.ssh ? { ssh: { hostId: 'h' } } : {}) }] }] }],
  }),
}));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: {
    has: () => true, typedAt: () => fake.typedAt, screen: () => fake.screen,
    pressKey: (_id: string, key: string) => { fake.keys.push(key); fake.press(key); return true; },
  },
}));

const path = '../src/renderer/src/sessionOwner';
const load = (): Promise<{ answerOwner(cellId: string): Promise<boolean>; isLocalClaude(cellId: string): boolean }> => import(/* @vite-ignore */ path);

describe('answering it for the user', () => {
  let step: 'choose' | 'confirm' | 'gone';
  let at: number;
  const draw = () => { fake.screen = step === 'choose' ? choose(at) : step === 'confirm' ? confirm(at) : ['❯ ']; };
  beforeEach(() => {
    [step, at] = ['choose', 0];
    Object.assign(fake, { sessions: 'continue', cli: 'claude', ssh: false, typedAt: 0, keys: [] });
    fake.press = (key) => {
      if (key === 'ArrowDown') at++;
      else if (key === 'ArrowUp') at--;
      else if (step === 'choose') [step, at] = at === 3 ? ['confirm', 1] : ['gone', 0];
      else step = 'gone';
      draw();
    };
    draw();
  });
  const answer = async () => (await load()).answerOwner('c');

  it('presses the keys of the two steps and stops', async () => {
    expect(await answer()).toBe(true);
    expect(fake.keys).toEqual(['ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowUp', 'Enter']);
  });

  it('presses nothing without the choice of the user', async () => {
    fake.sessions = undefined;
    expect(await answer()).toBe(false);
    fake.sessions = 'ask';
    expect(await answer()).toBe(false);
    expect(fake.keys).toEqual([]);
  });

  it('stops when the user types or a key is not taken', async () => {
    const press = fake.press;
    fake.press = (key) => { press(key); fake.typedAt = 5; };
    expect(await answer()).toBe(false);
    expect(fake.keys).toEqual(['ArrowDown']);
    Object.assign(fake, { keys: [], press: () => {} });
    expect(await answer()).toBe(false);
    expect(fake.keys).toEqual(['ArrowDown']);
  });

  it('leaves the cells of an SSH host and of other programs alone', async () => {
    const { isLocalClaude } = await load();
    expect(isLocalClaude('c')).toBe(true);
    fake.ssh = true;
    expect(isLocalClaude('c')).toBe(false);
    Object.assign(fake, { ssh: false, cli: 'codex' });
    expect(isLocalClaude('c')).toBe(false);
  });
});
