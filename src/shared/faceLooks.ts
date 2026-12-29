/**
 * What the characters look like: the shapes and moods as `@meowsora/bloub-core` (bloub, MIT, see NOTICE) names them. For the
 * script that makes the pictures and the eyes, and for the one large face that is alive, so that both are the same.
 */
import type { FaceId, FaceMood } from './agentFaces';

export const FACE_SHAPES = {
  owl: 'octopus', cat: 'ghost', bear: 'squircle', robot: 'circle', sprout: 'droplet', hedgehog: 'triangle', frog: 'flower', rabbit: 'cloud',
} as const satisfies Record<FaceId, string>;

/** The eyes of a face, as the engine names its expressions; shut ones are in `SLEEP`. */
export const EYE_LOOKS = { open: 'natural', wide: 'surprise', happy: 'smile', sad: 'concern' } as const;

/** What the large living face does in a mood (one that works is drawn without the engine). `gesture`: once when the mood begins. `view`: at rest it looks straight ahead, not aside as `natural` does; `auto` leaves it to the expression. */
export const MOOD_LOOKS = {
  idle: { state: 'idle', expression: EYE_LOOKS.open, view: 'center' },
  waiting: { state: 'idle', expression: EYE_LOOKS.wide, view: 'auto', gesture: 'hop' },
  done: { state: 'idle', expression: EYE_LOOKS.happy, view: 'auto', gesture: 'hop' },
  worried: { state: 'idle', expression: EYE_LOOKS.sad, view: 'auto', gesture: 'shake' },
  asleep: { state: 'sleep', expression: EYE_LOOKS.open, view: 'center' },
} as const satisfies Record<Exclude<FaceMood, 'working'>, { state: string; expression: string; view: string; gesture?: string }>;

/** How they sleep (faceEngine.ts): seconds of a breath, how low the body lies, and the closed eyes in shares of its radius. */
export const SLEEP = { seconds: 4.4, enter: 0.46, squash: 0.142, breath: 0.059, gap: 0.582, lids: { width: 0.433, height: 0.106, tilt: 0, bend: -0.097, dy: 0.018, oval: 0 } } as const;

/** So large the engine takes every face to be, whatever room it has: it gives a small one larger eyes and shorter hair. */
export const LOOK_PX = 64;
