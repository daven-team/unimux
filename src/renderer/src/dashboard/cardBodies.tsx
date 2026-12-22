// What a dashboard card shows, one component per body kind. Everything an agent or a script wrote is drawn as text; only the
// Markdown of an agent becomes (sanitized) markup, and its links ask first, like the links of a terminal.
import { useMemo, type MouseEvent } from 'react';
import { CARD_SPANS, type CardBody, type CardSize, type Scalar, type StatChange } from '../../../shared/dashboard';
import type { Language } from '../../../shared/languages';
import { renderMarkdown } from '../components/MarkdownPreview';
import { useI18n } from '../i18n';
import { confirmTerminalLink } from '../terminalLinks';
import { ChartBlock, Sparkline, useChartWidth } from '../ui/charts';
import { Chip } from '../ui/Chip';
import type { IconName } from '../ui/icons/registry';
import { Meter } from '../ui/Meter';
import { Ring } from '../ui/Ring';

type Body<K extends CardBody['kind']> = Extract<CardBody, { kind: K }>;

/** The grid of the cards (dashboard.css): the height of a row and the gap between two. */
const ROW_PX = 136;
const GAP_PX = 16;
/** What the head, the foot and the paddings of a card take. */
const CHROME_PX = 68;
/** The legend and the data switch under a chart that has more than one row. */
const CHART_FOOT_PX = 36;
const RING_PX = 60;

/** The height left for the body of a card of this size. */
export function bodyHeight(size: CardSize): number {
  const { rows } = CARD_SPANS[size];
  return rows * ROW_PX + (rows - 1) * GAP_PX - CHROME_PX;
}

/** A value of a card: a number in the shown language (four digits stay together, they may be a year), text as it is. */
export function scalarText(value: Scalar, language: Language): string {
  return typeof value === 'number' ? value.toLocaleString(language, { maximumFractionDigits: 6, useGrouping: Math.abs(value) >= 10_000 }) : value;
}

const DIRECTION_ICON: Readonly<Record<StatChange['direction'], IconName>> = { up: 'move-up', down: 'move-down', flat: 'minus' };

function Trend({ values, tone, height }: { values: readonly number[]; tone: StatChange['tone'] | 'accent'; height: number }) {
  const [ref, width] = useChartWidth<HTMLDivElement>();
  return <div ref={ref} className="dash-stat-trend"><Sparkline values={values} tone={tone} width={width} height={height} /></div>;
}

function StatBody({ body, size }: { body: Body<'stat'>; size: CardSize }) {
  const { tr, language } = useI18n();
  const { change, progress, trend } = body;
  const percent = progress ? (progress.value / progress.max) * 100 : 0;
  const progressLabel = tr('Postęp: {percent}%', { percent: Math.round(percent) });
  const value = scalarText(body.value, language);
  const changeChip = change ? <Chip tone={change.tone} icon={DIRECTION_ICON[change.direction]} className="dash-stat-change">{change.text}</Chip> : null;
  const ring = progress?.shape === 'ring';
  const low = CARD_SPANS[size].rows === 1;
  return (
    <div className={ring ? 'dash-stat dash-stat--ring' : 'dash-stat'}>
      {ring ? <Ring outer={percent} tone="accent" size={RING_PX} label={progressLabel} /> : null}
      <div className="dash-stat-text">
        <div className="dash-stat-row">
          <span className="dash-value" title={value}>{value}</span>
          {ring ? null : changeChip}
        </div>
        {body.caption ? <div className="dash-caption" title={body.caption}>{body.caption}</div> : null}
        {ring && changeChip ? <div className="dash-stat-row">{changeChip}</div> : null}
      </div>
      {progress && !ring ? <Meter value={percent} tone="accent" size="sm" label={progressLabel} /> : null}
      {/* Next to a ring a small card has no room left for the trend. */}
      {trend && !(ring && low) ? <Trend values={trend} tone={change?.tone ?? 'accent'} height={!low ? 64 : progress ? 12 : 20} /> : null}
    </div>
  );
}

function NumbersBody({ body, size }: { body: Body<'numbers'>; size: CardSize }) {
  const { language } = useI18n();
  // A tall card is one column wide: the figures stand under each other.
  const stacked = size === 'tall';
  return (
    <dl className={stacked ? 'dash-numbers dash-numbers--stacked' : 'dash-numbers'}>
      {body.items.map((item, i) => {
        const value = scalarText(item.value, language);
        return (
          <div key={i} className="dash-number">
            <dt className="dash-caption" title={item.label}>{item.label}</dt>
            <dd className="dash-value" title={value}>{value}</dd>
            {item.caption ? <dd className="dash-caption dash-caption--muted" title={item.caption}>{item.caption}</dd> : null}
          </div>
        );
      })}
    </dl>
  );
}

function ChartBody({ body, size }: { body: Body<'chart'>; size: CardSize }) {
  // One row of the grid: the plot takes the whole height and its legend stands next to it.
  const low = CARD_SPANS[size].rows === 1;
  return (
    <div className={low ? 'dash-chart dash-chart--low' : 'dash-chart'}>
      <ChartBlock source={body.source} height={bodyHeight(size) - (low ? 0 : CHART_FOOT_PX)} hideTitle />
    </div>
  );
}

function TableBody({ body, label }: { body: Body<'table'>; label?: string }) {
  const { language } = useI18n();
  // A column of numbers is lined up on the right.
  const numeric = body.columns.map((_, c) => body.rows.length > 0 && body.rows.every((row) => row[c] === null || typeof row[c] === 'number'));
  const align = (c: number) => (numeric[c] ? 'is-number' : undefined);
  return (
    <div className="dash-scroll" role="group" aria-label={label} tabIndex={0}>
      <table className="dash-table">
        <thead><tr>{body.columns.map((name, c) => <th key={c} scope="col" className={align(c)}>{name}</th>)}</tr></thead>
        <tbody>
          {body.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => {
                const text = cell === null ? '-' : scalarText(cell, language);
                return <td key={c} className={align(c)} title={text}>{text}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A link never leads this window away; an address of the web asks first, any other one is refused with a note. */
function followLink(e: MouseEvent<HTMLElement>): void {
  const link = (e.target as Element).closest('a');
  if (!link) return;
  e.preventDefault();
  if (e.button === 0 || e.button === 1) void confirmTerminalLink(link.getAttribute('href') ?? '');
}

function MarkdownBody({ markdown, label }: { markdown: string; label?: string }) {
  const markup = useMemo(() => renderMarkdown(markdown), [markdown]);
  return (
    <div className="dash-scroll dash-text" role="group" aria-label={label} tabIndex={0} onClick={followLink} onAuxClick={followLink}
      dangerouslySetInnerHTML={{ __html: markup }} />
  );
}

export interface CardBodyViewProps {
  body: CardBody;
  /** The body came from a script: its Markdown is shown as it was written, with nothing to click. */
  plain: boolean;
  size?: CardSize;
  /** Names the part that scrolls (the title of the card). */
  label?: string;
}

export function CardBodyView({ body, plain, size = 'small', label }: CardBodyViewProps) {
  switch (body.kind) {
    case 'stat': return <StatBody body={body} size={size} />;
    case 'numbers': return <NumbersBody body={body} size={size} />;
    case 'chart': return <ChartBody body={body} size={size} />;
    case 'table': return <TableBody body={body} label={label} />;
    case 'text':
      return plain
        ? <pre className="dash-scroll dash-plain" role="group" aria-label={label} tabIndex={0}>{body.markdown}</pre>
        : <MarkdownBody markdown={body.markdown} label={label} />;
  }
}
