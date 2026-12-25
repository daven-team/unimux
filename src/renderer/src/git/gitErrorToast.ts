// A failed Git action as a toast: the lines that say what is wrong; a longer text opens in a dialog from the toast's button.
import { shortGitError } from '../../../shared/gitSummary';
import { errorText, tr } from '../i18n';
import { askChoice } from '../store';
import { toast } from '../ui';

export function gitErrorToast(error: string): void {
  const whole = errorText(error);
  const { text, cut } = shortGitError(whole);
  const show = async () => {
    const choice = await askChoice(tr('Git nie wykonał operacji'), whole, [{ label: tr('Kopiuj'), value: 'copy' }], { cancelLabel: tr('Zamknij') });
    if (choice === 'copy') window.mc.clipboardWrite(whole);
  };
  toast({ tone: 'danger', text: tr('Git: {error}', { error: text }), ...(cut ? { action: { label: tr('Szczegóły'), onClick: () => void show() } } : {}) });
}
