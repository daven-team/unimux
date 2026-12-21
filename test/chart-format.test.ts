import { describe, expect, it } from 'vitest';
import { CHART_ROWS_MAX, CHART_SOURCE_MAX, chartData, parseChart } from '../src/shared/chartFormat';

describe('chart format', () => {
  it('reads settings, then CSV', () => {
    const r = parseChart('```chart\ntype: stackedBar\ntitle: Tokens, last 3 days\nunit: tok\nfuture: kept quiet\nday,claude,codex\n12-19,100,50\n12-20,1_000, \n```');
    expect(r).toEqual({ ok: true, spec: { type: 'stackedBar', title: 'Tokens, last 3 days', unit: 'tok', columns: ['day', 'claude', 'codex'], rows: [['12-19', '100', '50'], ['12-20', '1_000', '']] } });
    expect(chartData((r as any).spec)).toEqual({ labels: ['12-19', '12-20'], unit: 'tok', series: [
      { id: 'claude', label: 'claude', values: [100, 1000] }, { id: 'codex', label: 'codex', values: [50, null] }] });
  });
  it('defaults to bars over the first column', () => {
    const r = parseChart('model,cost\nopus,3.5\nsonnet,1.25');
    expect(r.ok && r.spec.type).toBe('bar');
    expect(chartData((r as any).spec).labels).toEqual(['opus', 'sonnet']);
  });
  it('takes CRLF, blank lines, other delimiters and an x column', () => {
    const r = parseChart('type: line\r\n\r\nx: day\r\nunit:\r\ncost;day\r\n1 200;mon\r\n\r\n;tue\r\nn/a;wed');
    expect(r).toEqual({ ok: true, spec: { type: 'line', x: 'day', columns: ['cost', 'day'], rows: [['1 200', 'mon'], ['', 'tue'], ['n/a', 'wed']] } });
    expect(chartData((r as any).spec)).toEqual({ labels: ['mon', 'tue', 'wed'], series: [{ id: 'cost', label: 'cost', values: [1200, null, null] }] });
  });
  it('gives a donut the first numeric column and keeps series ids unique', () => {
    const r = parseChart('type: donut\nname,note,share,share\na,x,1,2\nb,y,3,4');
    expect(chartData((r as any).spec).series).toEqual([{ id: 'share', label: 'share', values: [1, 3] }]);
    const bars = parseChart('name,share,share\na,1,2');
    expect(chartData((bars as any).spec).series.map((s) => s.id)).toEqual(['share', 'share-2']);
  });
  it('pads short rows and refuses too many rows', () => {
    expect(parseChart('a,b,c\n1,2')).toEqual({ ok: true, spec: { type: 'bar', columns: ['a', 'b', 'c'], rows: [['1', '2', '']] } });
    expect(parseChart('a,b\n' + '1,2\n'.repeat(CHART_ROWS_MAX + 1))).toEqual({ ok: false, error: `at most ${CHART_ROWS_MAX} rows` });
    expect(parseChart('a,b\n' + '1,2\n'.repeat(CHART_ROWS_MAX)).ok).toBe(true);
  });
  it.each([
    ['type: pie\na,b\n1,2', 'unknown chart type "pie"'],
    ['x: nope\na,b\n1,2', 'x column "nope" not found'],
    ['a\n1', 'a chart needs at least two columns'],
    ['a,b', 'a chart needs at least one data row'],
    ['stack: sideways\na,b\n1,2', 'stack must be normal or percent'],
    ['a,' + Array.from({ length: 9 }, (_, i) => `s${i}`).join(',') + '\n' + '1,'.repeat(9) + '1', 'at most 8 series'],
    ['a,b\n' + '1,2\n'.repeat(CHART_SOURCE_MAX), `chart source over ${CHART_SOURCE_MAX} characters`],
  ])('refuses %j', (text, error) => {
    expect(parseChart(text)).toEqual({ ok: false, error });
  });
});
