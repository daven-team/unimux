// The main-area host of the rail views (1.3.0, plan 03 SH-1): a rail page of `kind: 'view'` (Usage, Dashboard, Schedule ...)
// shows its `view` here while `ui.railView` names it. Only the active page renders, and out of sight one with a form that has
// unsaved edits (unsavedEdits.ts); nothing at all else.
import type { ComponentType } from 'react';
import { RailViewContext, useUnsavedForms } from './unsavedEdits';

export interface RailViewPage { id: string; view?: ComponentType }

export function RailViewHost({ active, pages }: { active: string | null; pages: readonly RailViewPage[] }) {
  const forms = useUnsavedForms((st) => st.forms);
  return pages.map(({ id, view: View }) => {
    if (!View || (id !== active && !forms.some((form) => form.view === id))) return null;
    return (
      <div key={id} className="shell-rail-view" style={id === active ? undefined : { display: 'none' }} data-testid={'rail-view-' + id}>
        <RailViewContext.Provider value={id}><View /></RailViewContext.Provider>
      </div>
    );
  });
}
