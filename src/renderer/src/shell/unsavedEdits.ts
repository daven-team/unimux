// The open forms and which of them have unsaved edits (1.3.0). A rail view shows only while it is in front, but a notification
// click, an agent's grid tool or a file that opens can take the front away under a form that is being filled in: RailViewHost
// keeps such a view mounted, so its dialog stays on screen with everything typed. Quitting and a waiting update ask about them too.
import { createContext, useContext, useLayoutEffect } from 'react';
import { create } from 'zustand';

/** The rail view a component belongs to; null outside of them. */
export const RailViewContext = createContext<string | null>(null);

interface OpenForm { view: string | null; isDirty: boolean; key?: string }
export const useUnsavedForms = create<{ forms: readonly OpenForm[] }>(() => ({ forms: [] }));

export const hasUnsavedEdits = (): boolean => useUnsavedForms.getState().forms.some((form) => form.isDirty);

/** For a form that asks before it drops what was typed: it is open, and whether there is something to drop right now. */
export function useUnsavedEdits(isDirty: boolean): void {
  const view = useContext(RailViewContext);
  useLayoutEffect(() => {
    const form = { view, isDirty };
    useUnsavedForms.setState(({ forms }) => ({ forms: [...forms, form] }));
    return () => useUnsavedForms.setState(({ forms }) => ({ forms: forms.filter((other) => other !== form) }));
  }, [isDirty, view]);
}

/** The same for edits that a store keeps while their form is not on the screen; `key` names them. */
export function markUnsaved(key: string, isDirty: boolean): void {
  if (useUnsavedForms.getState().forms.some((form) => form.key === key) === isDirty) return;
  useUnsavedForms.setState(({ forms }) => ({ forms: isDirty ? [...forms, { view: null, isDirty, key }] : forms.filter((form) => form.key !== key) }));
}
