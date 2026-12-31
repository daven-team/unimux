// What kept the page from answering, for crash.log, once it is over: the heartbeat of the app (lifecycle/mod.rs) only knows that
// it was silent. One script that ran, or the layout it asked for, stands in the line with its file, so a freeze has a name.
import { reportError } from './errorReport';

/** Shorter ones are for the measuring scripts. */
const REPORT_MS = 2000;
/** A computer that slept in the middle of a frame. */
const SLEPT_MS = 10 * 60_000;
/** A page that is slow all the time says it a few times. */
const MOST = 10;

interface Script { duration: number; invoker: string; sourceURL: string; sourceFunctionName: string; sourceCharPosition: number; forcedStyleAndLayoutDuration: number }
export interface LongFrame { startTime: number; duration: number; styleAndLayoutStart: number; scripts: readonly Script[] }

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const file = (url: string): string => url.split(/[?#]/, 1)[0].split('/').pop() || 'unknown';

/** `busy for 15.7 s: 15.6 s in load at AgentMain-x.js:11428 (BUTTON.onclick, 15.5 s of it layout); drawing 0.1 s` */
export function frameWords({ startTime, duration, styleAndLayoutStart, scripts }: LongFrame): string {
  const longest = scripts.reduce<Script | null>((most, script) => (most && most.duration >= script.duration ? most : script), null);
  const parts = [];
  if (longest) {
    const layout = longest.forcedStyleAndLayoutDuration >= 100 ? `, ${seconds(longest.forcedStyleAndLayoutDuration)} of it layout` : '';
    parts.push(`${seconds(longest.duration)} in ${longest.sourceFunctionName || 'a function'} at ${file(longest.sourceURL)}:${longest.sourceCharPosition} (${longest.invoker}${layout})`);
  }
  if (styleAndLayoutStart > 0) parts.push(`drawing ${seconds(startTime + duration - styleAndLayoutStart)}`);
  return `busy for ${seconds(duration)}: ${parts.join('; ') || 'no script'}`;
}

/** What was pressed last, and when: React hears every press at the root, so the script alone does not say which button it was. */
let press: { on: string; at: number } | null = null;
/** The kind of the part: two words, because an id or the name of a file may come after them. */
export const partName = (testId: string | undefined): string => /^[a-z]+(?:-[a-z]+)?(?=-|$)/.exec(testId ?? '')?.[0] ?? 'something';
function notePress(e: Event): void {
  const part = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-testid]') : null;
  press = { on: `${e.type === 'keydown' ? 'a key in' : 'a click on'} ${partName(part?.dataset.testid)}`, at: performance.now() };
}
const pressWords = (end: number): string => (press ? `; before it ${press.on}, ${seconds(Math.max(0, end - press.at))} before its end` : '');

/** Once, when the page starts. */
export function watchLongTasks(): void {
  const type = 'long-animation-frame';
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes(type)) return;
  for (const kind of ['click', 'keydown'] as const) window.addEventListener(kind, notePress, { capture: true, passive: true });
  let left = MOST;
  new PerformanceObserver((list) => {
    for (const frame of list.getEntries() as unknown as LongFrame[]) {
      if (frame.duration < REPORT_MS || frame.duration > SLEPT_MS || left <= 0) continue;
      left--;
      reportError('long-task', frameWords(frame) + pressWords(frame.startTime + frame.duration));
    }
  }).observe({ type });
}
