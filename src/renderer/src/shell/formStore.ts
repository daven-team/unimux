// The forms of new things: each is a tab of the strip with the form in the work, one per kind. They live only in this run and
// are never in the stored order of the strip. The components are in shell/formRegistry.tsx.
import { create } from 'zustand';
import type { NewFormKind } from '../../../shared/rightPanel';
import { setUi } from '../store';
import { NO_PAGE } from './railView';
import { revealWork } from './rightPanelStore';
import { askToDrop } from './askToDrop';
import { markUnsaved } from './unsavedEdits';

export interface NewForm {
  kind: NewFormKind;
  /** What the form starts with. */
  initial?: unknown;
}

export const useForms = create<{ open: readonly NewForm[]; front: NewFormKind | null }>(() => ({ open: [], front: null }));

const dirty = new Set<NewFormKind>();
const formKey = (kind: NewFormKind): string => `form:${kind}`;

/** The form tells whether it holds something that would be lost with it. */
export function setFormDirty(kind: NewFormKind, isDirty: boolean): void {
  if (isDirty) dirty.add(kind); else dirty.delete(kind);
  markUnsaved(formKey(kind), isDirty);
}

/** Brings the form of a new thing to the front. An open one stays as it is, so nothing typed in it is lost. */
export function openNewForm(kind: NewFormKind, initial?: unknown): void {
  // What is under the form (SFTP, a file, the grid) is back once it closes.
  setUi({ settingsActive: false, ...NO_PAGE });
  useForms.setState(({ open }) => ({ open: open.some((f) => f.kind === kind) ? (initial === undefined ? open : open.map((f) => (f.kind === kind ? { kind, initial } : f))) : [...open, { kind, initial }], front: kind }));
  revealWork();
}

/** Closes the form without a question: it was saved, or the user let go of it. */
export function dropForm(kind: NewFormKind): void {
  setFormDirty(kind, false);
  useForms.setState(({ open, front }) => ({ open: open.filter((f) => f.kind !== kind), front: front === kind ? null : front }));
}

/** Closes the form unless something is typed in it: it came by itself and what brought it is gone. */
export function dropUntouchedForm(kind: NewFormKind): void {
  if (!dirty.has(kind)) dropForm(kind);
}

/** Closes the tab of a form; asks first when something typed would be lost. */
export async function closeForm(kind: NewFormKind): Promise<void> {
  if (!dirty.has(kind) || await askToDrop()) dropForm(kind);
}
