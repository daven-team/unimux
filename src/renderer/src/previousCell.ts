// "Go back to the previous cell": the two cells last in use, so one key goes to and fro between them, across grids and projects.
import { findCell } from '../../shared/state';
import { focusCell } from './actions';
import { getS, useStore } from './store';

/** The cells in the order of use, the last one at the end. Closed ones drop out when they are looked for. */
let used: string[] = [];
const MOST = 20;

/** The start of the app, before the first cell has the focus. */
export function trackUsedCells(): void {
  useStore.subscribe((st, prev) => {
    const id = st.ui.focusedCellId;
    if (id && id !== prev.ui.focusedCellId) used = [...used.filter((other) => other !== id), id].slice(-MOST);
  });
}

export function previousCell(): string | null {
  const s = getS();
  const now = useStore.getState().ui.focusedCellId;
  return used.filter((id) => id !== now && findCell(s, id)).pop() ?? null;
}

export function goToPreviousCell(): void {
  const id = previousCell();
  if (id) focusCell(id);
}
