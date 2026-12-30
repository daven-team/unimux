// @vitest-environment jsdom
// What turns in a row of the lists of agents (agent/ListRow.tsx): its face where faces move, else the arc of work. And whose faces greet at the next start.
import { act, createElement as h } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import { nearestTint } from '../src/shared/agentFaces';
import { mount, type Mounted } from './helpers/dom';

// Loaded through a variable, so the node typecheck does not follow the renderer.
const src = '../src/renderer/src/';
let mounted: Mounted | undefined;
let isCalm = false;
let ListRow: any;
let AgentAvatar: any;
let directory: any;
let update: any;

beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ get matches() { return isCalm; }, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (target: Record<string, unknown>, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  ({ update } = await import(/* @vite-ignore */ `${src}store`));
  ({ ListRow } = await import(/* @vite-ignore */ `${src}agent/ListRow`));
  ({ AgentAvatar } = await import(/* @vite-ignore */ `${src}agent/AgentAvatar`));
  directory = await import(/* @vite-ignore */ `${src}agent/agentDirectory`);
});
beforeEach(() => { isCalm = false; localStorage.clear(); });
afterEach(async () => { await mounted?.unmount(); mounted = undefined; });

const setFaces = (movingFaces: boolean) => act(async () => update((s: any) => ({ ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, movingFaces } } })));
const agent = { face: 'cat', color: '#3f94d5', name: 'Ola' };
const row = (props: object = {}) => h(ListRow, {
  testId: 'row', name: 'Ola', now: 0, isWorking: true, hasWorkingFace: true, line: { text: 'Edits the page' },
  media: h(AgentAvatar, { agent, mood: 'working', size: 'list' }), onClick: () => undefined, ...props,
});
const arc = () => mounted!.container.querySelector('.list-row__second [data-testid="state-mark"]') !== null;

describe('a row of who works', () => {
  it('has no arc beside a face that moves, and has it where faces stand still', async () => {
    await setFaces(true);
    mounted = await mount(row());
    expect(arc()).toBe(false);
    await setFaces(false);
    expect(arc()).toBe(true);
    await setFaces(true);
    expect(arc()).toBe(false);
    await mounted.unmount();
    isCalm = true;
    mounted = await mount(row());
    expect(arc()).toBe(true);
  });

  it('keeps the arc where another than the face at its left works, and says the same to a screen reader', async () => {
    await setFaces(true);
    mounted = await mount(row({ hasWorkingFace: false }));
    expect(arc()).toBe(true);
    const label = mounted.container.querySelector('.list-row')!.getAttribute('aria-label');
    await mounted.rerender(row());
    expect([arc(), mounted.container.querySelector('.list-row')!.getAttribute('aria-label')]).toEqual([false, label]);
  });

  it('shows a number of answers whoever works', async () => {
    mounted = await mount(row({ unread: 3 }));
    expect(mounted.container.querySelector('[data-testid="list-row-unread"]')!.textContent).toBe('3');
  });
});

describe('the faces of the next start', () => {
  const agents = [['a', 'cat', '#3f94d5'], ['b', 'owl', '#d97757'], ['c', 'bear', '#3f94d5'], ['d', 'cat', '#3f94d5'], ['e', 'frog', '#3f94d5'], ['f', 'robot', '#3f94d5']]
    .map(([agentRef, face, color]) => ({ agentRef, face, color }));
  const threads = (...refs: string[]) => refs.map((agentRef) => ({ agentRef }) as ChatThread);
  const kept = () => JSON.parse(localStorage.getItem('opening.faces') ?? 'null');

  it('are of the four that were used last, each once', () => {
    directory.keepLastFaces(threads('b', 'gone', 'a', 'b', 'd', 'c', 'e', 'f'), agents);
    expect(kept()).toEqual([['owl', nearestTint('#d97757')], ['cat', nearestTint('#3f94d5')], ['bear', nearestTint('#3f94d5')], ['frog', nearestTint('#3f94d5')]]);
  });

  it('stay as they are while nobody is read yet', () => {
    directory.keepLastFaces(threads('b'), agents);
    const before = kept();
    directory.keepLastFaces([], agents);
    directory.keepLastFaces(threads('a'), []);
    expect(kept()).toEqual(before);
  });
});
