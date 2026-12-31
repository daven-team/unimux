// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const uiBase = '../src/renderer/src/ui/';
let ui: any; let geo: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32' });
  ui = await import(/* @vite-ignore */ `${uiBase}index`);
  geo = await import(/* @vite-ignore */ `${uiBase}ringGeometry`);
  h = (await import('react')).createElement;
});

describe('Meter and Ring', () => {
  it('picks the tone from the remaining percent', () => {
    expect([30, 29.9, 10, 9.9, null].map(geo.autoTone)).toEqual(['neutral', 'warning', 'warning', 'danger', 'neutral']);
  });
  it('has the edges of both rings on whole pixels', () => {
    const edges = (size: number, stroke: number, air = 0) => [size / 2 - air - stroke, size / 2 - air];
    const two = [0, geo.TWO_RINGS_STROKE + geo.TWO_RINGS_AIR].map((air) => edges(geo.RING_SIZE, geo.TWO_RINGS_STROKE, air));
    expect([edges(geo.RING_SIZE, geo.RING_STROKE), ...two, edges(geo.USED_RING_SIZE, geo.USED_RING_STROKE, 1)]).toEqual([[14, 18], [15, 18], [11, 14], [5, 8]]);
  });
  /** What is drawn: the radius and the stroke of the track, and how much of the circle the arc takes with its two round ends. */
  const drawn = (el: Element) => {
    const track = el.querySelector('.ui-ring__track')!; const arc = el.querySelector('.ui-ring__arc');
    const r = Number(track.getAttribute('r')); const stroke = Number(track.getAttribute('stroke-width'));
    const [dash, around] = (arc?.getAttribute('stroke-dasharray') ?? '').split(' ').map(Number);
    return { r, stroke, around: 2 * Math.PI * r, arc: !arc ? 0 : around === undefined ? 'full' as const : dash + stroke };
  };
  it('draws one arc of what is left: a nearly full one keeps 3 px of its track, and full, empty and not known differ', async () => {
    const values = [100, 98, 50, 5, 0, null, 140, -3];
    const { container } = await mount(h('div', null, values.map((left, i) => h(ui.Ring, { key: i, left, tone: 'provider', label: String(left) }))));
    const rings = [...container.querySelectorAll('.ui-ring')];
    const [full, nearly, half, low, empty, unknown, over, under] = rings.map(drawn);
    for (const ring of rings.map(drawn)) expect([ring.r, ring.stroke]).toEqual([16, 4]);
    expect([full.arc, over.arc, empty.arc, under.arc, unknown.arc]).toEqual(['full', 'full', 0, 0, 0]);
    expect(nearly.around - (nearly.arc as number)).toBeCloseTo(3, 6);
    expect((half.arc as number) / half.around).toBeCloseTo(0.5, 6);
    expect((low.arc as number) / low.around).toBeCloseTo(0.05, 6);
    expect(rings.map((el) => el.querySelector('.ui-ring__track')!.classList.contains('is-empty'))).toEqual([false, false, false, false, true, false, false, true]);
    // The ends are inside the length: the drawing begins at 12 o'clock.
    expect(rings[2].querySelector('.ui-ring__arc')!.getAttribute('stroke-dashoffset')).toBe('-2');
  });
  it('draws a second ring inside with a number and a colour of its own', async () => {
    const { container } = await mount(h('div', null, h(ui.Ring, { left: 76, tone: 'provider', inner: { left: 5, tone: 'danger' }, label: 'a' }), h(ui.Ring, { left: 0, tone: 'danger', inner: { left: null, tone: 'provider' }, label: 'b' })));
    const circles = [...container.querySelectorAll('.ui-ring')].map((ring) => [...ring.querySelectorAll('g')].map((g) => [g.getAttribute('class'), Number(g.querySelector('.ui-ring__track')!.getAttribute('r')), !!g.querySelector('.ui-ring__arc'), !!g.querySelector('.is-empty')]));
    expect(circles).toEqual([[[null, 16.5, true, false], ['ui-ring--danger', 12.5, true, false]], [[null, 16.5, false, true], ['ui-ring--provider', 12.5, false, false]]]);
    expect(container.querySelector('.ui-ring')!.classList.contains('ui-ring--provider')).toBe(true);
  });
  it('draws one arc of what is used, clamped, and leaves the words to its button', async () => {
    const { container } = await mount(h('div', null, [50, 140, 0, Number.NaN].map((used, i) => h(ui.UsedRing, { key: i, used }))));
    const rings = [...container.querySelectorAll('.ui-ring--used')];
    const [half, full, none, odd] = rings.map(drawn);
    expect([half.r, half.stroke, (half.arc as number) / half.around, full.arc, none.arc, odd.arc]).toEqual([6.5, 3, expect.closeTo(0.5, 6), 'full', 0, 0]);
    expect(rings.map((el) => el.getAttribute('aria-hidden'))).toEqual(Array(4).fill('true'));
  });
  it('labels both for assistive technology', async () => {
    const { container } = await mount(h('div', null, h(ui.Meter, { value: 75, tone: 'auto', label: '5h' }), h(ui.Ring, { left: 20, tone: 'warning', label: 'Codex: 20 % zostało' })));
    const meter = container.querySelector('[role="meter"]')!;
    expect([meter.getAttribute('aria-valuenow'), meter.className.includes('ui-meter--warning')]).toEqual(['75', true]);
    expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Codex: 20 % zostało');
    expect(await axeViolations(container)).toEqual([]);
  });
});
