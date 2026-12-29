import type { ReactElement } from 'react';
import type { GitCommit, GraphRow } from '../../../shared/git';
import { ROW_H } from '../theme/tokens';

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

const OWN = 'var(--accent)';
const OTHER = 'var(--text-muted)';

/**
 * The line of the branch the user is on: from its last commit along the first parents, as far as they are loaded (the parent
 * after that too: its lane is drawn already).
 */
export function branchLine(commits: readonly GitCommit[]): ReadonlySet<string> {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const line = new Set<string>();
  let hash: string | undefined = commits.find((commit) => commit.refs.some((ref) => ref.current || ref.kind === 'head'))?.hash;
  while (hash && !line.has(hash)) {
    line.add(hash);
    hash = byHash.get(hash)?.parents[0];
  }
  return line;
}

/** The graph cell of one history row: the lanes passing by and the commit's dot. Lanes beyond the sixth are not drawn. `own`: branchLine. */
export function GitGraph({ row, lanes, hash: commit, own }: { row: GraphRow; lanes: number; hash: string; own: ReadonlySet<string> }) {
  const x = (lane: number): number => 6 + Math.min(lane, MAX_LANES - 1) * LANE;
  const mid = GRAPH_ROW / 2;
  const color = (hash: string): string => (own.has(hash) ? OWN : OTHER);
  /** What leaves the dot belongs to the branch only when the commit does too. */
  const from = (hash: string): string => (own.has(commit) ? color(hash) : OTHER);
  const lines: ReactElement[] = [];
  row.top.forEach((hash, lane) => {
    if (hash === null || lane >= MAX_LANES) return;
    const toDot = row.toDot.includes(lane);
    lines.push(<line key={`t${lane}`} x1={x(lane)} y1={0} x2={toDot ? x(row.col) : x(lane)} y2={mid} stroke={color(hash)} />);
  });
  row.bottom.forEach((hash, lane) => {
    if (hash === null || lane >= MAX_LANES) return;
    const fromDot = row.fromDot.includes(lane);
    // a lane that passed by the dot continues straight; one that starts at the dot leaves it towards its own column
    const passing = !fromDot || lane === row.col;
    // The dot's parent already waits in a lane from above: that lane runs on beside the one that joins it here.
    if (!passing && row.top[lane] === hash) lines.push(<line key={`p${lane}`} x1={x(lane)} y1={mid} x2={x(lane)} y2={GRAPH_ROW} stroke={color(hash)} />);
    lines.push(<line key={`b${lane}`} x1={passing ? x(lane) : x(row.col)} y1={mid} x2={x(lane)} y2={GRAPH_ROW} stroke={fromDot ? from(hash) : color(hash)} />);
  });
  const width = 12 + (Math.max(lanes, 1) - 1) * LANE;
  return (
    <svg className="git-graph" width={width} height={GRAPH_ROW} viewBox={`0 0 ${width} ${GRAPH_ROW}`} aria-hidden>
      <g strokeWidth="1.5" strokeLinecap="round">{lines}</g>
      <circle cx={x(row.col)} cy={mid} r="3.2" fill={color(commit)} stroke="var(--surface-sidebar)" strokeWidth="1.5" />
    </svg>
  );
}
