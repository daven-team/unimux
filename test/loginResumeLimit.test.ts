import { describe, expect, it } from 'vitest';
import {
  dialogOnScreen, limitMenuOnScreen, limitResumeVerdict, liveLoginKey, promptDoubled, type LimitStopSignal,
} from '../src/shared/loginResume';
import type { ProviderUsage } from '../src/shared/usage';

const NOW = 1_800_000_000_000;
const inAnHour = NOW / 1000 + 3600;

const card = (patch: Partial<ProviderUsage> = {}): ProviderUsage => ({
  accountId: 'claude:main', provider: 'claude', status: 'ok', active: true, source: 'live', fetchedAt: NOW, email: 'a@x.io',
  windows: [{ id: '5h', usedPercent: 20, resetsAt: inAnHour }, { id: '7d', usedPercent: 40, resetsAt: inAnHour + 86400 }],
  ...patch,
});

/** Claude Code 2.1.337's usage-limit menu as a cell shows it (the limit line above, empty rows below). */
const MENU = [
  '● Working on the parser',
  '  ⎿  You\'ve hit your session limit · resets 3pm (Europe/Warsaw)',
  '',
  '╭──────────────────────────────────────────────────────────────╮',
  '│ What do you want to do?                                      │',
  '│                                                              │',
  '│ ❯ 1. Stop and wait for limit to reset                        │',
  '│   2. Wait here, then continue automatically at 3pm           │',
  '│   3. Upgrade your plan                                       │',
  '╰──────────────────────────────────────────────────────────────╯',
  '   Enter to confirm · Esc to cancel',
  '', '', '',
];
const PROMPT = [
  '● Working on the parser',
  '  ⎿  You\'ve hit your session limit · resets 3pm (Europe/Warsaw)',
  '',
  '──────────────────────────────────────────────────────────────',
  '❯ ',
  '──────────────────────────────────────────────────────────────',
  '  ? for shortcuts',
  '', '',
];
const PERMISSION = [
  '╭──────────────────────────────────────────────────────────────╮',
  '│ Bash command                                                 │',
  '│   npm test                                                   │',
  '│ Do you want to proceed?                                      │',
  '│ ❯ 1. Yes                                                     │',
  '│   2. No, and tell Claude what to do differently (esc)        │',
  '╰──────────────────────────────────────────────────────────────╯',
];

const stopped: LimitStopSignal = { started: true, status: 'waiting', failure: 'rate_limit', typed: false, queued: false, sent: false };
const verdict = (patch: Partial<LimitStopSignal> = {}, screen: readonly string[] = PROMPT, providers: ProviderUsage[] = [card()], enabled = true) =>
  limitResumeVerdict({ enabled, signal: { ...stopped, ...patch }, screen, providers, nowMs: NOW });

describe('limit menu on screen', () => {
  it('knows Claude Code\'s usage-limit menu by its title and its wait choices', () => {
    expect(limitMenuOnScreen(MENU)).toBe(true);
    expect(dialogOnScreen(MENU)).toBe(true);
    // Usage-based billing: "Stop" alone, with the armed wait's "Don't continue automatically".
    expect(limitMenuOnScreen(['What do you want to do?', '❯ 1. Stop', '  2. Don’t continue automatically'])).toBe(true);
    // A narrow cell cuts the labels.
    expect(limitMenuOnScreen(['What do you want to do?', '❯ 1. Stop and wait for limit…', '  2. Wait here, then continue…'])).toBe(true);
  });

  it('is not some other dialog, a prompt or text higher up', () => {
    expect(limitMenuOnScreen(PROMPT)).toBe(false);
    expect(limitMenuOnScreen(PERMISSION)).toBe(false);
    expect(limitMenuOnScreen(['What do you want to do?', '❯ 1. Yes', '  2. No'])).toBe(false);
    // The menu far up the screen (more than the dialog rows above the bottom) is no menu now.
    expect(limitMenuOnScreen([...MENU, ...Array.from({ length: 30 }, (_, i) => `output line ${i}`)])).toBe(false);
  });

  it('sees other dialogs, not the idle prompt', () => {
    expect(dialogOnScreen(PERMISSION)).toBe(true);
    expect(dialogOnScreen(['Select model', '  Sonnet', '  Opus', 'Esc to cancel'])).toBe(true);
    expect(dialogOnScreen(PROMPT)).toBe(false);
    expect(dialogOnScreen(['❯ continue', '  esc to interrupt'])).toBe(false);
  });

  it('takes no prompt that begins with a number for an option', () => {
    const sent = ['❯ 1. Fix the tests', '  2. Then the docs', ...PROMPT];
    expect(dialogOnScreen(sent)).toBe(false);
    expect(verdict({}, sent)).toBe('send');
    // A real option below it still counts, also in a narrow cell.
    expect(dialogOnScreen(['❯ 1. Fix the tests', ...PERMISSION])).toBe(true);
    expect(dialogOnScreen(['❯ fix the tests', '❯1. Yes', ' 2. No'])).toBe(true);
    expect(verdict({}, ['❯ 1. Fix the tests', ...MENU])).toBe('menu');
  });

  it('sees a paste joined with Claude Code\'s own continue prefill', () => {
    expect(promptDoubled(['──────', '❯ continuecontinue', '──────'])).toBe(true);
    expect(promptDoubled(['│ > continuecontinue │'])).toBe(true);
    expect(promptDoubled(['❯ continue'])).toBe(false);
    expect(promptDoubled(['❯ please continuecontinue'])).toBe(false);
  });
});

describe('the live login', () => {
  it('is the email of the main card, unknown without one', () => {
    expect(liveLoginKey([card({ email: 'A@X.io ' })])).toBe('a@x.io');
    expect(liveLoginKey([card({ active: false, accountId: 'claude:saved', email: 'b@x.io' }), card({ accountId: 'claude:other', email: 'c@x.io' })])).toBe('c@x.io');
    expect(liveLoginKey([card({ email: undefined })])).toBeNull();
    expect(liveLoginKey([])).toBeNull();
  });
});

describe('a cell stopped at the limit after a switch', () => {
  it('gets continue at an empty prompt, or Esc first at the limit menu', () => {
    expect(verdict()).toBe('send');
    expect(verdict({}, MENU)).toBe('menu');
    expect(verdict({ failure: 'usage-limit' })).toBe('send');
  });

  it('is only a cell whose last turn stopped at a limit', () => {
    expect(verdict({ failure: undefined })).toBe('none');
    expect(verdict({ failure: 'server_error' })).toBe('none');
    expect(verdict({ status: 'working' })).toBe('none');
    expect(verdict({ status: 'idle' })).toBe('none');
    expect(verdict({ started: false })).toBe('none');
  });

  it('follows the setting', () => {
    expect(verdict({}, PROMPT, [card()], false)).toBe('off');
    expect(verdict({}, MENU, [card()], false)).toBe('off');
  });

  it('leaves the cell to the user when they typed, a prompt is queued or sent, or another dialog is open', () => {
    expect(verdict({ typed: true }, MENU)).toBe('busy');
    expect(verdict({ queued: true })).toBe('busy');
    expect(verdict({ sent: true })).toBe('busy');
    expect(verdict({}, PERMISSION)).toBe('busy');
  });

  it('waits for room on the live login', () => {
    expect(verdict({}, MENU, [card({ windows: [{ id: '5h', usedPercent: 100, resetsAt: inAnHour }] })])).toBe('limit');
    expect(verdict({}, PROMPT, [card({ status: 'signedOut', windows: [] })])).toBe('signedOut');
    expect(verdict({}, PROMPT, [])).toBe('send');
  });
});
