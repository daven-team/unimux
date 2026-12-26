/** Stopping every agent another agent started: from the File menu and the palette. */
import { errorText, tr } from '../i18n';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';

/** Asks, stops them and says how many; `null` when the user said no or it failed. */
export async function stopAllAgents(confirm: (o: ConfirmOptions) => Promise<boolean>): Promise<number | null> {
  const confirmed = await confirm({
    title: tr('Zatrzymaj agentów uruchomionych przez agentów'),
    message: tr('Twoje czaty i komórki pracują dalej.'),
    confirmLabel: tr('Zatrzymaj'),
    tone: 'danger',
  });
  if (!confirmed) return null;
  try {
    const count = await window.mc.chat.stopAgentStarted();
    toast({ tone: 'neutral', text: tr('Zatrzymano: {count}', { count }) });
    return count;
  } catch (e) {
    toast({ tone: 'danger', text: tr('Nie udało się zatrzymać agentów: {error}', { error: errorText(e instanceof Error ? e.message : String(e)) }) });
    return null;
  }
}
