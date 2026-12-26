/** Leads to the ready things, each where such a thing is made: skills on their page, prompts from the Library, workflows from theirs. */
import { create } from 'zustand';
import { openRailView } from '../shell/railView';
import { openRight } from '../shell/rightPanelStore';

export type ShelfKind = 'prompts' | 'workflows';

const useShelf = create<{ shown: ShelfKind | null }>(() => ({ shown: null }));

export const useShownShelf = (): ShelfKind | null => useShelf((s) => s.shown);
export const closeShelf = (kind: ShelfKind): void => useShelf.setState(({ shown }) => (shown === kind ? { shown: null } : {}));

export function openGallery(tab: 'skills' | ShelfKind): void {
  if (tab === 'prompts') openRight('library');
  else openRailView(tab);
  if (tab !== 'skills') useShelf.setState({ shown: tab });
}
