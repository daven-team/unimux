// One home for Files and Git per mode, and the tabs that the right panel has there (shared/rightPanel.ts).
import { describe, expect, it } from 'vitest';
import { homeOf, tabsFor, type RightWork } from '../src/shared/rightPanel';

const work: RightWork = { mode: 'cli', chat: false, sql: false, team: false, library: true };

describe('the home of Files and Git', () => {
  it.each([
    ['Agent mode with a chat', { mode: 'agent', chat: true }, 'right', ['agent', 'files', 'git', 'library']],
    ['Agent mode without one', { mode: 'agent', chat: false }, 'left', ['library']],
    ['CLI', { mode: 'cli', chat: false }, 'left', ['library']],
    ['CLI over a chat that is still open', { mode: 'cli', chat: true }, 'left', ['library']],
    ['CLI with tasks of the team', { mode: 'cli', chat: false, team: true }, 'left', ['library', 'team']],
    ['Agent mode with tasks of the grid', { mode: 'agent', chat: true, team: true }, 'right', ['agent', 'files', 'git', 'library']],
    ['an SQL editor in CLI', { mode: 'cli', chat: false, sql: true }, 'left', ['history', 'library']],
    ['an SQL editor over a chat', { mode: 'agent', chat: true, sql: true }, 'right', ['history', 'library']],
    ['a window with no Library', { mode: 'cli', chat: false, library: false }, 'left', []],
  ] as const)('%s', (_name, change, home, tabs) => {
    const now = { ...work, ...change };
    expect([homeOf('files', now), homeOf('git', now), tabsFor(now)]).toEqual([home, home, tabs]);
  });
  it('beside an SQL editor over a chat has only the tab of the chat that is open', () => {
    const now: RightWork = { ...work, mode: 'agent', chat: true, sql: true };
    expect(tabsFor(now, 'files')).toEqual(['history', 'files', 'library']);
    expect(tabsFor({ ...now, sql: false }, 'files')).toEqual(['agent', 'files', 'git', 'library']);
    expect(tabsFor({ ...now, mode: 'cli' }, 'files')).toEqual(['history', 'library']);
  });
  it('is on the left for every other tool', () => {
    for (const tool of ['projects', 'db', 'ssh', 'agents']) expect(homeOf(tool, { mode: 'agent', chat: true })).toBe('left');
  });
});
