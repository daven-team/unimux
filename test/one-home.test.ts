// One home for the tools per mode, and the tabs that the right panel has there (shared/rightPanel.ts).
import { describe, expect, it } from 'vitest';
import { HOME_TOOLS, homeOf, rightView, tabsFor, type RightWork } from '../src/shared/rightPanel';

const work: RightWork = { mode: 'cli', chat: false, sql: false, team: false, library: true };
const TOOLS = ['files', 'git', 'db', 'ssh', 'monitor'];

describe('the home of the tools', () => {
  it('is the right panel in Agent mode, with or without a chat, and the left one in CLI', () => {
    expect(HOME_TOOLS).toEqual(TOOLS);
    for (const tool of TOOLS) expect([homeOf(tool, 'agent'), homeOf(tool, 'cli')], tool).toEqual(['right', 'left']);
    for (const list of ['agents', 'projects', 'usage']) expect(homeOf(list, 'agent')).toBe('left');
  });
  it.each([
    ['Agent mode with a chat', { mode: 'agent', chat: true }, ['agent', ...TOOLS, 'library']],
    ['Agent mode without one', { mode: 'agent' }, [...TOOLS, 'library']],
    ['Agent mode with tasks of the grid', { mode: 'agent', team: true }, [...TOOLS, 'library']],
    ['an SQL editor over a chat, whose history moves no tool', { mode: 'agent', chat: true, sql: true }, ['agent', ...TOOLS, 'library', 'history']],
    ['CLI', {}, ['library']],
    ['CLI over a chat that is still open', { chat: true }, ['library']],
    ['CLI with tasks of the team', { team: true }, ['library', 'team']],
    ['an SQL editor in CLI', { sql: true }, ['history', 'library']],
    ['a window with no Library', { library: false }, []],
  ] as const)('the tabs: %s', (_name, change, tabs) => {
    expect(tabsFor({ ...work, ...change })).toEqual(tabs);
  });
  it('a tool that was open in Agent mode is not there in CLI, and is back with Agent mode', () => {
    const state = { tab: 'db' as const, library: false, details: {} };
    expect(rightView(state, work, 'grid', null, null).isOpen).toBe(false);
    expect(rightView(state, { ...work, mode: 'agent' }, 'agent', null, null)).toMatchObject({ tab: 'db', isOpen: true });
  });
});
