import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ThemeName } from '../src/shared/appearance';
import { readCaptionPointer } from '../src/shared/caption';
import { themeColors } from '../src/renderer/src/theme/themeColors';
// @ts-expect-error plain JS script without types
import { diffForeground, hexRgb, readPng } from '../scripts/caption-lib.mjs';
// @ts-expect-error plain JS script without types
import { contrastRatio } from '../scripts/tokens-lib.mjs';
// The painter lives with the renderer (DOM types); loaded by path like the other renderer modules the tests use.
const paintPath = '../src/renderer/src/captionPaint';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { captionHitRects, captionLayout, easeOut, fadeTo, fadeValue, HOVER_FADE_MS, paintCaption } = (await import(paintPath)) as Record<string, any>;
type CaptionButton = 'min' | 'max' | 'close';

// The 1.1.4 references (scripts/capture-caption-reference.mjs): WM_NCHITTEST along rows of the caption, from the right edge.
const manifest = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'caption', 'manifest.json'), 'utf8')) as {
  scales: Record<string, { hitMap: Record<string, number[]>; client: [number, number] }>;
};
const HT: Record<CaptionButton, number> = { min: 8, max: 9, close: 20 };

describe('caption layout (W1)', () => {
  for (const [percent, { hitMap, client }] of Object.entries(manifest.scales)) {
    it(`hit areas match the 1.1.4 map at ${percent} percent`, () => {
      const scale = Number(percent) / 100;
      const clientWidth = client[0]; // the reference window's client width
      const rects = captionHitRects(captionLayout({ scale, clientWidth, maximized: false }));
      let checked = 0;
      for (const [row, codes] of Object.entries(hitMap)) {
        const y = Number(row);
        codes.forEach((code, i) => {
          const x = clientWidth - (i + 1);
          const inside = (Object.keys(rects) as CaptionButton[]).find((b) => {
            const r = rects[b];
            return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
          });
          const native = (Object.keys(HT) as CaptionButton[]).find((b) => HT[b] === code);
          expect(inside ?? null, `${percent}% x=${x} y=${y} code=${code}`).toBe(native ?? null);
          checked++;
        });
      }
      expect(checked).toBeGreaterThan(400);
    });
  }

  it('lays the container out like Electron: 137 DIP at the right edge, 1 DIP down unless maximized', () => {
    const l = captionLayout({ scale: 1, clientWidth: 1100, maximized: false });
    expect([l.left, l.top, l.right, l.bottom, l.heightDip]).toEqual([963, 1, 1100, 36, 35]);
    const m = captionLayout({ scale: 1, clientWidth: 1100, maximized: true });
    expect([m.left, m.top, m.bottom, m.heightDip]).toEqual([963, 0, 36, 36]);
    const r = captionHitRects(m);
    expect(r.close).toEqual({ x: 1054, y: 0, width: 46, height: 36 });
    const s = captionLayout({ scale: 1.5, clientWidth: 1649, maximized: false });
    expect([s.left, s.top, s.right, s.bottom]).toEqual([1445, 2, 1649, 54]);
  });
});

const { background: BACKGROUND, symbol: SYMBOL } = themeColors('dark').caption;

describe('caption painting (W1)', () => {
  /** Records the fills (enough to check colours and that nothing is drawn outside the container). */
  const recorder = () => {
    const fills: { style: string; x: number; y: number; w: number; h: number }[] = [];
    const ctx = {
      fills,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      fillRect(x: number, y: number, w: number, h: number) { fills.push({ style: String(ctx.fillStyle), x, y, w, h }); },
      beginPath() {},
      rect() {},
      roundRect() {},
      stroke() {},
      clip() {},
    };
    return ctx;
  };
  const paint = (state: { hover?: Partial<Record<CaptionButton, number>>; pressed?: CaptionButton; maximized?: boolean }, line?: number, theme: ThemeName = 'dark') => {
    const layout = captionLayout({ scale: 1, clientWidth: 1100, maximized: !!state.maximized });
    const ctx = recorder();
    paintCaption(ctx, layout, { hover: {}, pressed: null, maximized: false, ...state }, { originX: 0, originY: 0, width: 1100, height: 40, windows11: true, look: themeColors(theme).caption, line });
    return ctx.fills;
  };

  it('fills the container with the overlay colour and the glyphs with the symbol colour', () => {
    const fills = paint({});
    expect(fills[0]).toEqual({ style: BACKGROUND, x: 963, y: 1, w: 137, h: 35 });
    expect(fills.some((f) => f.style === SYMBOL)).toBe(true);
    for (const f of fills) expect(f.x).toBeGreaterThanOrEqual(963);
  });

  it('lies on the colour of the window, the one value of the title bar', () => {
    for (const [theme, ground] of [['dark', '#121212'], ['light', '#f7f7f7']] as const) {
      const { windowBg, caption } = themeColors(theme);
      expect([windowBg, caption.background], theme).toEqual([ground, ground]);
    }
  });

  it('leaves the bottom line of the title bar to the page, except under a hover fill', () => {
    expect(paint({}, 1)[0]).toEqual({ style: BACKGROUND, x: 963, y: 1, w: 137, h: 34 });
    expect(paint({ hover: { close: 1 } }, 1).some((f) => f.x === 1055 && f.y === 1 && f.h === 35)).toBe(true);
  });

  it('shows the buttons on both grounds, at rest and under the pointer', () => {
    for (const theme of ['dark', 'light'] as const) {
      const { background, symbol } = themeColors(theme).caption;
      expect(contrastRatio(symbol, background), theme).toBeGreaterThanOrEqual(4.5);
      expect([paint({}, undefined, theme)[0].style, paint({}, undefined, theme).at(-1)!.style]).toEqual([background, symbol]);
    }
    const shade = (state: object) => paint(state, undefined, 'light').find((f) => f.w === 45 && f.h === 35)!.style;
    expect(shade({ hover: { max: 1 } })).toBe(`rgba(0, 0, 0, ${Math.round(0x1a * 1.3) / 255})`);
    expect(shade({ pressed: 'min' })).toBe(`rgba(0, 0, 0, ${Math.round(0x33 * 1.3) / 255})`);
    // The close button is the same in both, and its cross goes from the grey of the theme to white.
    const close = paint({ hover: { close: 1 } }, undefined, 'light');
    expect([close.some((f) => f.style === 'rgba(232, 17, 35, 1)'), close.at(-1)!.style]).toEqual([true, '#ffffff']);
    expect(paint({ hover: { close: 0.5 } }, undefined, 'light').at(-1)!.style).toBe('rgb(174, 174, 174)');
  });

  it('paints the close hover red with a white cross, the other buttons a light fill', () => {
    const close = paint({ hover: { close: 1 } });
    expect(close.some((f) => f.style === 'rgba(232, 17, 35, 1)' && f.x === 1055 && f.w === 45)).toBe(true);
    expect(close.some((f) => f.style === '#ffffff')).toBe(true);
    const max = paint({ hover: { max: 1 } });
    expect(max.some((f) => f.style.startsWith('rgba(255, 255, 255,') && f.x === 1009 && f.w === 45)).toBe(true);
    const pressed = paint({ pressed: 'min' });
    expect(pressed.some((f) => f.style === `rgba(255, 255, 255, ${Math.round(0x33 * 1.3) / 255})` && f.x === 963 && f.w === 45)).toBe(true);
  });
});

describe('caption hover fade (W1)', () => {
  it('fades in and out in 150 ms, eased out, from wherever it is', () => {
    const f = fadeTo(undefined, 1, 0);
    expect(f.duration).toBe(HOVER_FADE_MS);
    expect(fadeValue(f, 0)).toBe(0);
    expect(fadeValue(f, 75)).toBeCloseTo(easeOut(0.5));
    expect(fadeValue(f, 150)).toBe(1);
    const back = fadeTo(f, 0, 75);
    expect(back.from).toBeCloseTo(0.75);
    expect(back.duration).toBeCloseTo(HOVER_FADE_MS * 0.75);
    expect(fadeValue(back, 75 + back.duration)).toBe(0);
  });

  it('reads the pointer reports of the native side defensively', () => {
    expect(readCaptionPointer({ hover: 'max', pressed: null })).toEqual({ hover: 'max', pressed: null });
    expect(readCaptionPointer({ hover: 'evil', pressed: 'close' })).toEqual({ hover: null, pressed: 'close' });
    expect(readCaptionPointer(null)).toEqual({ hover: null, pressed: null });
  });
});

describe('foreground comparison of verify-caption (1.3.0)', () => {
  const REF_BG = [0x0d, 0x0d, 0x0d];
  const OUR_BG: number[] = hexRgb(BACKGROUND);
  const GLYPH = 0x8a;
  const isRed = (d: Buffer, i: number) => d[i] - d[i + 1] > 100;
  /** The reference as 1.3.0 paints it: grey pixels are the glyph colour blended over the new background, the rest is opaque. */
  const onOurBackground = (ref: { width: number; height: number; data: Buffer }) => {
    const data = Buffer.from(ref.data);
    for (let i = 0; i < data.length; i += 4) {
      const v = data[i];
      if (v !== data[i + 1] || v !== data[i + 2] || v > GLYPH) continue;
      const coverage = Math.max(0, v - REF_BG[0]) / (GLYPH - REF_BG[0]);
      for (let k = 0; k < 3; k++) data[i + k] = Math.round(OUR_BG[k] + (GLYPH - OUR_BG[k]) * coverage);
    }
    return { ...ref, data };
  };

  for (const percent of [100, 125, 150, 200]) {
    it(`accepts the hovered close button on the new background at ${percent} percent, not a missing fill`, () => {
      const ref = readPng(join(__dirname, 'fixtures', 'caption', String(percent), 'hover-close.png'));
      const ours = onOurBackground(ref);
      expect(diffForeground(ours, ref, OUR_BG, REF_BG).ratio).toBeLessThanOrEqual(0.02);
      const unfilled = { ...ours, data: Buffer.from(ours.data) };
      for (let i = 0; i < unfilled.data.length; i += 4) if (isRed(unfilled.data, i)) for (let k = 0; k < 3; k++) unfilled.data[i + k] = OUR_BG[k];
      expect(diffForeground(unfilled, ref, OUR_BG, REF_BG).ratio).toBeGreaterThan(0.02);
    });
  }
});
