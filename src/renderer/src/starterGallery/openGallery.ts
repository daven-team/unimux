/** Opens the gallery from anywhere. The page itself, with what it offers, loads on first use. */
import { create } from 'zustand';
import { openRailView } from '../shell/railView';
import type { GalleryTab } from './types';

const useTab = create<{ tab: GalleryTab }>(() => ({ tab: 'agents' }));

export const useGalleryTab = (): GalleryTab => useTab((s) => s.tab);
export const showGalleryTab = (tab: GalleryTab): void => useTab.setState({ tab });

/** Without a tab the gallery stays where the user left it. */
export function openGallery(tab?: GalleryTab): void {
  if (tab) showGalleryTab(tab);
  openRailView('gallery');
}
