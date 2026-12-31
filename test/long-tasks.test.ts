// @vitest-environment jsdom
// The line of a long frame in crash.log (longTasks.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';

interface LongFrame { startTime: number; duration: number; styleAndLayoutStart: number; scripts: readonly object[] }
const { frameWords, partName, watchLongTasks } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}longTasks`) as {
  frameWords(frame: LongFrame): string; partName(testId: string | undefined): string; watchLongTasks(): void;
};

const script = { duration: 15_600, invoker: 'BUTTON#a.onclick', sourceURL: 'http://tauri.localhost/assets/AgentMain-x1.js?v=1', sourceFunctionName: 'open', sourceCharPosition: 11428, forcedStyleAndLayoutDuration: 15_500 };
const frame = (over: Partial<LongFrame> = {}): LongFrame => ({ startTime: 1000, duration: 15_700, styleAndLayoutStart: 16_600, scripts: [{ ...script, duration: 40 }, script], ...over });

describe('long tasks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names the script that took the longest, its file and its layout', () => {
    expect(frameWords(frame())).toBe('busy for 15.7 s: 15.6 s in open at AgentMain-x1.js:11428 (BUTTON#a.onclick, 15.5 s of it layout); drawing 0.1 s');
    expect(frameWords(frame({ scripts: [{ ...script, sourceFunctionName: '', sourceURL: '', forcedStyleAndLayoutDuration: 0 }], styleAndLayoutStart: 0 }))).toBe('busy for 15.7 s: 15.6 s in a function at unknown:11428 (BUTTON#a.onclick)');
    expect(frameWords(frame({ scripts: [], styleAndLayoutStart: 0 }))).toBe('busy for 15.7 s: no script');
  });

  it('never says what comes after the name of a part', () => {
    expect(['right-tab-git', 'thread-item-0f3a-bc', 'explorer-row-src/a.ts', 'explorer-row-plans', 'palette', undefined].map(partName)).toEqual(['right-tab', 'thread-item', 'explorer-row', 'explorer-row', 'palette', 'something']);
  });

  it('tells the app about the long ones, a few times', () => {
    let tell: (list: { getEntries(): LongFrame[] }) => void = () => undefined;
    class Observer { static supportedEntryTypes = ['long-animation-frame']; constructor(run: typeof tell) { tell = run; } observe(): void { /* told by hand */ } }
    const reportError = vi.fn();
    vi.stubGlobal('PerformanceObserver', Observer);
    vi.stubGlobal('mc', { reportError });
    document.body.innerHTML = '<p data-testid="explorer-row-C:/secret/plan.md"><i></i></p>';
    watchLongTasks();
    document.querySelector('i')!.click();
    tell({ getEntries: () => [frame({ duration: 1900 }), frame({ duration: 3_600_000 })] });
    expect(reportError).not.toHaveBeenCalled();
    tell({ getEntries: () => Array.from({ length: 30 }, () => frame()) });
    expect(reportError).toHaveBeenCalledTimes(10);
    expect(reportError.mock.calls[0].slice(0, 2)).toEqual(['long-task', expect.stringMatching(/AgentMain-x1\.js.*; before it a click on explorer-row, \d+\.\d s before its end$/)]);
  });
});
