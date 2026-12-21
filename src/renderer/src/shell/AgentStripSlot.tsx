// Agent mode's place at the start of the tab strip (1.3.0, plan 03 SH-1). WorkspaceTabs renders it only in Agent mode; the
// tabs themselves (agent/AgentStripTabs.tsx, plan 06) load on demand and show nothing while they load.
import { lazy, Suspense } from 'react';

const AgentStripTabs = lazy(() => import('../agent/AgentStripTabs').then((m) => ({ default: m.AgentStripTabs })));

export function AgentStripSlot() {
  return <Suspense fallback={null}><AgentStripTabs /></Suspense>;
}
