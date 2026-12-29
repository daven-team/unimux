// @vitest-environment jsdom
// How the faces move (agent/faceMoves.ts), the same in the window and on the pages of the desktop: when something is drawn, what
// each of them does, and when nothing runs at all. The pages themselves: test/desk-pages.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FaceNode, FaceView } from '../src/renderer/src/agent/faceMoves';
import { FACE_COLORS, FACE_IDS, FACE_MOODS, faceBody, plainFace, type FaceId, type Life } from '../src/shared/agentFaces';
import { FACE_EYES } from '../src/shared/faceEyes.gen';

const LIVES: readonly Life[] = [...FACE_MOODS, 'thinking', 'listening', 'speaking'];
const [color, other] = FACE_COLORS;
const view = (life: Life, face: FaceId = 'cat', tint = color): FaceView => ({ face, color: tint, life });

let moves: typeof import('../src/renderer/src/agent/faceMoves');
let isCalm: boolean;
let tellCalm: () => void;
let tellShown: (shown: boolean) => void;
/** Tells a face whether it is in sight, by its element. */
let sight: Map<Element, (isSeen: boolean) => void>;
let arrive: ((isBroken?: boolean) => void)[];
/** When something was drawn: every change of a style in the page, by the clock of the test. */
let drawn: { at: number; el: Element }[];
let changes: MutationObserver;
let made: FaceNode[];

const body = ({ node }: FaceNode) => node.firstElementChild as HTMLElement;
const eyes = ({ node }: FaceNode) => node.querySelector('svg')!;
const image = ({ node }: FaceNode) => node.querySelector('img')!;
const stance = (face: FaceNode) => `${body(face).style.transform} ${eyes(face).style.transform}`;
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
/** From here on. */
const watch = () => { changes.takeRecords(); drawn = []; };
const moments = () => [...new Set(drawn.map(({ at }) => at))];
const hand = (type = 'pointermove', x = 0, y = 0) => window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));

function face(life: Life, { moves: may = true, pace = 1 as 1 | 3, isSeen = true, id = 'cat' as FaceId, tint = color } = {}): FaceNode {
  const own = moves.makeFace({ pace, moves: may });
  document.body.append(own.node);
  own.show(view(life, id, tint), 40);
  if (isSeen) sight.get(own.node)?.(true);
  made.push(own);
  return own;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  vi.resetModules();
  document.body.innerHTML = '';
  [isCalm, sight, arrive, drawn, made] = [false, new Map(), [], [], []];
  vi.stubGlobal('matchMedia', () => ({ get matches() { return isCalm; }, addEventListener: (_: string, listener: () => void) => { tellCalm = listener; } }));
  vi.stubGlobal('mc', { on: (_: string, listener: (shown: boolean) => void) => { tellShown = listener; return () => undefined; } });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(el: Element) { sight.set(el, (isIntersecting) => this.tell([{ isIntersecting }])); }
    disconnect() {}
  });
  HTMLImageElement.prototype.decode = () => new Promise((done, failed) => { arrive.push((isBroken) => (isBroken ? failed(new Error('broken')) : done())); });
  moves = await import('../src/renderer/src/agent/faceMoves');
  changes = new MutationObserver((records) => { for (const { target } of records) drawn.push({ at: performance.now(), el: target as Element }); });
  changes.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style'] });
});
afterEach(() => {
  changes.disconnect();
  for (const one of made) one.end();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a face', () => {
  it('is a body with eyes of its own for each thing it does, and says it also where nothing may move', () => {
    const poses = LIVES.map((life) => {
      const own = face(life, { moves: false });
      expect(image(own).getAttribute('src')).toBe(`/desk/${faceBody({ face: 'cat', color })}`);
      return `${eyes(own).firstElementChild!.getAttribute('d')} ${stance(own)}`;
    });
    // Who speaks looks at you like one at rest, and who listens like one that asks: these four are told apart by how they move.
    expect(new Set(poses).size).toBe(LIVES.length - 2);
    expect([poses[LIVES.indexOf('idle')], poses[LIVES.indexOf('waiting')]]).toEqual([poses[LIVES.indexOf('speaking')], poses[LIVES.indexOf('listening')]]);
  });

  it('is as large as its place says, in px or as a length of CSS, and only decoration', () => {
    const own = face('idle');
    expect([own.node.style.width, own.node.style.height, image(own).alt, image(own).draggable]).toEqual(['40px', '40px', '', false]);
    own.show(view('idle'), 'var(--list-face)');
    expect(own.node.style.width).toBe('var(--list-face)');
  });

  it('does the new thing at once, and has another body only once that can be drawn', async () => {
    const own = face('idle');
    const [first, path] = [image(own), () => eyes(own).firstElementChild!.getAttribute('d')];
    own.show(view('done', 'owl', other), 40);
    expect([image(own) === first, path()]).toEqual([true, FACE_EYES.cat.looks.happy[1]]);
    own.show(view('waiting', 'bear', other), 40);
    // The one that is late does not come after the newer one.
    arrive[1]();
    await wait(0);
    arrive[0]();
    await wait(0);
    expect([image(own).getAttribute('src'), path(), own.node.querySelectorAll('img, svg').length]).toEqual([`/desk/${faceBody({ face: 'bear', color: other })}`, FACE_EYES.bear.looks.wide[1], 2]);
  });

  it('keeps the body that is there when the next one does not come, asks again, and has a plain one without its first', async () => {
    const own = face('idle');
    image(own).dispatchEvent(new Event('error'));
    expect([image(own).getAttribute('src'), decodeURIComponent(plainFace(color))]).toEqual([plainFace(color), expect.not.stringContaining('ellipse')]);
    own.show(view('idle', 'owl'), 40);
    arrive[0](true);
    await wait(0);
    expect(image(own).getAttribute('src')).toBe(plainFace(color));
    own.show(view('idle', 'owl'), 40);
    arrive[1]();
    await wait(0);
    expect(image(own).getAttribute('src')).toBe(`/desk/${faceBody({ face: 'owl', color })}`);
  });

  it('changes nothing after its end', async () => {
    const own = face('working');
    own.show(view('working', 'owl'), 40);
    own.end();
    watch();
    arrive[0]();
    await wait(5000);
    expect([image(own).getAttribute('src'), drawn.length, vi.getTimerCount()]).toEqual([`/desk/${faceBody({ face: 'cat', color })}`, 0, 0]);
  });
});

describe('the frames', () => {
  it('are the same for all faces, a few after each beat, and between two beats nothing is drawn', async () => {
    const all = (['working', 'thinking', 'waiting', 'speaking'] as const).map((life) => face(life));
    await wait(moves.BEAT_MS);
    watch();
    await wait(moves.BEAT_MS * 12);
    // A frame is asked for at the beat and comes a millisecond later.
    const inBeat = moments().map((at) => (at - 1) % moves.BEAT_MS);
    expect(Math.max(...inBeat)).toBeLessThanOrEqual(moves.FRAME_MS * 8);
    expect(inBeat.every((at) => at % moves.FRAME_MS === 0)).toBe(true);
    // Four faces, and far fewer frames than each on its own would need.
    for (const own of all) expect(drawn.some(({ el }) => own.node.contains(el))).toBe(true);
    expect(moments().length).toBeLessThan(12 * 9);
    const shared = moments().filter((at) => new Set(drawn.filter((one) => one.at === at).map(({ el }) => all.findIndex((own) => own.node.contains(el)))).size > 1);
    expect(shared.length).toBeGreaterThan(5);
  });

  it('let ten faces that do the same stand differently', async () => {
    const all = Array.from({ length: 10 }, () => face('working'));
    await wait(moves.BEAT_MS * 3);
    expect(new Set(all.map(stance)).size).toBeGreaterThan(1);
  });

  it('come a third as often on the desktop', async () => {
    const begin = performance.now();
    face('working', { pace: 3 });
    watch();
    await wait(moves.BEAT_MS * 30);
    expect(moments().length).toBeGreaterThan(5);
    for (const at of moments()) expect((at - begin - 1) % (moves.BEAT_MS * 3)).toBeLessThan(moves.BEAT_MS);
  });
});

describe('what a face does', () => {
  /** Every stance it had in so long. */
  async function seen(own: FaceNode, ms: number) {
    const all: string[] = [];
    for (let at = 0; at < ms; at += moves.FRAME_MS) { all.push(stance(own)); await wait(moves.FRAME_MS); }
    return all;
  }
  const high = (all: string[]) => Math.min(...all.map((one) => Number(/^translate\([^,]+, (-?[\d.]+)%/.exec(one)?.[1] ?? 0)));
  const sides = (all: string[]) => all.map((one) => Number(/translate\((-?[\d.]+)%, -?[\d.]+%\) scaleY/.exec(one)![1]));

  it('reads two lines while it works, the whole time', async () => {
    const own = face('working');
    await wait(moves.BEAT_MS * 3);
    const all = await seen(own, moves.BEAT_MS * 14);
    const eyesAt = sides(all);
    const [left] = FACE_EYES.cat.ways.l;
    expect([Math.min(...eyesAt), Math.max(...eyesAt)]).toEqual([left, -left]);
    // Never still for longer than two beats.
    let [still, longest] = [0, 0];
    all.forEach((one, i) => { still = one === all[i - 1] ? still + 1 : 0; longest = Math.max(longest, still); });
    expect(longest * moves.FRAME_MS).toBeLessThan(moves.BEAT_MS * 2.2);
  });

  it('hops high when it asks, at once and again, and low when it is done', async () => {
    const own = face('working');
    own.show(view('waiting'), 40);
    const first = await seen(own, moves.BEAT_MS);
    expect(high(first)).toBe(-16);
    await wait(moves.BEAT_MS * 2);
    expect(high(await seen(own, moves.BEAT_MS * 8))).toBe(-16);
    own.show(view('done'), 40);
    expect(high(await seen(own, moves.BEAT_MS))).toBe(-8);
  });

  it('blinks at once when it has something else to do, also when it stands as before', async () => {
    const own = face('waiting');
    own.setMoving(false);
    own.setMoving(true);
    own.show(view('idle'), 40);
    const lids: string[] = [];
    for (let i = 0; i < 5; i++) { await wait(moves.FRAME_MS); lids.push(eyes(own).style.transform.match(/scaleY\((.+)\)/)![1]); }
    expect(lids).toContain('0.16');
    expect(lids.at(-1)).toBe('1');
  });

  it('shakes its head once when something failed', async () => {
    const own = face('working');
    own.show(view('worried'), 40);
    const shaken = (all: string[]) => all.some((one) => one.startsWith('translate(-5%'));
    expect([shaken(await seen(own, moves.BEAT_MS)), shaken(await seen(own, moves.BEAT_MS * 20))]).toEqual([true, false]);
  });

  it('lies down to sleep, and then nothing is drawn and no timer runs', async () => {
    const own = face('working');
    own.show(view('asleep'), 40);
    await wait(1000);
    expect(body(own).style.transform).toContain('scale(1.05, 0.92)');
    watch();
    await wait(60_000);
    expect([drawn.length, vi.getTimerCount()]).toEqual([0, 0]);
  });
});

describe('who has nothing to do', () => {
  it('looks about while somebody is there, never all at once, and stops two minutes after the last hand', async () => {
    const all = FACE_IDS.map((id) => face('idle', { id }));
    await wait(1);
    watch();
    await wait(30_000);
    const moved = () => all.filter((own) => drawn.some(({ el }) => own.node.contains(el))).length;
    expect(moved()).toBe(all.length);
    const inFrame = moments().map((at) => new Set(drawn.filter((one) => one.at === at).map(({ el }) => all.findIndex((own) => own.node.contains(el)))).size);
    expect(Math.min(...inFrame)).toBeLessThan(all.length / 2);
    hand('keydown');
    await wait(moves.REST_MS[1] - 1000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await wait(3000);
    expect(new Set(all.map((own) => stance(own))).size).toBe(1);
    watch();
    await wait(600_000);
    expect([drawn.length, vi.getTimerCount()]).toEqual([0, 0]);
    hand();
    await wait(20_000);
    expect(moved()).toBeGreaterThan(0);
  });

  it('does not wake for what others do in the window, but on the desktop, where no hand comes', async () => {
    const stirs = async (pace: 1 | 3) => {
      const [quiet, busy] = [face('idle', { pace }), face('done', { pace })];
      await wait(moves.REST_MS[1] + 5000);
      busy.show(view('worried'), 40);
      watch();
      await wait(moves.REST_MS[3] - 5000);
      const isMoved = drawn.some(({ el }) => quiet.node.contains(el));
      for (const own of [quiet, busy]) own.end();
      return isMoved;
    };
    expect([await stirs(1), await stirs(3)]).toEqual([false, true]);
  });

  it('looks at a pointer that moved just now', async () => {
    const own = face('idle');
    own.node.getBoundingClientRect = () => ({ left: 100, top: 100, width: 40, height: 40 }) as DOMRect;
    const spots = new Set<string>();
    for (let i = 0; i < 80; i++) { hand('pointermove', 120, 600); await wait(moves.BEAT_MS); spots.add(eyes(own).style.transform); }
    // Straight down is where nobody looks without a reason.
    const [, down] = FACE_EYES.cat.ways.d;
    expect([...spots].some((one) => one.startsWith(`translate(0%, ${down}%)`))).toBe(true);
  });
});

describe('nothing runs', () => {
  const still = async () => { watch(); await wait(20_000); return [drawn.length, vi.getTimerCount()]; };

  it('for a face that is out of sight, and it goes on when it is back', async () => {
    const own = face('working', { isSeen: false });
    expect(await still()).toEqual([0, 0]);
    sight.get(own.node)!(true);
    await wait(5000);
    expect(drawn.length).toBeGreaterThan(0);
    sight.get(own.node)!(false);
    expect(await still()).toEqual([0, 0]);
  });

  it('while the window is hidden, and what comes meanwhile is there without a move', async () => {
    const own = face('working');
    await wait(3000);
    tellShown(false);
    own.show(view('asleep'), 40);
    expect(body(own).style.transform).toContain('scale(1.05, 0.92)');
    expect(await still()).toEqual([0, 0]);
    own.show(view('working'), 40);
    tellShown(true);
    await wait(3000);
    expect(drawn.length).toBeGreaterThan(0);
  });

  it('where the system wants less motion or the user wants none, at once, and the pose of what it does stays', async () => {
    const own = face('thinking');
    const pose = stance(face('thinking', { moves: false }));
    await wait(1000);
    isCalm = true;
    tellCalm();
    expect(stance(own)).toBe(pose);
    expect(await still()).toEqual([0, 0]);
    isCalm = false;
    tellCalm();
    await wait(3000);
    expect(drawn.length).toBeGreaterThan(0);
    own.setMoving(false);
    expect(stance(own)).toBe(pose);
    expect(await still()).toEqual([0, 0]);
  });

  it('under a page that covers it', async () => {
    const own = face('working');
    await wait(1000);
    const covered = document.createElement('div');
    covered.setAttribute('inert', '');
    document.body.append(covered);
    covered.append(own.node);
    await wait(1000);
    watch();
    await wait(20_000);
    expect(drawn).toEqual([]);
  });
});
