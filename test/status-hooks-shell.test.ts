import { describe, expect, it } from 'vitest';
import { parseShellMark } from '../src/shared/shellIntegration';
import { cellDetail, cellMark, cellSays, cellWord } from '../src/shared/statusDetail';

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

describe('what a cell says', () => {
  const said = (...args: Parameters<typeof cellSays>) => {
    const says = cellSays(...args);
    return [cellMark(says), cellWord(says)?.key ?? null];
  };

  it('has one mark and at most one word for every state', () => {
    expect(said('idle', undefined, undefined, false)).toEqual([null, null]);
    // Work shows its time, not a word.
    expect(said('working', { kind: 'tool', tool: 'Edit' }, undefined, false)).toEqual(['working', null]);
    expect(said('waiting', { kind: 'question' }, undefined, true)).toEqual(['ask', 'Ma pytanie']);
    expect(said('waiting', { kind: 'elicitation' }, undefined, true)).toEqual(['ask', 'Ma pytanie']);
    expect(cellWord(cellSays('waiting', { kind: 'permission', tool: 'Bash' }, undefined, true))).toEqual({ key: 'Czeka na zgodę: {what}', params: { what: 'Bash' } });
    expect(said('waiting', undefined, 'server_error', true)).toEqual(['error', 'Błąd']);
    expect(said('waiting', undefined, 'usage-limit', true)).toEqual(['limit', 'Osiągnięto limit użycia']);
    expect(cellWord(cellSays('waiting', undefined, 'usage-limit', true), '14:30')).toEqual({ key: 'Limit do {time}', params: { time: '14:30' } });
  });

  it('says nothing of a finished turn that was read, nor of one the user stopped', () => {
    expect(said('waiting', undefined, undefined, false)).toEqual(['done', 'Gotowe']);
    expect(said('waiting', undefined, undefined, true)).toEqual([null, null]);
    for (const isRead of [false, true]) expect(said('waiting', { kind: 'interrupted' }, undefined, isRead)).toEqual([null, null]);
  });

  it('marks a failed command with a cross, and only that at the prompt or once it was read', () => {
    expect(said('waiting', { kind: 'exit-code', code: 3 }, undefined, false)).toEqual(['error', 'Błąd']);
    expect(said('waiting', { kind: 'exit-code', code: 3 }, undefined, true)).toEqual(['error', null]);
    expect(said('idle', { kind: 'exit-code', code: 3 }, undefined, false)).toEqual(['error', null]);
    expect(said('idle', { kind: 'exit-code', code: 0 }, undefined, false)).toEqual([null, null]);
  });

  it('knows an agent or a process that ended, whichever way', () => {
    const ended = (...args: Parameters<typeof cellSays>) => [cellSays(...args).isEnded, ...said(...args)];
    expect(ended('exited', undefined, undefined, true)).toEqual([true, 'exited', null]);
    expect(ended('exited', { kind: 'exit-code', code: 3 }, undefined, true)).toEqual([true, 'error', null]);
    expect(ended('idle', { kind: 'cli-exited' }, undefined, true)).toEqual([true, 'exited', null]);
    expect(ended('waiting', { kind: 'cli-exited', code: 1 }, 'cli-exited', true)).toEqual([true, 'error', null]);
    expect(ended('waiting', undefined, 'server_error', true)[0]).toBe(false);
  });

  it('has the sentence behind the state for the tooltip', () => {
    expect(cellDetail('working', { kind: 'tool', tool: 'Edit' }, undefined)).toEqual({ key: 'praca: {tool}', params: { tool: 'Edit' } });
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
