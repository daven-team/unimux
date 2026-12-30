/**
 * One face as plain DOM, for the window and for the pages of the desktop alike: no React, no styles of its own. It is a picture of
 * the body without eyes, and the eyes as one small drawing over it. What an agent does shows in how it moves.
 *
 * One timer for all faces of a page, and all of them move in the same few frames: what costs is the number of frames that are
 * drawn, not of faces (measured: ten faces with transitions of their own take 35 % of a core, like this about 5). Between two moves
 * nothing is drawn, and where nobody can see a face, or nobody is there, not even the timer runs.
 */
import { faceBody, plainFace, type FaceId, type Life } from '../../../shared/agentFaces';
import { FACE_EYES, type EyeLook, type Way } from '../../../shared/faceEyes.gen';
import { EYE_COLOR } from '../../../shared/facePictures.gen';
import { isWindowShown, onWindowShown } from '../windowShown';

export interface FaceView {
  face: FaceId;
  /** `#rrggbb`; the picture has the nearest tint. */
  color: string;
  life: Life;
}

export interface FaceNode {
  node: HTMLElement;
  /** `size`: a number of px, or a length of CSS. */
  show(view: FaceView, size: number | string): void;
  /** Whether it may move from now on. One that may not stands in the pose of what it does. */
  setMoving(moves: boolean): void;
  /** Its place is gone: it moves no more, and nothing comes into it. */
  end(): void;
}

let folder = '/desk/';
/** The page finds the pictures (`faceBody`) in another folder. */
export const facesIn = (own: string): void => { folder = own; };

// ---- what a face does ----

/** At rest these come one after another; a move is a list of them, one for a frame. In hundredths of the face, degrees, and how it is squeezed. */
interface Pose { x?: number; y?: number; r?: number; sx?: number; sy?: number }
/** Where it looks and how it stands for so many beats, and what it does when that begins. Without `way` it looks ahead. */
interface Step { way?: Way; /** Not all the way there. */ part?: number; stand?: Pose; beats: number; blinks?: true; jump?: readonly Pose[] }

const EYES: Readonly<Record<Life, EyeLook>> = {
  idle: 'open', working: 'open', thinking: 'open', listening: 'wide', speaking: 'open', waiting: 'wide', done: 'happy', worried: 'sad', asleep: 'shut',
};

const LYING: Pose = { sx: 1.05, sy: .92 };
/** How it stands where nothing may move: it still says what it does. */
export const STILL: Readonly<Partial<Record<Life, Pick<Step, 'way' | 'stand'>>>> = { working: { way: 'dr', stand: { r: 4, y: 1.5 } }, thinking: { way: 'ur', stand: { r: 6 } }, asleep: { stand: LYING } };

/** Down first, then up by `high`, and it gives a little when it lands. */
const hop = (high: number): readonly Pose[] => [
  { sx: 1.08, sy: .9 }, { sx: 1.08, sy: .9 }, { y: -high * .7, sx: .95, sy: 1.06 }, { y: -high, sx: .97, sy: 1.04 }, { y: -high * .85 }, { y: -high * .4, sy: 1.03 },
  { sx: 1.07, sy: .92 }, { sx: 1.02, sy: .98 }, {},
];
const SHAKE: readonly Pose[] = [{ x: -4, r: -3 }, { x: -5, r: -4 }, { x: 3, r: 2 }, { x: 5, r: 4 }, { x: -2, r: -2 }, { x: -3, r: -2 }, { x: 1 }, {}];
const NOD: readonly Pose[] = [{ y: 1, sy: .96, sx: 1.03 }, { y: 2, sy: .93, sx: 1.05 }, { sy: .97 }, {}];
const STRETCH: readonly Pose[] = [{ sx: .95, sy: 1.08 }, { sx: .94, sy: 1.1 }, { sx: .97, sy: 1.04 }, {}];

/** Over and over. Who sleeps does nothing, and who has nothing to do has no order in it (`idle`). */
const LOOPS: Readonly<Partial<Record<Life, readonly Step[]>>> = {
  // Two lines read from left to right, the second one lower.
  working: [
    { way: 'l', stand: { r: -5, sy: .97, sx: 1.02 }, beats: 1 }, { stand: { sy: 1.03, sx: .98 }, beats: 1 }, { way: 'r', stand: { r: 5, sy: .97, sx: 1.02 }, beats: 1 },
    { way: 'dl', stand: { r: -4, y: 1.5, sy: 1.02, sx: .99 }, beats: 1, blinks: true }, { way: 'd', stand: { y: 2, sy: .95, sx: 1.03 }, beats: 1 }, { way: 'dr', stand: { r: 4, y: 1.5 }, beats: 2 },
  ],
  thinking: [{ way: 'ul', stand: { r: -6 }, beats: 3 }, { way: 'u', beats: 1, blinks: true }, { way: 'ur', stand: { r: 6 }, beats: 3 }, { way: 'u', beats: 1 }],
  listening: [{ stand: { r: 7, sx: 1.03, sy: 1.03 }, beats: 3 }, { stand: { r: 4 }, beats: 2, blinks: true }, { stand: { r: 7, sx: 1.03, sy: 1.03 }, beats: 3, jump: NOD }],
  speaking: [
    { beats: 1, jump: NOD }, { stand: { r: -3 }, beats: 1, jump: NOD }, { way: 'l', part: .5, stand: { r: -4 }, beats: 1, blinks: true },
    { beats: 1, jump: NOD }, { way: 'r', part: .5, stand: { r: 4 }, beats: 1, jump: NOD }, { stand: { r: 3 }, beats: 1 },
  ],
  waiting: [{ beats: 2, jump: hop(16) }, { stand: { r: -8 }, beats: 3 }, { stand: { r: 8 }, beats: 3, blinks: true }],
  done: [{ beats: 8, jump: hop(8) }, { stand: { r: 5 }, beats: 4 }],
  worried: [{ way: 'dl', part: .6, stand: { sx: 1.03, sy: .97, r: -3 }, beats: 4 }, { way: 'dr', part: .6, stand: { sx: 1.03, sy: .97, r: 3 }, beats: 5, blinks: true }],
};
/** What one that has nothing to do does now and then. */
const SMALL: readonly Omit<Step, 'beats'>[] = [{ stand: { r: 7 } }, { stand: { r: -7 } }, { jump: hop(7) }, { stand: { sx: 1.05, sy: .95 } }, { jump: STRETCH }];
const ASIDE: readonly Way[] = ['l', 'r', 'ul', 'ur', 'dl', 'dr'];
const ROUND: readonly Way[] = ['r', 'dr', 'd', 'dl', 'l', 'ul', 'u', 'ur'];

const BLINK = [.45, .16, .55, 1];
/** The two frames of a move from one pose to the next, as shares of the way. */
const EASE = [.65, 1];

type Spot = readonly [right: number, down: number];
const AHEAD: Spot = [0, 0];
const isSame = (one: Pose, other: Pose): boolean => css(one) === css(other);
const between = (from: number, to: number, share: number): number => from + (to - from) * share;
const css = ({ x = 0, y = 0, r = 0, sx = 1, sy = 1 }: Pose): string =>
  (x || y || r || sx !== 1 || sy !== 1 ? `translate(${x.toFixed(2)}%, ${y.toFixed(2)}%) rotate(${r.toFixed(2)}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})` : 'none');
const poseBetween = (from: Pose, to: Pose, share: number): Pose => ({
  x: between(from.x ?? 0, to.x ?? 0, share), y: between(from.y ?? 0, to.y ?? 0, share), r: between(from.r ?? 0, to.r ?? 0, share),
  sx: between(from.sx ?? 1, to.sx ?? 1, share), sy: between(from.sy ?? 1, to.sy ?? 1, share),
});
const upTo = (count: number): number => Math.floor(Math.random() * count);
const oneOf = <T,>(list: readonly T[]): T => list[upTo(list.length)];

// ---- who moves, and when ----

export const BEAT_MS = 460;
export const FRAME_MS = 42;
/** Who has nothing to do stands still once nobody was there for so long; on the desktop, once nothing happened. */
export const REST_MS = { 1: 120_000, 3: 60_000 } as const;
/** A pointer that moved so long ago is still worth a look. */
const POINTER_MS = 4000;

const all = new Set<Mover>();
const moving = new Set<Mover>();
let beats: ReturnType<typeof setInterval> | undefined;
let beatMs = 0;
let frame: ReturnType<typeof setTimeout> | undefined;
/** Beats until those with nothing to do have their turn: never the same rhythm. */
let quietBeats = 0;
let stirredAt = performance.now();
const pointer = { x: 0, y: 0, at: -Infinity };

const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)');
const isStage = (): boolean => isWindowShown() && calm?.matches !== true;
const isResting = (pace: 1 | 3): boolean => performance.now() - stirredAt >= REST_MS[pace];

/** Starts the beats when somebody has something to do, and ends them when nobody has. */
function run(): void {
  const movers = isStage() ? [...all].filter((one) => one.mayMove && (one.life === 'idle' ? !isResting(one.pace) : LOOPS[one.life] !== undefined)) : [];
  const wanted = movers.length === 0 ? 0 : BEAT_MS * Math.min(...movers.map((one) => one.pace));
  if (wanted === beatMs) return;
  clearInterval(beats);
  beatMs = wanted;
  beats = wanted === 0 ? undefined : setInterval(beat, wanted);
}

function beat(): void {
  const isTurn = quietBeats-- <= 0;
  if (isTurn) quietBeats = oneOf([1, 2, 2, 3]);
  // Nothing is written before the next frame, so what is measured here is measured once.
  const movers = [...all].filter((one) => one.mayMove && !one.node.closest('[inert]'));
  const quiet = movers.filter((one) => one.life === 'idle');
  const chosen = isTurn ? quiet.filter(() => Math.random() < .45) : [];
  if (isTurn && chosen.length === 0 && quiet.length > 0) chosen.push(oneOf(quiet));
  for (const one of movers) {
    if (one.life !== 'idle') one.goOn();
    else if (isResting(one.pace)) one.rest();
    else if (chosen.includes(one)) one.idle();
  }
  run();
}

/** All that began on a beat is drawn in the same frames. */
function draw(): void {
  frame = undefined;
  for (const one of moving) if (!one.drawNext()) moving.delete(one);
  if (moving.size > 0) frame = setTimeout(draw, FRAME_MS);
}

/** Somebody is there, or something happened. */
function stir(): void {
  const wasResting = beatMs === 0;
  stirredAt = performance.now();
  if (wasResting) run();
}

/** What the page shows or may show changed: whoever cannot move now stands in its pose at once. */
function look(): void {
  if (!isStage()) for (const one of all) one.settle();
  run();
}

for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const) {
  window.addEventListener(type, (event) => {
    stir();
    if (type === 'pointermove') Object.assign(pointer, { x: (event as PointerEvent).clientX, y: (event as PointerEvent).clientY, at: stirredAt });
  }, { capture: true, passive: true });
}
onWindowShown(look);
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', look);
calm?.addEventListener?.('change', look);

/** The moving part of a face: `node` stays where it is, `body` moves in it and `eyes` over that. */
class Mover {
  life: Life = 'idle';
  isSeen = typeof IntersectionObserver === 'undefined';
  private face: FaceId | null = null;
  private step = 0;
  /** Beats until the next step. */
  private left = 0;
  // What is drawn, and what comes in the next frames.
  private spot: Spot = AHEAD;
  private pose: Pose = {};
  private spots: Spot[] = [];
  private poses: Pose[] = [];
  private lids: number[] = [];

  constructor(readonly node: HTMLElement, private readonly body: HTMLElement, private readonly eyes: SVGSVGElement, readonly pace: 1 | 3, private moves: boolean) {}

  get mayMove(): boolean { return this.moves && this.isSeen; }

  setMoving(moves: boolean): void {
    this.moves = moves;
    if (!moves) this.settle();
  }

  setSeen(isSeen: boolean): void {
    this.isSeen = isSeen;
    if (!isSeen) this.settle();
    run();
  }

  /** Another face or something else to do. */
  become(face: FaceId, life: Life): void {
    const isOther = this.face !== face;
    [this.face, this.life] = [face, life];
    const [middle, outline] = FACE_EYES[face].looks[EYES[life]];
    this.eyes.firstElementChild!.setAttribute('d', outline);
    this.eyes.style.transformOrigin = `50% ${middle}%`;
    // Those who do the same are not in step from the first moment on.
    const loop = LOOPS[life];
    this.step = loop && (isOther || life === 'working') ? upTo(loop.length) : 0;
    this.left = 0;
    if (isOther || !this.mayMove || !isStage()) { this.settle(); return; }
    // The new eyes come with a blink, also where nothing else moves.
    this.lids = [...BLINK];
    this.begin();
    if (life === 'worried') { this.jump(SHAKE); this.left = 2; } else if (loop) this.goOn(); else this.rest();
  }

  /** The next step of a loop, once the one before had its time. */
  goOn(): void {
    if (--this.left > 0) return;
    const loop = LOOPS[this.life];
    if (loop) this.take(loop[this.step++ % loop.length]);
  }

  /** One small thing of its own. */
  idle(): void {
    const chance = Math.random();
    const blinks = Math.random() < .3 ? true : undefined;
    if (performance.now() - pointer.at < POINTER_MS && chance < .4) this.take({ way: this.toPointer(), blinks, beats: 1 });
    else if (this.spot !== AHEAD) this.take(chance < .45 ? { way: oneOf(ASIDE), beats: 1 } : { beats: 1, blinks: true });
    else if (chance < .6) this.take({ way: oneOf(ASIDE.slice(0, 4)), beats: 1 });
    else this.take(chance < .8 ? { beats: 1, blinks: true } : { beats: 1, ...oneOf(SMALL) });
  }

  /** Back to where it does nothing. */
  rest(): void {
    this.look(AHEAD);
    this.stand(STILL[this.life]?.stand ?? {});
  }

  /** The pose that says what it does without a move. */
  settle(): void {
    const { way, stand = {} } = STILL[this.life] ?? {};
    [this.spots, this.poses, this.lids] = [[], [], []];
    [this.spot, this.pose] = [this.spotOf(way), stand];
    moving.delete(this);
    this.put(1);
    this.body.style.transform = css(stand);
  }

  /** Draws the next frame; false when that was the last one. */
  drawNext(): boolean {
    if (this.spots.length > 0 || this.lids.length > 0) {
      this.spot = this.spots.shift() ?? this.spot;
      this.put(this.lids.shift() ?? 1);
    }
    const pose = this.poses.shift();
    if (pose) {
      this.pose = pose;
      this.body.style.transform = css(pose);
    }
    return this.spots.length + this.lids.length + this.poses.length > 0;
  }

  private take({ way, part, stand = {}, beats: time, blinks, jump }: Step): void {
    this.left = time;
    this.look(this.spotOf(way, part));
    if (jump) this.jump(jump); else this.stand(stand);
    if (blinks) this.lids = [...BLINK];
    this.begin();
  }

  private spotOf(way: Way | undefined, part = 1): Spot {
    if (!way) return AHEAD;
    const [right, down] = FACE_EYES[this.face!].ways[way];
    return [right * part, down * part];
  }

  private look(spot: Spot): void {
    const from = this.spot;
    const [right, down] = this.spots.at(-1) ?? from;
    if (right === spot[0] && down === spot[1]) return;
    this.spots = EASE.map((share) => (share === 1 ? spot : [between(from[0], spot[0], share), between(from[1], spot[1], share)]));
    this.begin();
  }

  private stand(pose: Pose): void {
    if (isSame(this.poses.at(-1) ?? this.pose, pose)) return;
    const from = this.pose;
    this.jump(EASE.map((share) => (share === 1 ? pose : poseBetween(from, pose, share))));
  }

  private jump(poses: readonly Pose[]): void {
    this.poses = [...poses];
    this.begin();
  }

  private begin(): void {
    moving.add(this);
    frame ??= setTimeout(draw, 0);
  }

  private put(lid: number): void {
    this.eyes.style.transform = `translate(${this.spot[0].toFixed(1)}%, ${this.spot[1].toFixed(1)}%) scaleY(${lid})`;
  }

  private toPointer(): Way | undefined {
    const { left, top, width, height } = this.node.getBoundingClientRect();
    const [right, down] = [pointer.x - left - width / 2, pointer.y - top - height / 2];
    if (Math.hypot(right, down) < width * .4) return undefined;
    return ROUND[Math.round(Math.atan2(down, right) / (Math.PI / 4) + 8) % 8];
  }
}

// ---- the elements ----

const FILLS = 'position: absolute; inset: 0; display: block; width: 100%; height: 100%;';

/** `pace`: it moves at its full pace, or on the desktop, all day long, at a third of it. `moves`: the user lets faces move; what the system wants it asks itself. */
export function makeFace({ pace, moves }: { pace: 1 | 3; moves: boolean }): FaceNode {
  const node = document.createElement('span');
  node.style.cssText = 'position: relative; display: block; flex: none;';
  const body = document.createElement('span');
  // Its feet stay where they are.
  body.style.cssText = `${FILLS} transform-origin: 50% 92%;`;
  const eyes = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  eyes.setAttribute('viewBox', '0 0 100 100');
  eyes.style.cssText = `${FILLS} overflow: visible; fill: ${EYE_COLOR};`;
  eyes.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  node.append(body);
  const mover = new Mover(node, body, eyes, pace, moves);
  all.add(mover);
  const watch = mover.isSeen ? undefined : new IntersectionObserver((entries) => mover.setSeen(entries.at(-1)!.isIntersecting));
  watch?.observe(node);

  /** The body it has or waits for, and what is on the page. */
  let src = '';
  let shown: FaceView | null = null;
  let isOver = false;

  function picture(of: string): HTMLImageElement {
    const image = new Image();
    image.style.cssText = FILLS;
    image.alt = '';
    image.decoding = 'sync';
    image.draggable = false;
    image.src = of;
    return image;
  }
  function draw({ face, color, life }: FaceView, image?: HTMLImageElement): void {
    const isNew = shown?.life !== life || shown.face !== face;
    shown = { face, color, life };
    if (image) body.replaceChildren(image, eyes);
    if (!isNew) return;
    mover.become(face, life);
    // Nobody has a hand on the desktop: there it is what happens that wakes the others.
    if (pace === 3) stir();
    run();
  }

  let last: FaceView | null = null;
  return {
    node,
    show(view, size) {
      last = view;
      node.style.width = node.style.height = typeof size === 'number' ? `${size}px` : size;
      const wanted = folder + faceBody(view);
      if (!shown) {
        src = wanted;
        const image = picture(wanted);
        image.onerror = () => { image.onerror = null; image.src = plainFace(view.color); };
        draw(view, image);
        return;
      }
      // The body that is there does the new thing already; another one comes only once it can be drawn, so there is never none.
      draw({ ...shown, life: view.life });
      if (src === wanted) return;
      src = wanted;
      const image = picture(wanted);
      const swap = (): void => { if (!isOver && src === wanted) draw(last!, image); };
      // One that does not come leaves the body that is there; the next view asks for it again.
      void image.decode().then(swap, () => { if (image.naturalWidth > 0) swap(); else if (src === wanted) src = ''; });
    },
    setMoving(next) {
      mover.setMoving(next);
      run();
    },
    end() {
      isOver = true;
      all.delete(mover);
      moving.delete(mover);
      watch?.disconnect();
      run();
    },
  };
}
