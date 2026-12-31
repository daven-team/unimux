import { describe, expect, it } from 'vitest';
import { titleBusy, tuiActivity } from '../src/shared/tuiStatus';
import { StatusTracker } from '../src/shared/status';

describe('provider TUI heuristics', () => {
  it('ignores pure redraws and counts text and spinners as work', () => {
    expect(tuiActivity('\x1b[?25l\x1b[12;1H\x1b[?25h', true)).toBe('noise');
    expect(tuiActivity('\x1b[2;1H│      │', true)).toBe('noise');
    expect(tuiActivity('\x1b[2;1H⠋ Thinking', true)).toBe('work');
    expect(tuiActivity('Reading src/app.ts', false)).toBe('work');
  });
  it('ends a string without an end at the next sequence, however many there are', () => {
    expect(tuiActivity('\x1b]0;a title\x07\x1bP1$r0m\x1b\\\x1b]8;;http://x\x1b\\', false)).toBe('noise');
    expect(tuiActivity('\x1b]0;cut\x1b[2K\x1bPcut\x1b[2K', false)).toBe('noise');
    for (const open of ['\x1b]0;a', '\x1bPa']) {
      const start = performance.now();
      tuiActivity(open.repeat(30_000), false);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });
  it('reads busy titles', () => {
    expect(titleBusy('⠙ gemini')).toBe(true);
    expect(titleBusy('Qwen - working')).toBe(true);
    expect(titleBusy('opencode - ready')).toBe(false);
    expect(titleBusy('my project')).toBeNull();
  });
  it('uses the provider idle time', () => {
    const t = new StatusTracker();
    t.setAgent(true);
    t.setQuietMs(4000);
    t.input(0, true);
    t.output(500); // past the keystroke echo window (ECHO_MS), so it counts as the turn's output
    expect(t.tick(500 + 3000)).toBe('working');
    expect(t.tick(500 + 4500)).not.toBe('working');
  });
});
