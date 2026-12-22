// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press } from './helpers/dom';

let c: any; let h: any;
// A variable path keeps tsc (tsconfig.node.json) from pulling the renderer's .tsx files into the node project.
const chartsPath = '../src/renderer/src/ui/charts/index';
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); c = await import(/* @vite-ignore */ chartsPath); h = (await import('react')).createElement; });
const data = { labels: ['a', 'b', 'c'], series: [{ id: 's1', label: 'Claude', values: [3, null, 5] }, { id: 's2', label: 'Codex', values: [1, 2, 0] }], ariaLabel: 'Koszt' };

describe('charts', () => {
  it('picks round ticks', () => {
    expect(c.niceTicks(0, 87)).toEqual([0, 25, 50, 75, 100]);
    expect(c.niceTicks(0, 0)).toEqual([0, 1]);
    expect(c.formatValue(1234, 'USD')).toBe('$1.2k');
  });
  it('draws one bar per value and leaves gaps for null', async () => {
    const { container } = await mount(h(c.Bars, data));
    expect(container.querySelectorAll('rect.ui-chart-bar').length).toBe(5);
    expect(container.querySelector('svg')!.getAttribute('role')).toBe('img');
  });
  it('writes fewer axis values on a low plot, so they never overlap', async () => {
    const source = 'type: bar\ntitle: Commits\nday,commits\nMon,87\nTue,40';
    const { container, rerender } = await mount(h(c.ChartBlock, { source }));
    const values = () => Array.from(container.querySelectorAll('.ui-chart-tick[text-anchor="end"]'), (t) => t.textContent);
    expect(values()).toEqual(['0', '25', '50', '75', '100']);
    expect(container.querySelector('.ui-chart-title')).not.toBeNull();
    await rerender(h(c.ChartBlock, { source, height: 68, hideTitle: true }));
    expect(values()).toEqual(['0', '100']);
    expect(container.querySelector('.ui-chart-title')).toBeNull();
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe('Commits');
  });
  it('breaks a line at null', async () => {
    const { container } = await mount(h(c.Line, { ...data, series: [data.series[0]] }));
    expect((container.querySelector('path.ui-chart-line')!.getAttribute('d')!.match(/M/g) ?? []).length).toBe(2);
  });
  it('offers the data as a table', async () => {
    const { container } = await mount(h(c.StackedBars, data));
    (container.querySelector('button.ui-chart-data-toggle') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(container.querySelectorAll('table tbody tr').length).toBe(3));
    expect(await axeViolations(container)).toEqual([]);
  });
  it('leaves the legend and the data switch to its owner when bare, and writes values with the given texts', async () => {
    const { container } = await mount(h(c.StackedBars, { ...data, unit: 'USD', bare: true, valueText: (v: number | null) => (v === null ? 'brak' : `${v} zł`), tickText: (v: number) => `${v} zł` }));
    expect(container.querySelector('.ui-chart-foot')).toBeNull();
    expect([...container.querySelectorAll('.ui-chart-axis text')].map((t) => t.textContent)).toContain('0 zł');
    expect(container.textContent).not.toContain('$');
    await press(container.querySelector('svg')!, 'ArrowRight');
    await press(container.querySelector('svg')!, 'ArrowRight');
    expect(container.querySelector('.ui-chart-tooltip')!.textContent).toBe('bClaudebrakCodex2 zł');
  });
  it('shows the parser error for a bad block', async () => {
    const { container } = await mount(h(c.ChartBlock, { source: 'type: pie\na,b\n1,2' }));
    expect(container.textContent).toContain('unknown chart type "pie"');
  });
  it('stays out of the primitives barrel', () => {
    // Only the code counts: the barrel's header comment names charts and the gallery to say they are never exported.
    const code = readFileSync(join(__dirname, '../src/renderer/src/ui/index.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/charts|gallery/);
  });
});
