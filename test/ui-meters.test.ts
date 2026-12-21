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
  it('draws the arcs of the windows and the pace tick', () => {
    const a = geo.ringArcs({ outer: 62, inner: 35, size: 34, pace: 50 });
    expect(a.outer.r).toBe(15);
    expect(a.inner.r).toBe(10.5);
    expect(a.outer.dash).toBeCloseTo(2 * Math.PI * 15 * 0.62, 6);
    expect(a.paceAngle).toBe(180);
    expect(geo.ringArcs({ outer: 140, size: 34 }).outer.dash).toBeCloseTo(2 * Math.PI * 15, 6);
    expect(geo.ringArcs({ outer: null, size: 34 }).outer).toBeNull();
  });
  it('labels both for assistive technology', async () => {
    const { container } = await mount(h('div', null, h(ui.Meter, { value: 75, tone: 'auto', label: '5h' }), h(ui.Ring, { outer: 20, inner: 50, tone: 'warning', provider: 'codex', label: 'Codex: 20 % zostało' })));
    const meter = container.querySelector('[role="meter"]')!;
    expect([meter.getAttribute('aria-valuenow'), meter.className.includes('ui-meter--warning')]).toEqual(['75', true]);
    expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Codex: 20 % zostało');
    expect(await axeViolations(container)).toEqual([]);
  });
});
