// The main-area host of the rail views (1.3.0, plan 03 SH-1): a rail page of `kind: 'view'` (Usage, Dashboard, Schedule ...)
// shows its `view` here while `ui.railView` names it. Only the active page renders; nothing at all while none is in front.
import type { ComponentType } from 'react';

export interface RailViewPage { id: string; view?: ComponentType }

export function RailViewHost({ active, pages }: { active: string | null; pages: readonly RailViewPage[] }) {
  if (active === null) return null;
  const View = pages.find((page) => page.id === active)?.view;
  if (!View) return null;
  return <div className="shell-rail-view" data-testid={'rail-view-' + active}><View /></div>;
}
