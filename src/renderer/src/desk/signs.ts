/**
 * The small signs beside a face: what an agent does, drawn as in ui/icons/registry.ts, which is too large for these pages
 * (test/desk-signs.test.ts keeps both alike). How it stands is one of the marks of stateMarks.ts.
 */
import type { DeskSign, Doing } from '../../../shared/desk';
import type { MarkKind } from '../../../shared/stateMarks';

/** `line`: how thick it is drawn, in px of the box; 1.5 of 16 without. */
export const DOINGS: Readonly<Record<Doing, { box: number; line?: number; d: readonly string[] }>> = {
  // Points of 1.5 px are lost at 100 %.
  think: { box: 16, line: 2.4, d: ['M3.5 8h.01M8 8h.01M12.5 8h.01'] },
  read: { box: 16, d: ['M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8z', 'M6.2 8a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0'] },
  write: { box: 16, d: ['M10.5 2.5l3 3L6 13H3v-3z'] },
  run: { box: 24, d: ['m4 17 6-6-6-6', 'M12 19h8'] },
  web: { box: 16, d: ['M2.5 7a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0', 'M10.5 10.5L14 14'] },
};

/** The mark of a sign that is a state; null: it is something the agent does. */
export const stateOf = (sign: DeskSign): MarkKind | null => (sign in DOINGS ? null : sign as Exclude<DeskSign, Doing>);
