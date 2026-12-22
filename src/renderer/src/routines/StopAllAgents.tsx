/** Stopping every agent another agent started: from the threads board and the File menu. */
import { useState } from 'react';
import { errorText, tr, useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { useConfirm, type ConfirmOptions } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';

/** Asks, stops them and says how many; `null` when the user said no or it failed. `onStop` runs after a yes. */
export async function stopAllAgents(confirm: (o: ConfirmOptions) => Promise<boolean>, onStop?: () => void): Promise<number | null> {
  const confirmed = await confirm({
    title: tr('Zatrzymaj wszystkich agentów'),
    message: tr('Zatrzymuje agentów uruchomionych przez innych agentów: wątki i komórki. Twoje wątki i komórki działają dalej.'),
    confirmLabel: tr('Zatrzymaj'),
    tone: 'danger',
  });
  if (!confirmed) return null;
  onStop?.();
  try {
    const count = await window.mc.chat.stopAgentStarted();
    toast({ tone: 'neutral', text: tr('Zatrzymano: {count}', { count }) });
    return count;
  } catch (e) {
    toast({ tone: 'danger', text: tr('Nie udało się zatrzymać agentów: {error}', { error: errorText(e instanceof Error ? e.message : String(e)) }) });
    return null;
  }
}

export function StopAllAgentsButton() {
  const { tr: text } = useI18n();
  const confirm = useConfirm();
  const [isBusy, setBusy] = useState(false);
  // Not busy while it asks: a disabled button could not take the focus back after a no.
  const stop = () => void stopAllAgents(confirm, () => setBusy(true)).finally(() => setBusy(false));
  return <Button variant="danger" icon="stop" testId="stop-all-agents" loading={isBusy} onClick={stop}>{text('Zatrzymaj wszystkich agentów')}</Button>;
}
