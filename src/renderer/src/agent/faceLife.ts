/**
 * The large face with fur that moves: when the engine draws, and when the drawing of all the others (faceMoves.ts) has its place.
 * The engine draws for one round after something happened (the face came, its mood changed, the pointer is on it, the window is
 * back). It is dear, so the rest of the time the drawing goes on in its place.
 */
import type { AvatarOptions, MountedAvatar } from '@meowsora/bloub-core/player';
import { FACE_COLORS, nearestTint, type FaceId, type Life } from '../../../shared/agentFaces';
import { FACE_SHAPES, LOOK_PX, MOOD_LOOKS } from '../../../shared/faceLooks';
import { FACE_CROPS } from '../../../shared/facePictures.gen';
import { isWindowShown, onWindowShown } from '../windowShown';

export interface LiveLook {
  face: FaceId;
  color: string;
  life: Life;
}

/** The engine has its own way for the moods; who works or takes part in a conversation is drawn. */
const meansOf = (life: Life): (typeof MOOD_LOOKS)[keyof typeof MOOD_LOOKS] | undefined => (life in MOOD_LOOKS ? MOOD_LOOKS[life as keyof typeof MOOD_LOOKS] : undefined);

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
const ROUND_MS = { idle: 7600, sleep: 4400 } as const;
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

/** Brings a face to life in `stage`, which lies over its drawing. `onLive`: whether the engine draws it; until then, and whenever it does not, the drawing shows. */
export function startLiveFace(stage: HTMLElement, first: LiveLook, onLive: (isLive: boolean) => void): LiveFaceControl {
  let look = first;
  let avatar: MountedAvatar | null = null;
  let stateOf: Engine['stateOf'];
  /** It did not begin yet: no engine was asked for. */
  let isDue = !isUnavailable;
  let isPaused = false;
  /** The card has all it needs, so it can be shown. */
  let isDrawn = false;
  let isNear = false;
  let isOver = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const options = (): AvatarOptions => {
    const { state, expression, view } = meansOf(look.life) ?? MOOD_LOOKS.idle;
    return { shape: FACE_SHAPES[look.face], color: FACE_COLORS[nearestTint(look.color) - 1] as `#${string}`, material: { type: 'plush', brush: true }, state: stateOf(state), expression, view, size: LOOK_PX, follow: true, paused: isPaused, onRenderStatus };
  };

  function place(): void {
    const [left, top, side] = FACE_CROPS[look.face];
    stage.style.setProperty('--live-left', percent(-left / side));
    stage.style.setProperty('--live-top', percent(-top / side));
    stage.style.setProperty('--live-side', percent(1 / side));
  }

  const tell = (): void => onLive(isDrawn && !isPaused);

  function onRenderStatus(status: 'ready' | 'lost' | 'unavailable' | 'error'): void {
    if (isOver) return;
    isDrawn = status === 'ready';
    tell();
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

  /** The drawing goes on from here. The engine starts again from its beginning, where it stands like that one does at rest. */
  function pause(): void {
    isPaused = true;
    avatar?.update(options());
    avatar?.replay();
    tell();
  }

  /** One round from now on. */
  function play(): void {
    clearTimeout(timer);
    if (!avatar) return;
    const means = meansOf(look.life);
    if (!means || !isWindowShown()) { pause(); return; }
    isPaused = false;
    avatar.update(options());
    tell();
    timer = setTimeout(() => (isNear ? play() : pause()), ROUND_MS[means.state]);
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
      const isOther = next.life !== look.life;
      look = next;
      if (!avatar) return;
      place();
      play();
      const means = meansOf(look.life);
      if (isOther && means && 'gesture' in means) avatar.play(means.gesture);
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
