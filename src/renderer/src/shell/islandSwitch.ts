/** The switch of the island in the menu bar and in the palette. The island itself is a window of the app (`unimux-app/src/desk`). */
import { featureOn } from '../features';
import { tr } from '../i18n';
import { toast } from '../store';

/** Whether this computer can show it. */
export const hasIsland = (): boolean => featureOn('desk');

/** One that is hidden for a while comes back too. */
export async function toggleIsland(): Promise<void> {
  try {
    const { island } = await window.mc.behaviour.get();
    const isThere = island?.on !== false && (island?.hiddenUntil ?? 0) <= Date.now();
    await window.mc.behaviour.set({ island: isThere ? { on: false } : { on: null, hiddenUntil: null } });
  } catch {
    toast(tr('Coś poszło nie tak'), 'error');
  }
}
