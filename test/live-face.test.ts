// @vitest-environment jsdom
// The large face with fur that moves (agent/LiveFace.tsx, agent/faceLife.ts), with an engine that only writes down what it is told.
// How every face moves without it: face-moves.test.ts.
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvatarOptions } from '@meowsora/bloub-core/player';
import { FACE_COLORS } from '../src/shared/agentFaces';
import { FACE_SHAPES } from '../src/shared/faceLooks';
import { FACE_CROPS } from '../src/shared/facePictures.gen';
import { mount, type Mounted } from './helpers/dom';

interface Fake { canvas: HTMLCanvasElement; options: AvatarOptions; gestures: unknown[]; rewinds: number; isDestroyed: boolean }
const engine = vi.hoisted(() => ({ loads: 0, fails: 0, avatars: [] as any[] }));
vi.mock('../src/shared/faceEngine', () => {
  engine.loads += 1;
  return {
    stateOf: (state: string) => state,
    mountAvatar(canvas: HTMLCanvasElement, options: AvatarOptions) {
      if (engine.fails > 0) { engine.fails -= 1; throw new Error('no memory'); }
      const own: Fake = { canvas, options, gestures: [], rewinds: 0, isDestroyed: false };
      engine.avatars.push(own);
      return {
        canvas,
        update: (next: AvatarOptions) => { own.options = { ...own.options, ...next }; },
        play: (gesture: unknown) => { if (!own.options.paused) own.gestures.push(gesture); },
        replay: () => { own.rewinds += 1; },
        destroy: () => { own.isDestroyed = true; },
      };
    },
  };
});

const agent = { provider: 'claude', face: 'cat', color: FACE_COLORS[1], builtin: false };
let AgentAvatar: any;
let isReduced: boolean;
/** What draws WebGL 2; null: nothing does. */
let renderer: string | null;
let tellReduced: () => void;
let tellShown: (shown: boolean) => void;
let mounted: Mounted | null = null;

const avatars = () => engine.avatars as Fake[];
const last = () => avatars().at(-1)!;
const status = (value: string, of = last()) => act(async () => { of.options.onRenderStatus!(value as 'ready'); });
/** Time goes by, and what was waiting for it (the engine is a module that loads) is done. */
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const start = async () => { await wait(1000); await wait(1000); };
const faces = (...props: object[]) => createElement('div', null, ...props.map((own, key) => createElement(AgentAvatar, { key, agent, size: 'xl', isLive: true, ...own })));
const show = async (...props: object[]) => { mounted = await mount(faces(...props)); await start(); return mounted.container; };
const isCovered = (box: Element) => box.querySelector('.agent-face')!.classList.contains('is-covered');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  renderer = 'ANGLE (NVIDIA GeForce)';
  HTMLCanvasElement.prototype.getContext = (() => renderer && { RENDERER: 1, getExtension: () => null, getParameter: () => renderer }) as never;
  vi.resetModules();
  Object.assign(engine, { loads: 0, fails: 0, avatars: [] });
  isReduced = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query.includes('reduced-motion') && isReduced; },
    addEventListener: (_: string, listener: () => void) => { tellReduced = listener; },
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: (event: string, listener: (shown: boolean) => void) => { if (event === 'window:shown') tellShown = listener; return () => undefined; } }, {
    get: (target: Record<string, unknown>, key: string) => target[key] ?? (() => new Promise(() => undefined)),
  }));
  const path = '../src/renderer/src/agent/AgentAvatar';
  ({ AgentAvatar } = await import(/* @vite-ignore */ path));
}, 60000);
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the face that is alive', () => {
  it('is a picture first, and the engine is asked for only by one that is said to live, whatever its size', async () => {
    const box = await show(...['xs', 'sm', 'live', 'md', 'start', 'xl'].map((size) => ({ size, isLive: undefined })));
    expect([engine.loads, box.querySelectorAll('img').length, box.querySelector('canvas')]).toEqual([0, 6, null]);
    await mounted!.rerender(faces({ size: 'start' }));
    expect([engine.loads, box.querySelectorAll('img').length, box.querySelector('canvas')]).toEqual([0, 1, null]);
    await start();
    expect([engine.loads, avatars().length]).toEqual([1, 1]);
  });

  it('stays a picture, and the engine is never loaded, when the user wants no moving faces', async () => {
    const path = '../src/renderer/src/store';
    const { update } = await import(/* @vite-ignore */ path);
    update((s: any) => ({ ...s, settings: { ...s.settings, appearance: { movingFaces: false } } }));
    const box = await show({});
    expect([engine.loads, box.querySelectorAll('img').length, box.querySelector('canvas')]).toEqual([0, 1, null]);
  });

  it('lies where its picture is, and covers it only while it is drawn', async () => {
    const box = await show({});
    const [left, top, side] = FACE_CROPS.cat;
    const place = (name: string) => parseFloat(box.querySelector<HTMLElement>('.live-face')!.style.getPropertyValue(name)) / 100;
    expect(place('--live-side')).toBeCloseTo(1 / side, 3);
    // The part of the drawing the picture shows begins at the corner of the box.
    expect(place('--live-left') + left * place('--live-side')).toBeCloseTo(0, 3);
    expect(place('--live-top') + top * place('--live-side')).toBeCloseTo(0, 3);
    expect(last().options).toMatchObject({ shape: FACE_SHAPES.cat, color: FACE_COLORS[1], material: { type: 'plush', brush: true }, state: 'idle', view: 'center', paused: false });
    expect(isCovered(box)).toBe(false);
    await status('ready');
    expect(isCovered(box)).toBe(true);
    await status('lost');
    expect(isCovered(box)).toBe(false);
    await status('ready');
    expect([isCovered(box), last().isDestroyed]).toEqual([true, false]);
  });

  it.each(['unavailable', 'error'])('leaves the picture when the engine says %s', async (word) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const box = await show({});
    await status('ready');
    await status(word);
    expect([isCovered(box), box.querySelector('canvas'), last().isDestroyed]).toEqual([false, null, true]);
    // Without WebGL 2 nobody asks again; after an error the next face does.
    await mounted!.rerender(faces());
    await mounted!.rerender(faces({}));
    await start();
    expect(avatars()).toHaveLength(word === 'unavailable' ? 1 : 2);
  });

  it('leaves the picture and no canvas when the engine cannot start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    engine.fails = 1;
    const box = await show({});
    expect([avatars().length, box.querySelector('canvas'), isCovered(box), warn.mock.calls.length]).toEqual([0, null, false, 1]);
  });

  it('gives its place back after a round, takes it again for a pointer, and looks at it', async () => {
    const box = await show({});
    await status('ready');
    await wait(5000);
    expect(last().options.paused).toBe(false);
    await wait(4000);
    // From its beginning, not in the middle of a blink.
    expect([last().options.paused, last().options.follow, last().rewinds, isCovered(box)]).toEqual([true, true, 1, false]);
    await wait(60_000);
    expect([last().options.paused, isCovered(box)]).toEqual([true, false]);
    const point = (type: string) => act(async () => { box.querySelector('.live-face')!.dispatchEvent(new MouseEvent(type, { bubbles: true })); });
    await point('pointerover');
    expect([last().options.paused, isCovered(box)]).toEqual([false, true]);
    await wait(20_000);
    expect(last().options.paused).toBe(false);
    await point('pointerout');
    await wait(8000);
    expect(last().options.paused).toBe(true);
  });

  it.each([{ mood: 'working' }, { life: 'thinking' }, { mood: 'idle', life: 'speaking' }])('is drawn like all the others while it does something without end (%o)', async (does) => {
    const box = await show({});
    await status('ready');
    expect(isCovered(box)).toBe(true);
    await mounted!.rerender(faces(does));
    expect([last().options.paused, isCovered(box)]).toEqual([true, false]);
    await wait(60_000);
    expect(last().options.paused).toBe(true);
    await mounted!.rerender(faces({ mood: 'asleep' }));
    expect([last().options.state, last().options.paused, isCovered(box)]).toEqual(['sleep', false, true]);
    await wait(60_000);
    expect([last().options.paused, isCovered(box)]).toEqual([true, false]);
  });

  it('is only the drawing for the last line of a chat and in every list', async () => {
    await show({ size: 'live' }, { size: 'list' });
    expect(engine.loads).toBe(0);
  });

  it('hops when it starts to need the user or is done and shakes its head when something failed, once and also from rest', async () => {
    await show({ mood: 'working' });
    for (const mood of ['waiting', 'waiting', 'done', 'idle', 'worried']) {
      await wait(60_000);
      await mounted!.rerender(faces({ mood }));
    }
    expect(last().gestures).toEqual(['hop', 'hop', 'shake']);
    expect(last().options).toMatchObject({ expression: 'concern', paused: false });
  });

  it('follows another shape and colour with the same canvas', async () => {
    await show({});
    await mounted!.rerender(faces({ agent: { ...agent, face: 'rabbit', color: FACE_COLORS[3] } }));
    expect(avatars()).toHaveLength(1);
    expect(last().options).toMatchObject({ shape: FACE_SHAPES.rabbit, color: FACE_COLORS[3] });
  });

  it('stands still while nobody can see the window, and nothing wakes it there', async () => {
    await show({});
    await act(async () => tellShown(false));
    expect(last().options.paused).toBe(true);
    await wait(60_000);
    await mounted!.rerender(faces({ mood: 'done' }));
    expect(last().options).toMatchObject({ paused: true, expression: 'smile' });
    await act(async () => tellShown(true));
    expect(last().options.paused).toBe(false);
  });

  it('comes to life after the window was put away before it began, and once', async () => {
    mounted = await mount(faces({}));
    await wait(100);
    await act(async () => tellShown(false));
    await wait(5000);
    expect(engine.loads).toBe(0);
    await act(async () => tellShown(true));
    await act(async () => tellShown(true));
    await start();
    expect([avatars().length, last().options.paused]).toEqual([1, false]);
  });

  it('hears the pointer on the face alone: its canvas is larger and takes no click', async () => {
    const box = await show({});
    const heard: string[] = [];
    for (const type of ['pointermove', 'pointerdown']) last().canvas.addEventListener(type, (event) => heard.push(`${type} ${(event as PointerEvent).clientX}`));
    const stage = box.querySelector('.live-face')!;
    for (const type of ['pointermove', 'pointerdown']) stage.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 7 }));
    expect(heard).toEqual(['pointermove 7', 'pointerdown 7']);
    expect(readFileSync('src/renderer/src/agent/face.css', 'utf8')).toMatch(/\.live-face > canvas \{[^}]*pointer-events: none/);
  });

  it('is one in a window: the newest, and the one before it again after that', async () => {
    const box = await show({ size: 'start' }, { size: 'xl' });
    const canvases = () => [...box.querySelectorAll('.agent-avatar')].map((el) => el.querySelectorAll('canvas').length);
    expect(canvases()).toEqual([0, 1]);
    await mounted!.rerender(faces({ size: 'start' }));
    await start();
    expect(canvases()).toEqual([1]);
  });

  it('never moves with reduced motion, and stops when that is switched on', async () => {
    isReduced = true;
    const box = await show({});
    expect([engine.loads, box.querySelector('canvas')]).toEqual([0, null]);
    isReduced = false;
    await act(async () => tellReduced());
    await start();
    await status('ready');
    expect(isCovered(box)).toBe(true);
    isReduced = true;
    await act(async () => tellReduced());
    expect([box.querySelector('canvas'), isCovered(box), last().options.paused]).toEqual([null, false, true]);
  });

  it('is destroyed after its place is gone: soon by the next one, else by itself, and there are never two', async () => {
    await show({});
    const [first] = avatars();
    await mounted!.rerender(faces());
    expect([first.options.paused, first.isDestroyed, first.canvas.isConnected]).toEqual([true, false, false]);
    await mounted!.rerender(faces({ size: 'start' }));
    await start();
    expect(avatars().map((one) => one.isDestroyed)).toEqual([true, false]);
    await mounted!.rerender(faces());
    await wait(121_000);
    expect(avatars().map((one) => one.isDestroyed)).toEqual([true, true]);
  });

  it.each([null, 'ANGLE (Microsoft Basic Render Driver)', 'Google SwiftShader'])('leaves the picture where no graphics card draws (%s)', async (name) => {
    renderer = name;
    const box = await show({});
    expect([avatars().length, box.querySelector('canvas'), isCovered(box)]).toEqual([0, null, false]);
  });

  it('waits with its first start until nobody types', async () => {
    mounted = await mount(faces({ size: 'start' }));
    for (let i = 0; i < 10; i++) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); });
      await wait(500);
    }
    expect(avatars()).toHaveLength(0);
    await start();
    expect(avatars()).toHaveLength(1);
  });

  it('does not begin when its place is gone before the engine is there', async () => {
    mounted = await mount(faces({}));
    await mounted.rerender(faces());
    await start();
    expect([engine.loads, avatars().length]).toEqual([0, 0]);
  });
});
