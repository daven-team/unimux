import type { ReactElement } from 'react';
import type { GraphRow } from '../../../shared/git';
import { CHART_SERIES, ROW_H } from '../theme/tokens';

/** The height of one history row in pixels: --row-h, which .git-rows .git-commit in gitPanel.css uses. */
export const GRAPH_ROW = ROW_H;
const LANE = 11;
const MAX_LANES = 6;

/** How many lanes the graph column of a list needs (the same for every row, so the commit texts line up). */
export function graphLanes(rows: readonly GraphRow[]): number {
  let lanes = 1;
  for (const row of rows) lanes = Math.max(lanes, row.bottom.length, row.top.length, row.col + 1);
  return Math.min(MAX_LANES, lanes);
}

/** The graph cell of one history row: the lanes passing by and the commit's dot. Lanes beyond the sixth are not drawn. */
export function GitGraph({ row, lanes }: { row: GraphRow; lanes: number }) {
  const x = (lane: number): number => 6 + Math.min(lane, MAX_LANES - 1) * LANE;
  const mid = GRAPH_ROW / 2;
  const color = (lane: number): string => CHART_SERIES[lane % CHART_SERIES.length];
  const lines: ReactElement[] = [];
  row.top.forEach((hash, lane) => {
    if (hash === null || lane >= MAX_LANES) return;
    const toDot = row.toDot.includes(lane);
    lines.push(<line key={`t${lane}`} x1={x(lane)} y1={0} x2={toDot ? x(row.col) : x(lane)} y2={mid} stroke={color(lane)} />);
  });
  row.bottom.forEach((hash, lane) => {
    if (hash === null || lane >= MAX_LANES) return;
    const fromDot = row.fromDot.includes(lane);
    // a lane that passed by the dot continues straight; one that starts at the dot leaves it towards its own column
    const passing = !fromDot || lane === row.col;
    // The dot's parent already waits in a lane from above: that lane runs on beside the one that joins it here.
    if (!passing && row.top[lane] === hash) lines.push(<line key={`p${lane}`} x1={x(lane)} y1={mid} x2={x(lane)} y2={GRAPH_ROW} stroke={color(lane)} />);
    lines.push(<line key={`b${lane}`} x1={passing ? x(lane) : x(row.col)} y1={mid} x2={x(lane)} y2={GRAPH_ROW} stroke={color(lane)} />);
  });
  const width = 12 + (Math.max(lanes, 1) - 1) * LANE;
  return (
    <svg className="git-graph" width={width} height={GRAPH_ROW} viewBox={`0 0 ${width} ${GRAPH_ROW}`} aria-hidden>
      <g strokeWidth="1.5" strokeLinecap="round">{lines}</g>
      <circle cx={x(row.col)} cy={mid} r="3.2" fill={color(row.col)} stroke="var(--surface-sidebar)" strokeWidth="1.5" />
    </svg>
  );
}
