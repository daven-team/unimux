// What the panel on the right holds (shared/rightPanel.ts): the rules of its tabs and of the detail over them, one test a rule.
import { describe, expect, it } from 'vitest';
import { ANY_WORK, closeDetail, closeTabs, openTab, pageKey, rightView, showDetail, type RightDetail, type RightState, type RightWork } from '../src/shared/rightPanel';

const chat: RightWork = { tools: true, chat: true, browser: false, sql: false, team: false, library: true };
const grid: RightWork = { ...chat, chat: false };
const closed: RightState = { tab: null, library: false, details: {} };
const value = (owner: string, id = '1'): RightDetail => ({ kind: 'dbValue', owner, id, title: id });
const view = (state: RightState, work = chat, key = 'agent', page: string | null = null, pageRight: string | null = null) => rightView(state, work, key, page, pageRight);

describe('the right panel', () => {
  it('is closed until something is opened', () => {
    expect(view(closed)).toMatchObject({ isOpen: false, tab: null, detail: null });
  });
  it('stays open when another tab is chosen', () => {
    const files = openTab(closed, 'files');
    expect(view(files)).toMatchObject({ isOpen: true, tab: 'files' });
    expect(view(openTab(files, 'library'))).toMatchObject({ isOpen: true, tab: 'library' });
  });
  it('lays a detail over the open tab, which is there as it was after the way back', () => {
    const over = showDetail(openTab(closed, 'git'), value('agent'));
    expect(view(over)).toMatchObject({ isOpen: true, tab: 'git', detail: { id: '1' } });
    expect(view(closeDetail(over, 'agent'))).toMatchObject({ isOpen: true, tab: 'git', detail: null });
  });
  it('opens with a detail, and is closed again after it', () => {
    const only = showDetail(closed, value('agent'));
    expect(view(only)).toMatchObject({ isOpen: true, tab: null });
    expect(view(closeDetail(only, 'agent')).isOpen).toBe(false);
  });
  it('has one detail of a work: another one takes its place', () => {
    expect(view(showDetail(showDetail(closed, value('agent')), value('agent', '2'))).detail?.id).toBe('2');
  });
  it('takes a detail away with its work and brings it back with it', () => {
    const table = showDetail(closed, value('file:a'));
    expect(view(table, grid, 'file:a').isOpen).toBe(true);
    expect(view(table, grid, 'grid').isOpen).toBe(false);
    expect(view(table, grid, 'file:a').detail?.id).toBe('1');
  });
  it('shows a detail that belongs to no work over any of them', () => {
    expect(view(showDetail(closed, value(ANY_WORK)), grid, 'grid').detail?.id).toBe('1');
  });
  it('keeps the tab where the new work has it; else the Library if that was open; else it is closed', () => {
    const agent = openTab(closed, 'agent');
    expect(view(agent, { ...chat, sql: true }, 'file:q').tab).toBe('agent');
    expect(view(agent, grid, 'grid').isOpen).toBe(false);
    expect(view({ ...agent, library: true }, grid, 'grid').tab).toBe('library');
    expect(view({ ...agent, library: true }).tab).toBe('agent');
    expect(view(openTab(closed, 'git'), grid, 'grid').tab).toBe('git');
  });
  it('gives a page the whole width and is back after it; called back there it has the Library alone', () => {
    const state = showDetail(openTab(closed, 'files'), value('agent'));
    expect(view(state, chat, 'agent', 'usage').isOpen).toBe(false);
    expect(view(state, chat, 'agent', 'usage', 'usage')).toEqual({ tabs: ['library'], tab: 'library', detail: null, isStart: false, isOpen: true });
    expect(view(state, chat, 'agent', 'settings', 'usage').isOpen).toBe(false);
    expect(view(state)).toMatchObject({ tab: 'files', detail: { id: '1' } });
  });
  it('has what a page opened beside that page alone, over the Library that was called back there', () => {
    const state = showDetail(openTab(closed, 'files'), { ...value(pageKey('workflows')), kind: 'routine' });
    expect(view(state, chat, 'agent', 'workflows')).toMatchObject({ isOpen: true, tab: null, detail: { kind: 'routine' } });
    expect(view(state, chat, 'agent', 'workflows', 'workflows')).toMatchObject({ isOpen: true, tab: 'library', detail: { kind: 'routine' } });
    expect(view(state, chat, 'agent', 'usage').isOpen).toBe(false);
    expect(view(state)).toMatchObject({ tab: 'files', detail: null });
  });
  it('is put away with its tab and its detail, which stay', () => {
    const state = showDetail(openTab(closed, 'files'), value('agent'));
    expect(view({ ...state, isHidden: true })).toMatchObject({ isOpen: false, tab: 'files', detail: { id: '1' } });
  });
  it('closes with every tab', () => {
    expect(view(closeTabs({ ...openTab(closed, 'files'), library: true })).isOpen).toBe(false);
  });
});
