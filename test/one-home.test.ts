// The home of the tools, the same in both modes: the tabs of the right panel and their order (shared/rightPanel.ts).
import { describe, expect, it } from 'vitest';
import { HOME_TOOLS, isSteadyTab, rightView, tabsFor, type RightWork } from '../src/shared/rightPanel';

const work: RightWork = { tools: true, chat: false, browser: false, sql: false, team: false, library: true };
const TOOLS = ['files', 'git', 'db', 'ssh', 'monitor'];

describe('the home of the tools', () => {
  it.each([
    ['nothing special', {}, [...TOOLS, 'library']],
    ['a chat', { chat: true }, [...TOOLS, 'library', 'agent']],
    ['a chat with a browser', { chat: true, browser: true }, [...TOOLS, 'library', 'agent', 'browser']],
    ['tasks of the team', { team: true }, [...TOOLS, 'library', 'team']],
    ['an SQL editor over a chat', { chat: true, sql: true }, [...TOOLS, 'library', 'agent', 'history']],
    ['an SQL editor beside tasks', { team: true, sql: true }, [...TOOLS, 'library', 'team', 'history']],
    ['no Library', { library: false }, TOOLS],
    ['an SQL editor in a window of its own', { tools: false, library: false, sql: true }, ['history']],
    ['a grid in a window of its own', { tools: false, library: false }, []],
  ] as const)('the tabs: %s', (_name, change, tabs) => {
    expect(tabsFor({ ...work, ...change })).toEqual(tabs);
  });
  it('no tool ever moves: what comes and goes with the work stands after the rest', () => {
    expect(HOME_TOOLS).toEqual(TOOLS);
    const steady = [...TOOLS, 'library'];
    for (const chat of [false, true]) for (const sql of [false, true]) for (const team of [false, true]) {
      const tabs = tabsFor({ ...work, chat, sql, team });
      expect(tabs.slice(0, steady.length)).toEqual(steady);
      expect(tabs.slice(steady.length).some(isSteadyTab)).toBe(false);
    }
  });
  it('a tool that is open stays open whatever the work is', () => {
    const state = { tab: 'db' as const, library: false, details: {} };
    expect(rightView(state, work, 'grid', null, null)).toMatchObject({ tab: 'db', isOpen: true });
    expect(rightView(state, { ...work, chat: true }, 'agent', null, null)).toMatchObject({ tab: 'db', isOpen: true });
  });
});
