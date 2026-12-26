/** The switch of the dock in the menu bar and in the palette. The dock itself is a window of the app (`unimux-app/src/desk`). */
import { featureOn } from '../features';
import { tr } from '../i18n';
import { toast } from '../store';

/** Whether this computer can show it: a dock is there only for those who write with agents. */
export const hasDock = (): boolean => featureOn('desk') && featureOn('agentMode');

export async function toggleDock(): Promise<void> {
  try {
    const { dock, dockNoticeSeen } = await window.mc.behaviour.get();
    const isOn = dock?.on !== false;
    // Before its first time it waits for the user to go elsewhere; somebody who looks for it gets it now.
    await window.mc.behaviour.set(isOn && !dockNoticeSeen ? { dockNoticeSeen: true } : { dock: { on: isOn ? false : null } });
  } catch {
    toast(tr('Coś poszło nie tak'), 'error');
  }
}
