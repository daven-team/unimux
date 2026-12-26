/** Settings > Wygląd > the size of the text: every open terminal follows it, unless it was given a size of its own. */
import type { AppState } from '../../../shared/types';
import { useStore } from '../store';
import { terminals } from './TerminalManager';

const cellsOf = (s: AppState) => s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells));

/** Called once per window, after the state has arrived. */
export function followFontSize(): void {
  useStore.subscribe((st, prev) => {
    const { fontSize } = st.s.settings;
    if (fontSize === prev.s.settings.fontSize) return;
    for (const cell of cellsOf(st.s)) if (cell.fontSize === undefined) terminals.setFontSize(cell.id, fontSize);
  });
}
