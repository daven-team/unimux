// @vitest-environment jsdom
// The characters of agents (shared/agentFaces.ts), their moods and how they move (agent/FaceSvg.tsx).
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_FACES, builtInFace, FACE_BOX, FACE_IDS, FACE_MOODS, FACE_TINTS, faceDrawing, facePalette, faceSvg, OLD_ICON_FACES } from '../src/shared/agentFaces';
import type { ChatThread } from '../src/shared/chat';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { FACE_COLORS, providerColor } from '../src/renderer/src/theme/tokens';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

/** No curve leaves the points that make it, so those are enough; an arc here is always half an ellipse or inside its head. */
function bounds(d: string): [number, number, number, number] {
  const xs: number[] = []; const ys: number[] = [];
  let x = 0; let y = 0;
  for (const [, command, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    const isRelative = command === command.toLowerCase();
    const to = (nx: number, ny: number) => { xs.push(isRelative ? x + nx : nx); ys.push(isRelative ? y + ny : ny); };
    const end = () => { x = xs.at(-1)!; y = ys.at(-1)!; };
    if (/[zZ]/.test(command)) continue;
    if (/[hH]/.test(command)) { to(n[0], isRelative ? 0 : y); end(); }
    else if (/[vV]/.test(command)) { to(isRelative ? 0 : x, n[0]); end(); }
    else if (/[aA]/.test(command)) for (let i = 0; i < n.length; i += 7) { ys.push(y - n[i + 1], y + n[i + 1]); to(n[i + 5], n[i + 6]); end(); }
    else {
      const step = { m: 2, l: 2, t: 2, q: 4, s: 4, c: 6 }[command.toLowerCase()]!;
      for (let i = 0; i < n.length; i += step) { for (let k = 0; k < step; k += 2) to(n[i + k], n[i + k + 1]); end(); }
    }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

describe('the characters', () => {
  it('stay in their box in every mood and size, and always have eyes', () => {
    for (const face of FACE_IDS) for (const mood of FACE_MOODS) for (const isSmall of [true, false]) {
      const { head, eyes, mouth } = faceDrawing(face, mood, isSmall);
      expect(eyes.length, `${face} ${mood}`).toBeGreaterThan(0);
      for (const { d, line = 0 } of [...head, ...eyes, ...mouth]) {
        const [left, top, right, bottom] = bounds(d);
        expect(Math.min(left, top) - line / 2, `${face} ${mood} ${d}`).toBeGreaterThanOrEqual(0);
        expect(Math.max(right, bottom) + line / 2, `${face} ${mood} ${d}`).toBeLessThanOrEqual(FACE_BOX);
        expect(d).not.toMatch(/NaN|undefined/);
      }
    }
  });

  it('look different in every mood, and each unlike the others', () => {
    for (const isSmall of [true, false]) {
      for (const face of FACE_IDS) expect(new Set(FACE_MOODS.map((mood) => JSON.stringify(faceDrawing(face, mood, isSmall)))).size, face).toBe(FACE_MOODS.length);
      expect(new Set(FACE_IDS.map((face) => JSON.stringify(faceDrawing(face, 'idle', isSmall).head))).size).toBe(FACE_IDS.length);
    }
  });

  it('are told apart by their moods in a list too: another part, or one that moved by more than half a pixel at 20 px', () => {
    const shape = (face: (typeof FACE_IDS)[number], mood: (typeof FACE_MOODS)[number]) => {
      const { eyes, mouth } = faceDrawing(face, mood, true);
      return [...eyes, ...mouth].map(({ d, line }) => ({ isLine: line !== undefined, commands: d.replace(/[-\d. ]/g, ''), numbers: (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number) }));
    };
    for (const face of FACE_IDS) for (const [i, one] of FACE_MOODS.entries()) for (const other of FACE_MOODS.slice(i + 1)) {
      const [a, b] = [shape(face, one), shape(face, other)];
      const isAlike = a.length === b.length && a.every((part, k) => part.isLine === b[k].isLine && part.commands === b[k].commands && part.numbers.every((at, n) => Math.abs(at - b[k].numbers[n]) <= 1));
      expect(isAlike, `${face}: ${one} and ${other}`).toBe(false);
    }
  });

  it('are few parts when small, as a list has many of them', () => {
    for (const face of FACE_IDS) {
      const { head, eyes, mouth } = faceDrawing(face, 'idle', true);
      expect(head.length + eyes.length + mouth.length, face).toBeLessThanOrEqual(5);
    }
  });

  it('come as text for the pages without React, and take nothing but a colour', () => {
    const svg = faceSvg({ face: 'cat', color: '#a9a4f0', size: 40 });
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    expect([root.nodeName, root.getAttribute('width'), root.querySelector('parsererror')]).toEqual(['svg', '40', null]);
    expect(svg).toContain(facePalette('#a9a4f0').deep);
    expect(faceSvg({ face: 'cat', color: '"/><script>', size: 40 })).not.toContain('script');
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
      expect(tint >= 1 && tint <= FACE_TINTS, id).toBe(true);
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
let avatar: any; let svg: any; let directory: any; let picker: any;
beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (target: Record<string, unknown>, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  [avatar, svg, directory, picker] = await Promise.all(['agent/AgentAvatar', 'agent/FaceSvg', 'agent/agentDirectory', 'catalog/FacePicker'].map(load));
}, 60000);
let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });
const show = async (node: Parameters<typeof mount>[0]) => { mounted = await mount(node); return mounted.container; };

const claude = { provider: 'claude', face: 'cat', color: '#a9a4f0', builtin: true };

describe('the picture of an agent', () => {
  it('has the mark of the provider from 32 px on, and only for an agent that comes with it', async () => {
    const sizes = ['xs', 'sm', 'live', 'md', 'lg', 'xl'];
    const box = await show(createElement('div', null, ...sizes.flatMap((size) => [claude, { ...claude, builtin: false }].map((agent, i) => createElement(avatar.AgentAvatar, { key: `${size}${i}`, agent, size })))));
    const all = [...box.querySelectorAll('.agent-avatar')];
    expect(all.map((el) => el.querySelector('svg')!.getAttribute('width'))).toEqual(['16', '16', '20', '20', '28', '28', '32', '32', '40', '40', '88', '88']);
    expect(all.map((el) => el.querySelector('[data-provider-icon]') !== null)).toEqual([false, false, false, false, false, false, true, false, true, false, true, false]);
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

describe('a face that moves', () => {
  const css = readFileSync('src/renderer/src/agent/faceSvg.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  /** How the rules use an animation: `<name> .2s <easing> 6s both`. */
  const uses = (name: string) => [...css.matchAll(/animation: ([^;]*);/g)].flatMap(([, value]) => value.split(/, (?=agent-)/)).filter((use) => use.startsWith(`${name} `));
  const moving = (box: Element) => [...box.querySelectorAll('.agent-face')].map((el) => /agent-face--/.test(el.getAttribute('class')!));
  it('is large or the one of the live line, and never one of two', async () => {
    const faces = (sizes: string[]) => createElement('div', null, ...sizes.map((size) => createElement(avatar.AgentAvatar, { key: size, agent: claude, size, mood: 'working' })));
    const box = await show(faces(['xs', 'sm', 'md']));
    expect(moving(box)).toEqual([false, false, false]);
    await mounted!.rerender(faces(['live', 'lg', 'xl']));
    expect(moving(box)).toEqual([false, false, true]);
    await mounted!.rerender(faces(['live']));
    expect(moving(box)).toEqual([true]);
  });

  it('begins its round again when the blink ends, without a timer', async () => {
    const box = await show(createElement(svg.AgentFace, { face: 'cat', color: '#a9a4f0', mood: 'working', size: 88, canMove: true }));
    const face = box.querySelector('.agent-face') as SVGSVGElement;
    const parts = ['agent-face-away', 'agent-face-back', 'agent-face-blink', 'agent-face-hop'].map((animationName) => ({ animationName, currentTime: 5000 }));
    // A browser leaves out what is over and does not fill, like the blink at the moment it tells its end.
    const isKept = ({ animationName }: { animationName: string }) => animationName === 'agent-face-hop' || uses(animationName).every((use) => /\b(?:both|forwards)\b/.test(use));
    Object.assign(face, { getAnimations: () => parts.filter(isKept) });
    // React listens to the old name where the document knows no AnimationEvent (jsdom).
    const type = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd';
    const end = (animationName: string) => act(async () => { face.querySelector('.agent-face__blink')!.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { animationName })); });
    await end('agent-face-away');
    expect(parts.map((p) => p.currentTime)).toEqual([5000, 5000, 5000, 5000]);
    await end('agent-face-blink');
    expect(uses('agent-face-blink')).toHaveLength(2);
    expect(parts.map((p) => p.currentTime)).toEqual([0, 0, 0, 5000]);
  });

  it('moves by transform alone, never without end, and not at all with reduced motion or while the window is hidden', () => {
    expect(css).not.toMatch(/infinite/);
    for (const [, body] of css.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^{}]*\})+) *\}/g)) expect([...body.matchAll(/([\w-]+):/g)].map(([, prop]) => prop).filter((prop) => prop !== 'transform')).toEqual([]);
    // Every motion is inside the query: a rule that takes one back has to be as specific, and is easily not.
    const asked = /@media \(prefers-reduced-motion: no-preference\) \{((?:[^{}]*\{[^{}]*\})+)\s*\}/.exec(css)!;
    expect(asked[1].match(/animation: /g)).toHaveLength(4);
    expect(css.replace(asked[0], '')).not.toMatch(/animation: /);
    expect(css).toMatch(/data-window-shown='false'\] \.agent-face, [^{]*\{ animation-play-state: paused; \}/);
  });
});

describe('the picker of a face', () => {
  it('has one tab stop for the characters and one for the colours, and the arrows choose', async () => {
    const [onFace, onColor] = [vi.fn(), vi.fn()];
    const box = await show(createElement(picker.FacePicker, { face: 'bear', color: FACE_COLORS[7], onFace, onColor }));
    const groups = [...box.querySelectorAll('[role="radiogroup"]')];
    expect(groups.map((g) => g.querySelectorAll('[role="radio"]').length)).toEqual([8, 8]);
    expect(groups.map((g) => g.querySelectorAll('[tabindex="0"]').length)).toEqual([1, 1]);
    expect(groups.map((g) => g.querySelector('[aria-checked="true"]')!.getAttribute('data-testid'))).toEqual(['face-bear', 'face-color-8']);
    expect(await axeViolations(box)).toEqual([]);
    await press(box.querySelector('[data-testid="face-bear"]')!, 'ArrowRight');
    await press(box.querySelector('[data-testid="face-color-8"]')!, 'ArrowRight');
    expect([onFace.mock.calls, onColor.mock.calls]).toEqual([[['robot']], [[FACE_COLORS[0]]]]);
    expect(document.activeElement!.getAttribute('data-testid')).toBe('face-color-1');
  });

  it('offers a colour of the file that is none of ours too, also after another one was chosen', async () => {
    const onColor = vi.fn();
    const box = await show(createElement(picker.FacePicker, { face: 'bear', color: '#123456', onFace: vi.fn(), onColor }));
    expect(box.querySelector('[data-testid="face-color-9"]')!.getAttribute('aria-checked')).toBe('true');
    // It stays when the arrows walked on from it, so that they lead back.
    await mounted!.rerender(createElement(picker.FacePicker, { face: 'bear', color: FACE_COLORS[0], onFace: vi.fn(), onColor }));
    expect(box.querySelector('[data-testid="face-color-9"]')!.getAttribute('aria-checked')).toBe('false');
    await press(box.querySelector('[data-testid="face-color-1"]')!, 'ArrowLeft');
    expect(onColor.mock.calls).toEqual([['#123456']]);
  });
});
