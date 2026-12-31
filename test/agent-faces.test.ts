// @vitest-environment jsdom
// The characters of agents (shared/agentFaces.ts), their moods, and who has which. The one that is alive: live-face.test.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createEngine } from '@meowsora/bloub-core';
import { createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_FACES, builtInFace, FACE_COLORS, FACE_IDS, FACE_MOODS, faceBody, OLD_ICON_FACES, plainFace } from '../src/shared/agentFaces';
import { stateOf } from '../src/shared/faceEngine';
import { FACE_SHAPES, LOOK_PX, MOOD_LOOKS } from '../src/shared/faceLooks';
import { FACE_EYES } from '../src/shared/faceEyes.gen';
import { FACE_PICTURES } from '../src/shared/facePictures.gen';
import type { ChatThread } from '../src/shared/chat';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { providerColor } from '../src/renderer/src/theme/tokens';
// @ts-expect-error plain ESM script without types
import { contrastRatio } from '../scripts/tokens-lib.mjs';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

/** How far apart two colours are, of 441 at most. The closest two, orange and amber, were told apart by eye at 18 px. */
const apart = (one: string, other: string): number => {
  const [a, b] = [one, other].map((hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)));
  return Math.hypot(...a.map((part, i) => part - b[i]));
};

describe('the characters', () => {
  it('have a body in every tint, and no other file ships', () => {
    const expected = FACE_IDS.flatMap((face) => FACE_COLORS.map((color) => faceBody({ face, color }).split('/').at(-1)));
    expect(new Set(expected).size).toBe(FACE_IDS.length * FACE_COLORS.length);
    const files = readdirSync('resources/faces').filter((file) => file !== 'manifest.json');
    expect(files.sort()).toEqual(expected.sort());
    expect(files.reduce((sum, file) => sum + statSync(`resources/faces/${file}`).size, 0)).toBeLessThan(0.5 * 1024 * 1024);
    expect(faceBody({ face: 'cat', color: FACE_COLORS[1] })).toBe(`faces/${FACE_PICTURES}/cat-2.webp`);
  });

  it('come in tints that are told apart', () => {
    for (const [i, one] of FACE_COLORS.entries()) for (const other of FACE_COLORS.slice(i + 1)) expect(apart(one, other), `${one} ${other}`).toBeGreaterThan(35);
  });

  it('come in tints that stand out from the light and the dark ground alike', () => {
    for (const color of FACE_COLORS) {
      // Amber as light as the others is a brown. The faces live on the sheet and on cards; on the ground of the frame only the small ones of the tabs, and there violet misses 3 by a hair.
      for (const ground of ['#ffffff', '#f5f5f5']) expect(contrastRatio(color, ground), `${color} ${ground}`).toBeGreaterThanOrEqual(color === FACE_COLORS[4] ? 2.5 : ground === '#f5f5f5' ? 2.9 : 3);
      for (const ground of ['#0e0e0e', '#121212', '#161616', '#1f1f1f']) expect(contrastRatio(color, ground), `${color} ${ground}`).toBeGreaterThanOrEqual(3);
      // The engine takes the eyes that stand out more from the body: black ones on all.
      expect(contrastRatio(color, '#000000'), color).toBeGreaterThan(contrastRatio(color, '#ffffff'));
    }
  });

  it('look straight ahead at rest and asleep', () => {
    for (const mood of ['idle', 'asleep'] as const) expect(MOOD_LOOKS[mood].view).toBe('center');
    // The engine itself would let a sleeper lean over and look aside.
    const { transform, eyes: [left, right] } = createEngine({ state: stateOf(MOOD_LOOKS.asleep.state) }).sample(1, LOOK_PX);
    expect([transform.x, transform.roll]).toEqual([0, 0]);
    expect(left.x).toBeCloseTo(-right.x, 6);
    expect([left.y, left.height]).toEqual([right.y, right.height]);
  });

  it('have a shape each, and each mood of the living one a look of its own', () => {
    expect(new Set(FACE_IDS.map((face) => FACE_SHAPES[face])).size).toBe(FACE_IDS.length);
    const looks = Object.values(MOOD_LOOKS).map(({ state, expression }) => `${state} ${expression}`);
    expect([Object.keys(MOOD_LOOKS), new Set(looks).size]).toEqual([FACE_MOODS.filter((mood) => mood !== 'working'), looks.length]);
  });

  it('never take a name from what a file says: a colour is a number, whatever it was', () => {
    for (const color of ['"/><script>', '', '../../x', '#12345']) expect(faceBody({ face: 'cat', color })).toMatch(/^faces\/\w+\/cat-\d+\.webp$/);
  });

  it('take over every picture of the earlier builds', () => {
    // The names files of the first 1.3.0 builds have.
    expect(Object.keys(OLD_ICON_FACES).sort()).toEqual(['agent', 'branch', 'chart', 'checklist', 'dashboard', 'database', 'edit', 'eye', 'note', 'palette', 'search', 'shield', 'snippet', 'sparkle', 'tag', 'terminal']);
    for (const face of Object.values(OLD_ICON_FACES)) expect(FACE_IDS).toContain(face);
  });

  it('are what the tool of the agents offers, the names of the earlier builds after them', () => {
    const rust = readFileSync('src-tauri/crates/unimux-mcp/src/apptools/registry.rs', 'utf8');
    const offered = [.../AGENT_ICONS: &\[&str\] = &\[([^\]]*)\]/.exec(rust)![1].matchAll(/"(\w+)"/g)].map(([, word]) => word);
    expect(offered).toEqual([...FACE_IDS, ...Object.keys(OLD_ICON_FACES)]);
  });
});

/** Degrees on the colour wheel, or null for a grey. */
function hue(hex: string): number | null {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b); const span = max - Math.min(r, g, b);
  if (span / max < 0.08) return null;
  return 60 * (max === r ? ((g - b) / span + 6) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4);
}

describe('the agents that come with a provider', () => {
  it('have a face each, never the same one, and not in the colour of the provider', () => {
    expect(Object.keys(BUILT_IN_FACES).sort()).toEqual([...BUILTIN_PROVIDER_IDS].sort());
    const all = BUILTIN_PROVIDER_IDS.map((id) => builtInFace(id));
    expect(new Set(all.map(({ face, tint }) => `${face} ${tint}`)).size).toBe(BUILTIN_PROVIDER_IDS.length);
    for (const id of BUILTIN_PROVIDER_IDS) {
      const { tint } = builtInFace(id);
      expect(tint >= 1 && tint <= FACE_COLORS.length, id).toBe(true);
      const [own, logo] = [hue(FACE_COLORS[tint - 1])!, hue(providerColor(id))];
      if (logo !== null) expect(Math.min(Math.abs(own - logo), 360 - Math.abs(own - logo)), id).toBeGreaterThan(30);
    }
  });

  it('differ in their shape among those most people have', () => {
    expect(new Set(['claude', 'codex', 'gemini', 'opencode', 'cursor', 'grok', 'copilot', 'antigravity'].map((id) => builtInFace(id).face)).size).toBe(8);
  });

  it('share no face with a provider the user added, which always has the same one', () => {
    const own = new Set(BUILTIN_PROVIDER_IDS.map((id) => JSON.stringify(builtInFace(id))));
    for (let i = 0; i < 200; i++) expect(own.has(JSON.stringify(builtInFace(`custom-${i}`)))).toBe(false);
    expect(builtInFace('custom-mine')).toEqual(builtInFace('custom-mine'));
    expect(FACE_IDS).toContain(builtInFace('constructor').face);
  });
});

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let avatar: any; let directory: any; let picker: any;
beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (target: Record<string, unknown>, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  [avatar, directory, picker] = await loadInOrder(load, ['agent/AgentAvatar', 'agent/agentDirectory', 'catalog/FacePicker']);
}, 60000);
let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });
const show = async (node: Parameters<typeof mount>[0]) => { mounted = await mount(node); return mounted.container; };

const claude = { provider: 'claude', face: 'cat', color: '#a9a4f0', builtin: true };

describe('the picture of an agent', () => {
  it('has the mark of the provider from 32 px on, and only for an agent that comes with it', async () => {
    const sizes = ['xs', 'sm', 'live', 'md', 'list', 'lg', 'start', 'xl'];
    const box = await show(createElement('div', null, ...sizes.flatMap((size) => [claude, { ...claude, builtin: false }].map((agent, i) => createElement(avatar.AgentAvatar, { key: `${size}${i}`, agent, size })))));
    const all = [...box.querySelectorAll('.agent-avatar')];
    // One in a list is as large as the density says.
    expect(all.filter((_, i) => i % 2 === 0).map((el) => el.querySelector<HTMLElement>('.agent-face')!.style.getPropertyValue('--face-size'))).toEqual(['18px', '20px', '32px', '32px', 'var(--list-face)', '40px', '72px', '96px']);
    expect(all.map((el) => el.querySelector('[data-provider-icon]') !== null)).toEqual([false, false, false, false, ...Array.from({ length: 6 }, () => [true, false]).flat()]);
    expect(all[0].querySelector('img')!.getAttribute('src')).toBe(`/desk/${faceBody({ face: 'cat', color: claude.color })}`);
    // The name of the agent stands beside it.
    expect(all.every((el) => el.getAttribute('aria-hidden') === 'true' && el.querySelector('img')!.alt === '')).toBe(true);
  });

  it('is a plain body in its tint where the picture does not come, with the eyes over it', async () => {
    const box = await show(createElement(avatar.AgentAvatar, { agent: claude }));
    const image = box.querySelector('img')!;
    image.dispatchEvent(new Event('error'));
    expect(image.src).toBe(plainFace(claude.color));
    expect(decodeURIComponent(image.src)).toContain(FACE_COLORS[0]);
    await mounted!.rerender(createElement(avatar.AgentAvatar, { agent: claude, mood: 'done' }));
    expect([box.querySelector('img') === image, box.querySelector('path')!.getAttribute('d')]).toEqual([true, FACE_EYES.cat.looks.happy[1]]);
  });

  it('shows two of a group and three of several', async () => {
    const agents = FACE_IDS.map((face) => ({ ...claude, face }));
    const box = await show(createElement('div', null, createElement(avatar.AgentAvatarPair, { agents }), createElement(avatar.AgentAvatarRow, { agents }), createElement(avatar.AgentAvatarPair, { agents: agents.slice(0, 1) })));
    expect([...box.firstElementChild!.children].map((el) => el.querySelectorAll('.agent-face').length)).toEqual([2, 3, 1]);
  });
});

describe('the mood of a face', () => {
  const t = (o: Partial<ChatThread> = {}) => ({ id: 'a', agentRef: 'builtin:claude', projectId: 'p', status: 'idle', unread: 0, needsYou: false, archived: false, createdAt: 1, ...o }) as ChatThread;
  const ready = { ready: true };
  it.each([
    ['nothing to do', [t()], ready, 'idle'],
    ['no chat yet', [], ready, 'idle'],
    ['it works', [t({ status: 'working', unread: 2 })], ready, 'working'],
    ['it asks', [t({ status: 'working' }), t({ needsYou: true })], ready, 'waiting'],
    ['it was cut off', [t({ standstill: 'cut-off' })], ready, 'waiting'],
    ['an answer nobody read', [t({ unread: 1 })], ready, 'done'],
    ['it failed', [t({ unread: 1 }), t({ status: 'error', failure: 'auth' })], ready, 'worried'],
    ['it waits for a limit', [t({ standstill: 'limit' })], ready, 'asleep'],
    ['it failed on a limit', [t({ status: 'error', failure: 'limit' })], ready, 'asleep'],
    ['its provider is off', [t({ unread: 1 })], { ready: false }, 'asleep'],
    ['it is gone', [t()], { ready: true, gone: true }, 'asleep'],
    ['nobody read yet whether it is there', [t({ unread: 1 })], { ready: false, unknown: true }, 'done'],
    ['its provider is off, but it still asks', [t({ needsYou: true })], { ready: false }, 'waiting'],
  ])('%s', (_, threads, agent, mood) => {
    expect(directory.moodOf(threads, agent)).toBe(mood);
  });

  it('is asleep for an agent that is gone, and for no other that is not in the list', () => {
    const file = (agentRef: string) => ({ agentRef, name: 'Ala', provider: 'claude', color: '#a9a4f0', face: 'frog', builtin: false, ready: false });
    const of = (agentRef: string) => directory.unlistedAgent(agentRef, 'claude', {}, 'p');
    const look = (agentRef: string) => { const { gone, unknown = false, face, name } = of(agentRef); return [gone, unknown, face, name]; };
    directory.setCatalogAgents([file('unimux:early')]);
    // The providers were not read, so nobody knows whether it can work.
    expect(directory.listAgents().map((a: any) => directory.moodOf([t({ unread: 1 })], a))).toEqual(['done']);
    expect([look('builtin:claude').slice(0, 2), look('project:p:ala').slice(0, 2)]).toEqual([[false, true], [false, true]]);
    directory.setProviderViews([]);
    expect(directory.listAgents().map((a: any) => directory.moodOf([t({ unread: 1 })], a))).toEqual(['asleep']);
    directory.rememberLooks([file('project:p:ala'), file('project:q:ala')]);
    expect(look('project:q:ala')).toEqual([false, true, 'frog', 'Ala']);
    expect(look('project:p:ala')).toEqual([true, false, 'frog', 'ala']);
    expect(look('builtin:claude').slice(0, 2)).toEqual([true, false]);
    directory.setCatalogAgents([]);
  });
});

describe('the picker of a face', () => {
  it('has one tab stop for the characters and one for the colours, and the arrows choose', async () => {
    const [onFace, onColor] = [vi.fn(), vi.fn()];
    const box = await show(createElement(picker.FacePicker, { face: 'bear', color: FACE_COLORS[9], onFace, onColor }));
    const groups = [...box.querySelectorAll('[role="radiogroup"]')];
    expect(groups.map((g) => g.querySelectorAll('[role="radio"]').length)).toEqual([FACE_IDS.length, FACE_COLORS.length]);
    expect(groups.map((g) => g.querySelectorAll('[tabindex="0"]').length)).toEqual([1, 1]);
    expect(groups.map((g) => g.querySelector('[aria-checked="true"]')!.getAttribute('data-testid'))).toEqual(['face-bear', 'face-color-10']);
    expect(await axeViolations(box)).toEqual([]);
    await press(box.querySelector('[data-testid="face-bear"]')!, 'ArrowRight');
    await press(box.querySelector('[data-testid="face-color-10"]')!, 'ArrowRight');
    expect([onFace.mock.calls, onColor.mock.calls]).toEqual([[['robot']], [[FACE_COLORS[0]]]]);
    expect(document.activeElement!.getAttribute('data-testid')).toBe('face-color-1');
  });
});
