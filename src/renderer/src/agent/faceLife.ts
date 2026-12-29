/**
 * The face that is alive: when the engine draws, and when it stands still. It moves for one round after something happened (it
 * came, its mood changed, the pointer is on it, the window is back) and then stands still, so a window at rest costs nothing.
 */
import type { AvatarOptions, MountedAvatar } from '@meowsora/bloub-core/player';
import { FACE_COLORS, nearestTint, type FaceId, type FaceMood } from '../../../shared/agentFaces';
import { FACE_SHAPES, LOOK_PX, MOOD_LOOKS } from '../../../shared/faceLooks';
import { FACE_CROPS } from '../../../shared/facePictures.gen';
import { isWindowShown, onWindowShown } from '../windowShown';

export interface LiveLook {
  face: FaceId;
  color: string;
  mood: FaceMood;
  /** Large enough to look at the pointer and to have its fur combed by it. */
  isLarge: boolean;
}

export interface LiveFaceControl {
  show(look: LiveLook): void;
  setNear(isNear: boolean): void;
  end(): void;
}

/** First the picture and the view around it: the engine starts once nothing else is to do. */
const START_MS = 300;
/** The first start holds the page for up to half a second: not while somebody types. */
const QUIET_MS = 1500;
/** One turn of what the engine does in a state. */
const ROUND_MS = { idle: 7600, work: 3200, sleep: 4400 } as const;
/** Between two rounds of one that works. */
const BREATHER_MS = 8800;
/** The last avatar is kept this long after its place is gone: with it the next one is there in a few milliseconds, without it the shaders are made anew. */
const KEEP_MS = 120_000;

/** Its `mountAvatar` is undefined on the desktop pages (desk/noFaceEngine.ts). */
type Engine = typeof import('../../../shared/faceEngine');
let engine: Promise<Engine> | null = null;
/** No WebGL 2 here, or none that is drawn by a graphics card: the pictures stay, and nobody asks again. */
let isUnavailable = false;
let isCardKnown = false;

let lastKeyAt = -Infinity;
window.addEventListener('keydown', () => { lastKeyAt = performance.now(); }, true);

/** A processor that has to do the work of the card (remote desktop, a virtual machine, graphics switched off) is too slow for fur. */
function hasCard(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return !/basic render|swiftshader|llvmpipe/i.test(name);
}

function loadEngine(): Promise<Engine> {
  engine ??= import('../../../shared/faceEngine').catch((error: unknown) => {
    engine = null;
    throw error;
  });
  return engine;
}

let kept: MountedAvatar | null = null;
let keepTimer: ReturnType<typeof setTimeout> | undefined;

function keep(avatar: MountedAvatar | null): void {
  clearTimeout(keepTimer);
  kept?.destroy();
  kept = avatar;
  if (avatar) keepTimer = setTimeout(() => keep(null), KEEP_MS);
}

/** What the engine hears of a pointer. */
const POINTER = ['pointerenter', 'pointermove', 'pointerdown', 'pointerup', 'pointerleave', 'pointercancel'] as const;

const percent = (share: number): string => `${Math.round(share * 10000) / 100}%`;

/** Brings a face to life in `stage`, which lies over its picture. `onLive`: whether it is drawn; until then, and whenever it is not, the picture shows. */
export function startLiveFace(stage: HTMLElement, first: LiveLook, onLive: (isLive: boolean) => void): LiveFaceControl {
  let look = first;
  let avatar: MountedAvatar | null = null;
  let stateOf: Engine['stateOf'];
  /** It did not begin yet: no engine was asked for. */
  let isDue = !isUnavailable;
  let isPaused = false;
  let isNear = false;
  let isOver = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const options = (): AvatarOptions => {
    const { state, expression, view } = MOOD_LOOKS[look.mood];
    return { shape: FACE_SHAPES[look.face], color: FACE_COLORS[nearestTint(look.color) - 1] as `#${string}`, material: { type: 'plush', brush: look.isLarge }, state: stateOf(state), expression, view, size: LOOK_PX, follow: look.isLarge, paused: isPaused, onRenderStatus };
  };

  function place(): void {
    const [left, top, side] = FACE_CROPS[look.face];
    stage.style.setProperty('--live-left', percent(-left / side));
    stage.style.setProperty('--live-top', percent(-top / side));
    stage.style.setProperty('--live-side', percent(1 / side));
  }

  function onRenderStatus(status: 'ready' | 'lost' | 'unavailable' | 'error'): void {
    if (isOver) return;
    onLive(status === 'ready');
    // It comes back by itself only from `lost`.
    if (status === 'ready' || status === 'lost') return;
    isUnavailable ||= status === 'unavailable';
    drop();
  }

  function drop(): void {
    clearTimeout(timer);
    const own = avatar;
    avatar = null;
    own?.canvas.remove();
    own?.destroy();
  }

  /** Held where it is it might stand there with its eyes half shut; from its beginning it looks like its picture. */
  function pause(): void {
    isPaused = true;
    avatar?.update(options());
    avatar?.replay();
  }

  /** One round from now on. */
  function play(): void {
    clearTimeout(timer);
    if (!avatar) return;
    isPaused = !isWindowShown();
    avatar.update(options());
    if (!isPaused) timer = setTimeout(rest, ROUND_MS[MOOD_LOOKS[look.mood].state]);
  }

  function rest(): void {
    if (isNear) { play(); return; }
    pause();
    if (look.mood === 'working') timer = setTimeout(play, BREATHER_MS);
  }

  async function start(): Promise<void> {
    const loaded = await loadEngine();
    if (isOver || !loaded.mountAvatar) return;
    ({ stateOf } = loaded);
    if (!isCardKnown) [isCardKnown, isUnavailable] = [true, !hasCard()];
    if (isUnavailable) return;
    const canvas = document.createElement('canvas');
    stage.append(canvas);
    place();
    isPaused = !isWindowShown();
    try { avatar = loaded.mountAvatar(canvas, options()); } catch (error) { canvas.remove(); throw error; }
    // What it had goes to this one: the engine shares its shaders among the avatars there are.
    keep(null);
    play();
  }

  function startWhenQuiet(): void {
    const wait = kept ? 0 : lastKeyAt + QUIET_MS - performance.now();
    if (wait > 0) { timer = setTimeout(startWhenQuiet, wait); return; }
    const idle = window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 0));
    idle(() => {
      if (isOver || !isDue || !isWindowShown()) return;
      isDue = false;
      start().catch((error: unknown) => console.warn('the living face did not start', error));
    });
  }

  function comeSoon(): void {
    clearTimeout(timer);
    timer = setTimeout(startWhenQuiet, START_MS);
  }

  if (isDue) comeSoon();
  const offShown = onWindowShown((isShown) => {
    if (isShown) { if (isDue) comeSoon(); else play(); return; }
    clearTimeout(timer);
    pause();
  });

  // The canvas is larger than the face and would take clicks from what lies beside it, so it takes none: the stage, as large as
  // the face, passes on what the pointer does there.
  const ears = new AbortController();
  for (const type of POINTER) {
    stage.addEventListener(type, (event) => {
      const { clientX, clientY, pointerId, pointerType, isPrimary, buttons } = event;
      if (event.target === stage) avatar?.canvas.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId, pointerType, isPrimary, buttons }));
    }, { signal: ears.signal });
  }

  return {
    show(next) {
      const hasNewMood = next.mood !== look.mood;
      look = next;
      if (!avatar) return;
      place();
      play();
      const means = MOOD_LOOKS[look.mood];
      if (hasNewMood && 'gesture' in means) avatar.play(means.gesture);
    },
    setNear(next) {
      isNear = next;
      if (isNear && isPaused) play();
    },
    end() {
      isOver = true;
      clearTimeout(timer);
      offShown();
      ears.abort();
      if (!avatar) return;
      pause();
      avatar.canvas.remove();
      keep(avatar);
      avatar = null;
    },
  };
}
