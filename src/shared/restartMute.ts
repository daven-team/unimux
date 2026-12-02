// A restart of a running cell (spawnCell) clears its terminal at once, but the Tauri host kills the old process only after its
// startup checks (gates, the folder, CLI detection, the claude version: seconds). Until then the old agent keeps printing
// (spinner, OSC 9, bell) and would draw into the cleared terminal, flip the cell to "working" or raise a false "needs you".
// The host starts the new terminal's output with a reset frame (unimux-pty engine.rs spawn_tapped: after the old one is
// killed, before the new pty starts, in order with the output on the same port), so everything of the id before that frame
// is the old process. RestartMute drops it (the output is still acked: flow control must keep working, or the host pauses).
import type { HostToRenderer } from './ipc';

/** How long a cell waits for its reset frame after the host said it spawns (a safety net: the frame normally comes at once). */
export const RESET_WAIT_MS = 10_000;

/** What the renderer does with a host message of a terminal. `drop`: not shown, no status (data is still acked). */
export type MuteVerdict = 'pass' | 'drop' | 'unmute' | 'unmuteAndPass';

/**
 * The verdict for message `t` of a terminal that is (or is not) waiting for its reset frame. A reset ends one wait; a replay
 * is the host's whole picture of the current terminal (a page attach or a route change), so it ends every wait and is shown.
 */
export function muteVerdict(muted: boolean, t: HostToRenderer['t']): MuteVerdict {
  if (t === 'reset') return muted ? 'unmute' : 'pass';
  if (t === 'replay') return muted ? 'unmuteAndPass' : 'pass';
  if (!muted) return 'pass';
  return t === 'data' || t === 'exit' ? 'drop' : 'pass';
}

/**
 * The spawn answer `cell:spawn` gives (pty_spawn.rs): a new pty (and so a reset frame) follows only an ok answer that says
 * whether it started with a prompt. A plain `{ ok: true }` is a cell that was closed while the CLI was looked up (nothing
 * spawned); a failed answer never spawned either.
 */
export function spawnStartsPty(answer: { ok: boolean; startedWithPrompt?: boolean }): boolean {
  return answer.ok && typeof answer.startedWithPrompt === 'boolean';
}

interface Wait { count: number; timer: ReturnType<typeof setTimeout> | null }

/**
 * The terminals waiting for their reset frame. Each restart adds one wait (two quick restarts expect two resets); a spawn that
 * answers without a new pty takes its wait back, and an ok answer arms RESET_WAIT_MS so a reset that never comes cannot keep
 * the cell muted.
 */
export class RestartMute {
  private waits = new Map<string, Wait>();

  constructor(private readonly waitMs = RESET_WAIT_MS, private readonly timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout }) {}

  muted(id: string): boolean {
    return this.waits.has(id);
  }

  /** A restart cleared the terminal: everything of the id until its reset frame belongs to the old process. */
  begin(id: string): void {
    const w = this.waits.get(id);
    if (w) {
      w.count++;
      this.stopTimer(w);
    } else this.waits.set(id, { count: 1, timer: null });
  }

  /** The spawn answered: without a new pty no reset comes (one wait less); with one, the reset is due shortly. */
  answered(id: string, startsPty: boolean): void {
    const w = this.waits.get(id);
    if (!w) return; // the reset came first (or a replay ended the wait)
    if (!startsPty) return this.release(id, w);
    this.stopTimer(w);
    w.timer = this.timers.set(() => { if (this.waits.get(id) === w) this.end(id); }, this.waitMs);
  }

  /**
   * One host message of a terminal: `pass` goes on to the terminal, `drop` is the old process's (not shown, no status; the
   * caller still acks its data), `done` needs nothing more (a reset).
   */
  route(m: { t: HostToRenderer['t']; id: string }): 'pass' | 'drop' | 'done' {
    const verdict = muteVerdict(this.muted(m.id), m.t);
    if (verdict === 'drop') return 'drop';
    if (verdict === 'unmute') this.reset(m.id);
    else if (verdict === 'unmuteAndPass') this.end(m.id);
    return m.t === 'reset' ? 'done' : 'pass';
  }

  /** A reset frame of the id: the new terminal's output starts here. */
  reset(id: string): void {
    const w = this.waits.get(id);
    if (w) this.release(id, w);
  }

  /** Every wait of the id ends (a replay, the terminal is gone, the safety timeout). */
  end(id: string): void {
    const w = this.waits.get(id);
    if (!w) return;
    this.stopTimer(w);
    this.waits.delete(id);
  }

  private release(id: string, w: Wait): void {
    w.count--;
    if (w.count <= 0) this.end(id);
  }

  private stopTimer(w: Wait): void {
    if (w.timer !== null) this.timers.clear(w.timer);
    w.timer = null;
  }
}
