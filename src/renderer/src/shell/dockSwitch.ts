/** The switch of the dock in the menu bar and in the palette. The dock itself is a window of the app (`unimux-app/src/desk`). */
import { featureOn } from '../features';
import { tr } from '../i18n';
import { toast } from '../store';

/** Whether this computer can show it: a dock is there only for those who write with agents. */
export const hasDock = (): boolean => featureOn('desk') && featureOn('agentMode');

/** Rust knows whether a dock is on the screen: a click never switches off one that is not there. */
export async function toggleDock(): Promise<void> {
  try {
    if (await window.mc.desk.toggleDock() === 'noChats') toast(tr('Dok pojawi się z pierwszym czatem'));
  } catch {
    toast(tr('Coś poszło nie tak'), 'error');
  }
}
