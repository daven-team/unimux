/** Opens the page of the usage on one agent; the page takes the wish once and forgets it, so the user can change it there. */
import { create } from 'zustand';
import { openRailPage } from '../shell/railPins';

export interface UsageWish { agentRef: string }

const useWish = create<{ wish: UsageWish | null }>(() => ({ wish: null }));

export const useUsageWish = (): UsageWish | null => useWish((st) => st.wish);
export const forgetUsageWish = (): void => useWish.setState({ wish: null });

export function openUsagePage(wish: UsageWish): void {
  if (openRailPage('usage')) useWish.setState({ wish });
}
