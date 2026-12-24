// 1.3.0: an agent CLI at its prompt line, read from its screen before the first prompt is typed into it. The Codex screens are
// the ones of its own snapshot tests (openai/codex, codex-rs/tui, rust-v0.174.0).
import { describe, expect, it } from 'vitest';
import { codexShows, promptLine } from '../src/shared/promptLine';

/** `at`: the row of the cursor counted from the first one that begins with `from`; `col`: its column. */
const screen = (text: string, from: string, col = 2) => {
  const rows = text.split('\n');
  const cursorRow = rows.findIndex((row) => row.trimStart().startsWith(from));
  // Codex draws its hint dim.
  return { rows, cursorRow, cursorCol: col, hint: rows[cursorRow].includes('Ask Codex') };
};
const codex = (text: string, from: string, col?: number) => promptLine(true, screen(text, from, col));
const claude = (text: string) => promptLine(false, { rows: text.split('\n'), cursorRow: 0, cursorCol: 0 });

const RESUMED = `
› 1. list the files
  2. count them (esc to cancel)

• There are 12 files.


› Ask Codex to do anything

  GPT-5.6-Sol default · /tmp/project
  ? for shortcuts`;

describe('Codex', () => {
  it('sits at its prompt line, also under a session whose messages look like a dialog', () => {
    expect(codex(RESUMED, '› Ask')).toBe('empty');
    expect(codex(RESUMED.replace('› Ask', '» Ask'), '» Ask')).toBe('empty');
  });
  it('has a draft in it, wherever the cursor stands', () => {
    expect(codex('› fix the te\n\n  ? for shortcuts', '›', 12)).toBe('draft');
    expect(codex('› fix the te\n\n  ? for shortcuts', '›', 2)).toBe('text');
    expect(codex('›\n  a second line\n\n  ? for shortcuts', '›', 2)).toBe('text');
  });
  it('works, with its prompt line and the cursor still there', () => {
    // status_and_composer_fill_height, status_and_queued_messages, renders_truncated and a title of its thoughts.
    const working = [
      '• Working (0s • esc to interr…\n\n\n› Ask Codex to do anything\n\n           100% context left',
      '• Working (0s • esc to interrupt)\n\n• Queued follow-up inputs\n  ↳ Hello, world! 0\n\n› Ask Codex to do anything\n\n  ? for shortcuts',
      '• Working (0s • esc…\n\n› Ask Codex to do anything',
      '  Reading the tests (1h 02m 03s • f12 to interrupt) · 2 agents\n\n› Ask Codex to do anything',
    ];
    for (const text of working) expect([codex(text, '› Ask'), codexShows(screen(text, '› Ask'))]).toEqual([null, 'busy']);
    expect(codex('─ Worked for 12s ─\n\n• Done (3 files)\n\n› Ask Codex to do anything', '› Ask')).toBe('empty');
  });
  it('is only drawing the line while the session is loaded', () => {
    const start = (name: string, note = '') => `\n  >_ OpenAI Codex (v0.174.0)\n     ${name}\n${note}\n\n› Ask Codex to do anything\n\n  ? for shortcuts`;
    expect(codex(start('loading'), '› Ask')).toBeNull();
    expect(codex(start('workspace', '  Resuming session…'), '› Ask')).toBeNull();
    expect(codex(start('workspace'), '› Ask')).toBe('empty');
  });
  it('asks something', () => {
    const trust = '  Folder access\n  C:\\Project\n\n  Trust this folder?\n\n› 1. Trust and continue\n  2. Quit\n\n  enter continue · esc quit';
    const update = '  Update available · 0.0.0 → 9.9.9\n\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n\n  enter continue · esc skip';
    for (const asks of [trust, update]) {
      expect(codex(asks, '›')).toBeNull();
      expect(codex(asks, 'enter', 28)).toBeNull();
      expect(codexShows(screen(asks, 'enter', 28))).toBe('asks');
    }
    const goal = '                Resume paused goal?\n› Ask Codex to  Goal: Keep improving\n\n              › 1. Resume goal\n                2. Leave paused\n\n                enter select · esc back';
    expect(codex(goal, '› Ask')).toBeNull();
    const login = '> Use your own OpenAI API key for usage-based billing\n\n  Paste or type your API key below.\n\n  Press enter to save\n  Press esc to go back';
    expect(codex(login, '>')).toBeNull();
    const elsewhere = '› earlier message\n\n  This conversation is open in another app  r to retry\n   r retry   f fork';
    expect(codex(elsewhere, 'r retry', 0)).toBeNull();
  });
  it('is not the prompt of a shell', () => expect(codex('PS C:\\> codex\n❯ ', '❯')).toBeNull());
});

describe('Claude Code', () => {
  const line = (text: string, below = '  ? for shortcuts') => `❯ 1. an earlier message\n\n● Done.\n\n────────\n❯ ${text}\n────────\n${below}`;
  it('sits at its prompt line', () => {
    expect(claude(line(''))).toBe('empty');
    expect(claude(line('Try "refactor foo.ts"', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'))).toBe('text');
    expect(claude('╭──────╮\n│ >    │\n╰──────╯')).toBe('empty');
    // Its hint after a usage limit is no dialog, a dialog above the hint is one.
    expect(claude(line('continue', '  Press Enter to continue after reset'))).toBe('text');
    expect(claude(line('', '  Enter to confirm · Esc to cancel\n  Press Enter to continue after reset'))).toBeNull();
  });
  it('works', () => {
    expect(claude(line('', '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt'))).toBeNull();
    expect(claude('✻ Pondering… (12s · ↑ 1.2k tokens)\n\n────────\n❯ \n────────\n  ? for shortcuts')).toBeNull();
    expect(claude('✻ Pondered for 12s\n\n────────\n❯ \n────────\n  ? for shortcuts')).toBe('empty');
  });
  it('asks something or shows nothing yet', () => {
    expect(claude('')).toBeNull();
    expect(claude('❯ hello\n\n This session is 3h old\n\n ❯ 1. Resume from summary (recommended)\n   2. Resume full session as-is\n\n Enter to confirm · Esc to cancel')).toBeNull();
    expect(claude('❯ hello\n\n Pick one\n   First\n\n Enter to confirm · Esc to exit')).toBeNull();
  });
});
