import { describe, expect, it } from 'vitest';
import { parseShellMark } from '../src/shared/shellIntegration';
import { cellDetail, cellMark, cellSays, hasCellWord } from '../src/shared/statusDetail';
import { SHELL_NOTICE_MS, StatusTracker } from '../src/shared/status';
import type { WaitMark } from '../src/shared/waiting';

describe('shell prompt marks', () => {
  it('parses A, B, C and D with or without an exit code; ignores other marks', () => {
    expect(parseShellMark('A')).toEqual({ kind: 'A' });
    expect(parseShellMark('B')).toEqual({ kind: 'B' });
    expect(parseShellMark('C')).toEqual({ kind: 'C' });
    expect(parseShellMark('D')).toEqual({ kind: 'D' });
    expect(parseShellMark('D;0')).toEqual({ kind: 'D', code: 0 });
    expect(parseShellMark('D;130')).toEqual({ kind: 'D', code: 130 });
    expect(parseShellMark('D;1;aid=7')).toEqual({ kind: 'D', code: 1 });
    expect(parseShellMark('D;x')).toEqual({ kind: 'D' });
    expect(parseShellMark('E;ls -la')).toBeNull();
    expect(parseShellMark('P;Cwd=/tmp')).toBeNull();
    expect(parseShellMark('')).toBeNull();
  });
});

describe('how long a command of a shell ran', () => {
  const run = (ms: number, code = 0, interrupted = false) => {
    const tracker = new StatusTracker();
    tracker.setAgent(false);
    tracker.shellMark('A', 0);
    tracker.shellMark('C', 1000);
    expect(tracker.commandTook).toBeUndefined();
    if (interrupted) tracker.interrupt(1000 + ms - 100);
    tracker.shellMark('D', 1000 + ms, code);
    tracker.shellMark('A', 1000 + ms);
    return tracker;
  };

  it('is known from its start and its end, not after Ctrl+C and not while the next one runs', () => {
    const tracker = run(SHELL_NOTICE_MS, 1);
    expect([tracker.commandTook, tracker.status, tracker.detail]).toEqual([SHELL_NOTICE_MS, 'waiting', { kind: 'exit-code', code: 1 }]);
    tracker.shellMark('C', 60_000);
    expect(tracker.commandTook).toBeUndefined();
    expect(run(SHELL_NOTICE_MS, 130, true).commandTook).toBeUndefined();
  });
});

describe('what a cell says', () => {
  const NEW: WaitMark = { kind: 'done', since: 1 };
  const said = (...args: Parameters<typeof cellSays>) => {
    const says = cellSays(...args);
    return [cellMark(says), hasCellWord(says) ? says.state : null];
  };

  it('has one mark and at most one word for every state', () => {
    expect(said('idle')).toEqual([null, null]);
    // Work shows its time, not a word.
    expect(said('working', { detail: { kind: 'tool', tool: 'Edit' } })).toEqual(['working', null]);
    expect(said('waiting', { detail: { kind: 'question' } })).toEqual(['ask', 'question']);
    expect(said('waiting', { detail: { kind: 'elicitation' } })).toEqual(['ask', 'question']);
    expect(cellSays('waiting', { detail: { kind: 'permission', tool: 'Bash' } })).toMatchObject({ state: 'permission', tool: 'Bash' });
    expect(said('waiting', { failure: 'server_error', mark: { kind: 'error', since: 1 } })).toEqual(['error', 'failed']);
    expect(said('waiting', { failure: 'usage-limit' })).toEqual(['limit', 'limit']);
  });

  it('says nothing of a finished turn that was read, nor of one the user stopped', () => {
    expect(said('waiting', { mark: NEW })).toEqual(['done', 'done']);
    expect(said('waiting', { mark: { ...NEW, seenAt: 2 } })).toEqual([null, null]);
    expect(said('waiting'), 'before its mark is here').toEqual([null, null]);
    for (const seenAt of [undefined, 2]) expect(said('waiting', { detail: { kind: 'interrupted' }, mark: { kind: 'interrupted', since: 1, seenAt } })).toEqual([null, null]);
  });

  it('marks a failed command with a cross, and only that at the prompt or once it was read', () => {
    const detail = { kind: 'exit-code', code: 3 } as const;
    const mark: WaitMark = { kind: 'failed', code: 3, since: 1 };
    expect(said('waiting', { detail, mark })).toEqual(['error', 'failed']);
    expect(said('waiting', { detail, mark: { ...mark, seenAt: 2 } })).toEqual(['error', null]);
    expect(said('idle', { detail })).toEqual(['error', null]);
    expect(said('idle', { detail: { kind: 'exit-code', code: 0 } })).toEqual([null, null]);
  });

  it('knows an agent or a process that ended, whichever way', () => {
    const ended = (...args: Parameters<typeof cellSays>) => [cellSays(...args).isEnded, ...said(...args)];
    expect(ended('exited')).toEqual([true, 'exited', null]);
    expect(ended('exited', { detail: { kind: 'exit-code', code: 3 } })).toEqual([true, 'error', null]);
    expect(ended('idle', { detail: { kind: 'cli-exited' } })).toEqual([true, 'exited', null]);
    expect(ended('waiting', { detail: { kind: 'cli-exited', code: 1 }, failure: 'cli-exited' })).toEqual([true, 'error', null]);
    expect(ended('waiting', { failure: 'server_error' })[0]).toBe(false);
  });

  it('remembers the end of the CLI while its shell is used', () => {
    expect(cellSays('working', { detail: { kind: 'command' }, hasEnded: true })).toMatchObject({ state: 'working', isEnded: false });
    expect(cellSays('idle', { hasEnded: true })).toMatchObject({ state: 'rest', isEnded: true });
    expect(cellSays('waiting', { hasEnded: true, mark: NEW })).toMatchObject({ state: 'rest', isEnded: true });
    expect(cellSays('idle', { detail: { kind: 'exit-code', code: 1 }, hasEnded: true })).toMatchObject({ state: 'failed', isEnded: true });
  });

  it('believes the mark a cell was taken over with where its status says less', () => {
    const input = { kind: 'input' } as const;
    expect(cellSays('waiting', { detail: input, mark: { kind: 'permission', tool: 'Bash', since: 1 } })).toMatchObject({ state: 'permission', tool: 'Bash' });
    expect(cellSays('waiting', { mark: { kind: 'interrupted', since: 1 } }).state).toBe('rest');
    expect(cellSays('waiting', { mark: { kind: 'limit', since: 1 } }).state).toBe('limit');
    // What the status does tell is newer than the mark.
    expect(cellSays('waiting', { detail: input, mark: NEW }).state).toBe('question');
    expect(cellSays('waiting', { detail: { kind: 'question' }, mark: { kind: 'permission', tool: 'Bash', since: 1 } }).state).toBe('question');
    expect(cellSays('waiting', { failure: 'server_error', mark: NEW }).state).toBe('failed');
  });

  it('has the sentence behind the state for the tooltip', () => {
    expect(cellDetail('working', { kind: 'tool', tool: 'Edit' }, undefined)).toEqual({ key: 'praca: {tool}', params: { tool: { key: 'zmiana pliku' } } });
    expect(cellDetail('working', { kind: 'subagent', tool: 'Explore' }, undefined)).toEqual({ key: 'subagent: {name}', params: { name: 'Explore' } });
    expect(cellDetail('working', { kind: 'command' }, undefined)).toEqual({ key: 'polecenie działa' });
    expect(cellDetail('waiting', undefined, 'server_error')).toEqual({ key: 'błąd serwera' });
    expect(cellDetail('waiting', { kind: 'cli-exited', code: 1 }, 'cli-exited')).toEqual({ key: 'CLI zakończył działanie (kod {code})', params: { code: 1 } });
    expect(cellDetail('exited', { kind: 'exit-code', code: 3 }, undefined)).toEqual({ key: 'kod wyjścia {code}', params: { code: 3 } });
    // The word says all of these.
    expect(cellDetail('waiting', { kind: 'permission', tool: 'Bash' }, undefined)).toBeNull();
    expect(cellDetail('waiting', undefined, 'usage-limit')).toBeNull();
    expect(cellDetail('idle', undefined, undefined)).toBeNull();
  });
});
