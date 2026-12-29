import { statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import manifest from '../resources/faces/manifest.json';
import { FACE_EYES } from '../src/shared/faceEyes.gen';
import { EYE_SPOTS, FACE_CROPS, FACE_PICTURES } from '../src/shared/facePictures.gen';
// @ts-expect-error plain ESM script without types
import { cropOf, pictureNames, problems, readTables } from '../scripts/gen-faces.mjs';

type Box = [number, number, number, number];

describe('the script that draws the faces', () => {
  it('has drawn what the tables say', async () => {
    expect(await problems()).toEqual([]);
    expect(manifest.version).toBe(FACE_PICTURES);
    expect(pictureNames(await readTables())).toHaveLength(80);
  }, 30000);

  it('cuts a square that the body fills, in its middle', () => {
    const body: Box = [0.3, 0.3, 0.7, 0.6];
    const [left, top, side] = cropOf(body);
    expect(side).toBeCloseTo(0.4 / 0.92, 3);
    expect([left + side / 2, top + side / 2].map((at) => Number(at.toFixed(3)))).toEqual([0.5, 0.45]);
  });

  it('gives every face a square inside the drawing of the engine', () => {
    for (const [face, [left, top, side]] of Object.entries(FACE_CROPS)) {
      expect(Math.min(left, top), face).toBeGreaterThanOrEqual(0);
      expect(Math.max(left, top) + side, face).toBeLessThanOrEqual(1);
    }
  });

  it('has every eye inside its body, and lets it look to every side without leaving it', () => {
    for (const [face, { looks, ways }] of Object.entries(FACE_EYES)) {
      for (const [look, [middle, outline]] of Object.entries(looks)) {
        // Every point is told by its way from the one before.
        const [from, steps] = outline.split('M')[1].split('l');
        const numbers = (text: string) => (text.match(/-?(?:\d*\.)?\d+/g) ?? []).map(Number);
        let [x, y] = numbers(from);
        const all = [[x, y]];
        const by = numbers(steps);
        for (let i = 0; i < by.length; i += 2) all.push([x += by[i], y += by[i + 1]]);
        expect(outline.split('M'), `${face} ${look}`).toHaveLength(3);
        for (const at of all.flat()) { expect(at, `${face} ${look}`).toBeGreaterThan(15); expect(at, `${face} ${look}`).toBeLessThan(85); }
        expect(Math.abs(middle - 50), `${face} ${look}`).toBeLessThan(10);
      }
      for (const [one, other] of [['l', 'r'], ['ul', 'ur'], ['dl', 'dr']] as const) expect(Math.abs(ways[one][0] + ways[other][0]), `${face} ${one}`).toBeLessThan(.5);
      // Seen at 20 px: at least a pixel to the side.
      expect(ways.r[0], face).toBeGreaterThan(5);
      expect([ways.u[1] < 0, ways.d[1] > 0], face).toEqual([true, true]);
      expect(EYE_SPOTS[face as keyof typeof EYE_SPOTS].at(-1), face).toBe(ways.r[0]);
    }
    expect(statSync('src/shared/faceEyes.gen.ts').size).toBeLessThan(15 * 1024);
  });
});
