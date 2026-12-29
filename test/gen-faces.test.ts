import { describe, expect, it } from 'vitest';
import manifest from '../resources/faces/manifest.json';
import { FACE_CROPS, FACE_PICTURES } from '../src/shared/facePictures.gen';
// @ts-expect-error plain ESM script without types
import { cropOf, pictureNames, problems, readTables } from '../scripts/gen-faces.mjs';

type Box = [number, number, number, number];

describe('the script that draws the faces', () => {
  it('has drawn what the tables say', async () => {
    expect(await problems()).toEqual([]);
    expect(manifest.version).toBe(FACE_PICTURES);
    expect(pictureNames(await readTables())).toHaveLength(480);
  }, 30000);

  it('cuts one square for all moods, which the face at rest fills', () => {
    const rest: Box = [0.3, 0.3, 0.7, 0.6];
    const [left, top, side] = cropOf([rest]);
    expect(side).toBeCloseTo(0.4 / 0.92, 3);
    expect([left + side / 2, top + side / 2].map((at) => Number(at.toFixed(3)))).toEqual([0.5, 0.45]);
  });

  it('moves or grows the square rather than cut a mood that needs more room', () => {
    const boxes: Box[] = [[0.3, 0.3, 0.7, 0.7], [0.3, 0.1, 0.75, 0.7], [0.2, 0.35, 0.7, 0.7]];
    const [left, top, side] = cropOf(boxes);
    for (const [l, t, r, b] of boxes) {
      expect(Math.min(l - left, t - top)).toBeGreaterThan(-0.001);
      expect(Math.min(left + side - r, top + side - b)).toBeGreaterThan(-0.001);
    }
  });

  it('gives every face a square inside the drawing of the engine', () => {
    for (const [face, [left, top, side]] of Object.entries(FACE_CROPS)) {
      expect(Math.min(left, top), face).toBeGreaterThanOrEqual(0);
      expect(Math.max(left, top) + side, face).toBeLessThanOrEqual(1);
    }
  });
});
