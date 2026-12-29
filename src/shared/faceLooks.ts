/**
 * What the characters look like: the shapes and moods as `@meowsora/bloub-core` (bloub, MIT, see NOTICE) names them. For the
 * script that makes the pictures and for the one large face that is alive, so that both are the same.
 */
import type { FaceId, FaceMood } from './agentFaces';

export const FACE_SHAPES = {
  owl: 'octopus', cat: 'ghost', bear: 'squircle', robot: 'circle', sprout: 'droplet', hedgehog: 'triangle', frog: 'flower', rabbit: 'cloud',
} as const satisfies Record<FaceId, string>;

/** `gesture`: what a living face does once when the mood begins. */
export const MOOD_LOOKS = {
  idle: { state: 'idle', expression: 'natural' },
  working: { state: 'work', expression: 'natural' },
  waiting: { state: 'idle', expression: 'surprise', gesture: 'hop' },
  done: { state: 'idle', expression: 'smile', gesture: 'hop' },
  worried: { state: 'idle', expression: 'concern', gesture: 'shake' },
  asleep: { state: 'sleep', expression: 'natural' },
} as const satisfies Record<FaceMood, { state: string; expression: string; gesture?: string }>;

/** So large the engine takes every face to be, whatever room it has: it gives a small one larger eyes and shorter hair. */
export const LOOK_PX = 64;
