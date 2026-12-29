/** Whose faces look out from behind the logo at the start: of the agents that were used last. The window writes them down, the bridge reads them before anything of the app is there. */
import type { FaceId } from '../../../shared/agentFaces';
import { EYE_SPOTS } from '../../../shared/facePictures.gen';

/** A character and the number of its tint. */
export type Guest = readonly [face: FaceId, tint: number];

const KEY = 'opening.faces';
export const SEATS = 4;
const TINTS = 10;
/** Before anybody was used, and for the seats that are left. */
const OURS: readonly Guest[] = [['hedgehog', 9], ['owl', 4], ['cat', 2], ['sprout', 6]];

const isGuest = (value: unknown): value is Guest =>
  Array.isArray(value) && Object.hasOwn(EYE_SPOTS, value[0] as string) && Number.isInteger(value[1]) && value[1] >= 1 && value[1] <= TINTS;

export function guests(): readonly Guest[] {
  let own: Guest[] = [];
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(kept)) own = kept.filter(isGuest).slice(0, SEATS);
  } catch { /* ours come */ }
  return [...own, ...OURS.filter(([face]) => !own.some(([other]) => other === face))].slice(0, SEATS);
}

export function keepGuests(own: readonly Guest[]): void {
  const next = JSON.stringify(own.slice(0, SEATS));
  try { if (localStorage.getItem(KEY) !== next) localStorage.setItem(KEY, next); } catch { /* ours come */ }
}
