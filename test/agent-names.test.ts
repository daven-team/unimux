// @vitest-environment jsdom
/** What stands for an agent where only its ref is known: the names of several projects in one list. */
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const src = '../src/renderer/src/';
const load = (path: string): Promise<any> => import(/* @vite-ignore */ src + path);
const agent = (agentRef: string, displayName: string, projectId: string | null = null) =>
  ({ agentRef, scope: agentRef.split(':')[0], projectId, problems: [], def: { unimux: { displayName } } });
const everywhere = agent('unimux:helper', 'Pomocnik');
const LISTS: Record<string, object[]> = {
  a: [everywhere, agent('project:a:rev-fast', 'Recenzent', 'a')],
  b: [everywhere, agent('project:b:reviewer', 'Recenzent', 'b')],
};
const list = vi.fn(async (id?: string) => LISTS[id ?? ''] ?? [everywhere]);
let names: any; let h: any; let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, catalog: { list }, applyStateEdit: () => new Promise(() => undefined) });
  h = (await import('react')).createElement;
  const store = await load('store');
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl' }, projects: ['Alfa', 'Beta'].map((name, i) => ({ id: 'ab'[i], name, path: name, tabs: [], archive: [] })) }));
  names = await load('catalog/useAgentNames');
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

it('tells namesakes of two projects apart by the project, and names an agent of all projects once', async () => {
  const refs = ['project:a:rev-fast', 'project:b:reviewer', 'unimux:helper', 'builtin:claude', 'unimux:gone'];
  const wanted = ['Recenzent (rev-fast, Alfa)', 'Recenzent (reviewer, Beta)', 'Pomocnik', 'Claude Code', 'gone'];
  const List = () => { const nameOf = names.useAgentNames(refs); return h('p', null, refs.map(nameOf).join('|')); };
  mounted = await mount(h(List));
  await act(async () => { await Promise.resolve(); });
  expect(mounted.container.textContent!.split('|')).toEqual(wanted);
  expect(await names.readAgentNames(refs)).toEqual(wanted);
  expect(await names.readAgentNames(['project:a:rev-fast'])).toEqual(['Recenzent']);
});

it('says that an agent is gone only when the files were read', async () => {
  const List = () => h('p', null, ['unimux:helper', 'unimux:gone', 'builtin:claude'].map(names.useAgentNames(['unimux:helper', 'unimux:gone'], true)).join('|'));
  const shown = async () => { mounted = await mount(h(List)); await act(async () => { await Promise.resolve(); }); return mounted.container.textContent; };
  list.mockRejectedValueOnce(new Error('busy'));
  expect(await shown()).toBe('helper|gone|Claude Code');
  await mounted!.unmount();
  expect(await shown()).toBe('Pomocnik|gone (niedostępny)|Claude Code');
});
