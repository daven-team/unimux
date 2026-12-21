// Gallery section (check build only): one sample of every chart type, a sparkline per tone and a refused chart block.
import { Area, Bars, ChartBlock, Donut, Line, Sparkline, StackedBars } from '../../charts';

const days = ['12-15', '12-16', '12-17', '12-18', '12-19', '12-20', '12-21'];
const providers = [
  { id: 'claude', label: 'Claude', values: [120, 340, null, 410, 380, 520, 260] },
  { id: 'codex', label: 'Codex', values: [80, 60, 140, 0, 220, 190, 240] },
];
const trend = [3, 5, 4, 8, 6, 9, 7, 12, 10, 14];

const block = '```chart\ntype: donut\ntitle: Cost by model\nunit: USD\nmodel,cost\nopus,3.5\nsonnet,1.25\nhaiku,0.4\n```';

export const section = {
  id: 'charts',
  title: 'Charts',
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--space-8)', maxWidth: 560 }}>
      <Bars title="Bars" ariaLabel="Tokens per day, bars" labels={days} series={providers} unit="tok" />
      <StackedBars title="Stacked bars" ariaLabel="Tokens per day, stacked" labels={days} series={providers} unit="tok" />
      <StackedBars title="Stacked bars, percent" ariaLabel="Share per day" labels={days} series={providers} stack="percent" />
      <Line title="Line (a gap on 12-17)" ariaLabel="Tokens per day, line" labels={days} series={providers} unit="tok" />
      <Area title="Area" ariaLabel="Tokens per day, area" labels={days} series={providers} unit="tok" />
      <Donut title="Donut" ariaLabel="Cost by provider" labels={['Claude', 'Codex', 'Gemini']} series={[{ id: 'cost', label: 'Cost', values: [12.4, 6.1, 2.2] }]} unit="USD" />
      <div style={{ display: 'flex', gap: 'var(--space-6)', alignItems: 'center' }}>
        {(['neutral', 'accent', 'ok', 'warning', 'danger'] as const).map((tone) => <Sparkline key={tone} values={trend} tone={tone} ariaLabel={`Trend, ${tone}`} />)}
      </div>
      <ChartBlock source={block} />
      <ChartBlock source={'type: pie\nmodel,cost\nopus,3'} />
    </div>
  ),
};
