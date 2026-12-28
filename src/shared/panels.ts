export const PANEL_LIMITS = {
  sidebar: { default: 228, min: 200, max: 480 },
  snippets: { default: 280, min: 220, max: 520 },
} as const;

export type Panel = keyof typeof PANEL_LIMITS;
/** The tile rail at the left edge of the sidebar; the panel's own width (PANEL_LIMITS.sidebar) comes on top of it. */
export const RAIL_WIDTH = 48;
/** The strip with the tools at the right edge of the main window. */
export const STRIP_WIDTH = 40;
/** The work keeps at least this width beside a panel. */
export const WORK_MIN = 420;
/** The narrowest a panel is shown. A narrower right panel stored by 1.2.8 stays stored. */
export const SHOWN_MIN: Record<Panel, number> = { sidebar: PANEL_LIMITS.sidebar.min, snippets: 280 };

export function normalizePanelWidth(value: unknown, panel: Panel): number {
  const limits = PANEL_LIMITS[panel];
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(limits.min, Math.min(limits.max, value)))
    : limits.default;
}

export type PanelSide = 'left' | 'right';

export interface FrameInput {
  /** The width of the window's body, the rail included. */
  available: number;
  /** The stored width of each panel, null while it is closed. */
  left: number | null;
  right: number | null;
  /** The panel opened last: it stays where there is room for one only. */
  last: PanelSide;
  /** The rail and the strip of the tools; 0 in a detached window. */
  rail?: number;
  /** The work itself has two columns (a file beside the grid, SFTP): then at most one panel stands beside it. */
  isDivided?: boolean;
}

export interface Frame {
  /** The width of the panel's content; 0 while it is not on screen. */
  left: number;
  right: number;
  /** The open panel that waits until the other one closes. */
  aside: PanelSide | null;
  /** No room for the right panel beside the work: it lies over it. */
  over: boolean;
}

/** One frame for every view: the rail, at most one left panel, the work, at most one right panel. The stored widths are not changed. */
export function fitFrame({ available, left, right, last, rail = RAIL_WIDTH, isDivided = false }: FrameInput): Frame {
  const room = available - rail;
  const minLeft = SHOWN_MIN.sidebar;
  const minRight = SHOWN_MIN.snippets;
  if (left !== null && right !== null && (isDivided || room < minLeft + WORK_MIN + minRight)) {
    const one = fitFrame({ available, left: last === 'left' ? left : null, right: last === 'right' ? right : null, last, rail });
    return { ...one, aside: last === 'left' ? 'right' : 'left' };
  }
  const wantedLeft = left === null ? 0 : normalizePanelWidth(left, 'sidebar');
  const wantedRight = right === null ? 0 : Math.max(minRight, normalizePanelWidth(right, 'snippets'));
  if (left === null && right !== null && room < WORK_MIN + minRight) return { left: 0, right: Math.max(0, room), aside: null, over: true };
  // Both give way in proportion to what they have over their least width.
  const spareLeft = left === null ? 0 : wantedLeft - minLeft;
  const spareRight = right === null ? 0 : wantedRight - minRight;
  const excess = Math.min(spareLeft + spareRight, Math.max(0, wantedLeft + wantedRight + WORK_MIN - room));
  const fromLeft = excess === 0 ? 0 : Math.ceil((spareLeft * excess) / (spareLeft + spareRight));
  return { left: wantedLeft - fromLeft, right: wantedRight - (excess - fromLeft), aside: null, over: false };
}
