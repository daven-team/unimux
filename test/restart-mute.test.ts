// A restart of a running cell clears its terminal before the host kills the old process (after its startup checks): what
// the old agent still prints until the host's reset frame is dropped, but acked (shared/restartMute.ts).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToRenderer } from '../src/shared/ipc';
import { encodeFrames, FRAME_DATA, FRAME_EXIT, FRAME_REPLAY, FRAME_RESET, PtyFrameDecoder } from '../src/shared/ptyFrames';
import { muteVerdict, RESET_WAIT_MS, RestartMute, spawnStartsPty } from '../src/shared/restartMute';

const enc = new TextEncoder();
const exitPayload = (code: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, code, true); return b; };
const replayPayload = (text: string) => {
  const header = enc.encode(JSON.stringify({ sizes: [] }));
  const data = enc.encode(text);
  const out = new Uint8Array(4 + header.length + data.length);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  out.set(data, 4 + header.length);
  return out;
};

/** TerminalManager.onHostMessage in short: what is shown, and what is acked (data only, shown or dropped). */
function run(mute: RestartMute, messages: HostToRenderer[]): { shown: HostToRenderer[]; acked: number } {
  const shown: HostToRenderer[] = [];
  let acked = 0;
  for (const m of messages) {
    const routed = mute.route(m);
    if (routed === 'drop') { if (m.t === 'data') acked += m.bytes ?? m.data.length; continue; }
    if (routed === 'done') continue;
    shown.push(m);
    if (m.t === 'data') acked += m.bytes ?? m.data.length;
  }
  return { shown, acked };
}

describe('restart mute', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('the verdicts: only data and exit of a muted terminal are dropped; a reset or a replay ends the wait', () => {
    for (const t of ['data', 'exit', 'replay', 'reset', 'sshListResult', 'sshStatsResult'] as const) expect(muteVerdict(false, t)).toBe('pass');
    expect(muteVerdict(true, 'data')).toBe('drop');
    expect(muteVerdict(true, 'exit')).toBe('drop');
    expect(muteVerdict(true, 'reset')).toBe('unmute');
    expect(muteVerdict(true, 'replay')).toBe('unmuteAndPass');
    expect(muteVerdict(true, 'sshListResult')).toBe('pass');
  });

  it('only an ok spawn answer that started a pty brings a reset frame (pty_spawn.rs)', () => {
    expect(spawnStartsPty({ ok: true, startedWithPrompt: false })).toBe(true);
    expect(spawnStartsPty({ ok: true, startedWithPrompt: true })).toBe(true);
    expect(spawnStartsPty({ ok: true })).toBe(false); // closed while the CLI was looked up: nothing spawned
    expect(spawnStartsPty({ ok: false })).toBe(false);
  });

  it('drops (and acks) the old process output and exit until the reset frame, then shows the new terminal', () => {
    const d = new PtyFrameDecoder();
    const mute = new RestartMute();
    mute.begin('c1');
    // The old agent's spinner, OSC 9 and bell, an exit of its own, then the host's reset and the new shell's prompt.
    const messages = d.messages(encodeFrames([
      { kind: FRAME_DATA, id: 'c1', payload: enc.encode('\u280b Working\x1b]9;needs you\x07\x07') },
      { kind: FRAME_DATA, id: 'c2', payload: enc.encode('other') },
      { kind: FRAME_EXIT, id: 'c1', payload: exitPayload(1) },
      { kind: FRAME_RESET, id: 'c1', payload: new Uint8Array() },
      { kind: FRAME_DATA, id: 'c1', payload: enc.encode('PS C:\\>') },
    ]));
    const { shown, acked } = run(mute, messages);
    expect(shown).toEqual([{ t: 'data', id: 'c2', data: 'other', bytes: 5 }, { t: 'data', id: 'c1', data: 'PS C:\\>', bytes: 7 }]);
    // Every byte of output is acked, the dropped ones too: the host's flow control never pauses the cell.
    expect(acked).toBe(enc.encode('\u280b Working\x1b]9;needs you\x07\x07').length + 5 + 7);
    expect(mute.muted('c1')).toBe(false);
  });

  it('arms and clears its timer as a browser wants it: only the window may own the call', () => {
    const native = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    const strict = <A extends unknown[], R>(call: (...args: A) => R) => function (this: unknown, ...args: A): R {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return call(...args);
    };
    vi.stubGlobal('setTimeout', strict(native.set as (...args: unknown[]) => unknown));
    vi.stubGlobal('clearTimeout', strict(native.clear as (...args: unknown[]) => unknown));
    try {
      const mute = new RestartMute();
      mute.begin('c1');
      mute.answered('c1', true);
      expect(mute.muted('c1')).toBe(true);
      mute.reset('c1');
      expect(mute.muted('c1')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the reset may come before or after the spawn answer', () => {
    const mute = new RestartMute();
    mute.begin('c1');
    expect(mute.route({ t: 'reset', id: 'c1' })).toBe('done');
    mute.answered('c1', true);
    expect(mute.muted('c1')).toBe(false);
    expect(mute.route({ t: 'data', id: 'c1' })).toBe('pass');
    vi.advanceTimersByTime(RESET_WAIT_MS * 2);

    mute.begin('c1');
    mute.answered('c1', true);
    expect(mute.route({ t: 'data', id: 'c1' })).toBe('drop');
    expect(mute.route({ t: 'reset', id: 'c1' })).toBe('done');
    expect(mute.route({ t: 'data', id: 'c1' })).toBe('pass');
  });

  it('a spawn that answers without a new pty unmutes at once (failed, refused, or closed meanwhile)', () => {
    const mute = new RestartMute();
    mute.begin('c1');
    mute.answered('c1', spawnStartsPty({ ok: false }));
    expect(mute.muted('c1')).toBe(false);
    mute.begin('c1');
    mute.answered('c1', spawnStartsPty({ ok: true }));
    expect(mute.muted('c1')).toBe(false);
    // A reset that comes anyway changes nothing.
    expect(mute.route({ t: 'reset', id: 'c1' })).toBe('done');
    expect(mute.route({ t: 'data', id: 'c1' })).toBe('pass');
  });

  it('a reset that never comes cannot keep the cell muted: the wait ends RESET_WAIT_MS after the ok answer', () => {
    const mute = new RestartMute();
    mute.begin('c1');
    vi.advanceTimersByTime(RESET_WAIT_MS * 3); // the host's checks may take long: no timeout before the answer
    expect(mute.muted('c1')).toBe(true);
    mute.answered('c1', true);
    vi.advanceTimersByTime(RESET_WAIT_MS - 1);
    expect(mute.muted('c1')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(mute.muted('c1')).toBe(false);
  });

  it('a replay (page attach, route change) is the current terminal: shown, and the wait ends', () => {
    const d = new PtyFrameDecoder();
    const mute = new RestartMute();
    mute.begin('c1');
    const { shown } = run(mute, d.messages(encodeFrames([
      { kind: FRAME_REPLAY, id: 'c1', payload: replayPayload('history') },
      { kind: FRAME_DATA, id: 'c1', payload: enc.encode('live') },
    ])));
    expect(shown.map((m) => m.t)).toEqual(['replay', 'data']);
    expect(mute.muted('c1')).toBe(false);
  });

  it('two quick restarts wait for both resets (the first new pty is killed by the second spawn)', () => {
    const mute = new RestartMute();
    mute.begin('c1');
    mute.begin('c1');
    mute.answered('c1', true);
    expect(mute.route({ t: 'reset', id: 'c1' })).toBe('done');
    expect(mute.route({ t: 'data', id: 'c1' })).toBe('drop'); // the first restart's pty, about to be killed
    mute.answered('c1', true);
    expect(mute.route({ t: 'reset', id: 'c1' })).toBe('done');
    expect(mute.route({ t: 'data', id: 'c1' })).toBe('pass');

    // The second one failed: one reset is enough.
    mute.begin('c1');
    mute.begin('c1');
    mute.answered('c1', true);
    mute.answered('c1', false);
    expect(mute.muted('c1')).toBe(true);
    mute.route({ t: 'reset', id: 'c1' });
    expect(mute.muted('c1')).toBe(false);
  });

  it('a later restart stops the timer of an earlier answer; end() (dispose) forgets the cell', () => {
    const mute = new RestartMute();
    mute.begin('c1');
    mute.answered('c1', true);
    vi.advanceTimersByTime(RESET_WAIT_MS - 10);
    mute.begin('c1');
    vi.advanceTimersByTime(RESET_WAIT_MS);
    expect(mute.muted('c1')).toBe(true); // the second spawn has not answered yet
    mute.end('c1');
    expect(mute.muted('c1')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('TerminalManager acks dropped output, spawnCell mutes and always reports the answer', () => {
    const manager = readFileSync('src/renderer/src/terminals/TerminalManager.ts', 'utf8');
    expect(manager).toMatch(/const routed = this\.restartMute\.route\(m\);\s*if \(routed === 'drop'\) \{ this\.ack\(m\); return; \}/);
    expect(manager).toMatch(/if \(opts\.awaitReset\) this\.restartMute\.begin\(cellId\);/);
    expect(manager).toMatch(/this\.restartMute\.end\(cellId\);/);
    const actions = readFileSync('src/renderer/src/actions.ts', 'utf8');
    const spawn = actions.slice(actions.indexOf('export async function spawnCell'), actions.indexOf('function holdForCli'));
    expect(spawn).toMatch(/prepareSpawn\([^;]*\{ awaitReset: true \}\)/);
    // Reported right after the call (or its failure), before any early return.
    const answered = spawn.indexOf('terminals.spawnAnswered(cellId, spawnStartsPty(r));');
    expect(answered).toBeGreaterThan(spawn.indexOf('} catch (error) {'));
    expect(answered).toBeLessThan(spawn.indexOf('return holdForCli(cellId);', spawn.indexOf('} catch (error) {')));
  });
});
