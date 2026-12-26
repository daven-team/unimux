/** One sentence and one button for a setting that could not be saved: what is on the screen is the old value again. */
import type { MessageKey } from '../../../shared/i18n';
import { toast } from '../ui/Toast';

export function sayNotSaved(tr: (key: MessageKey) => string, onRetry: () => void): void {
  toast({ tone: 'danger', text: tr('Nie udało się zapisać.'), action: { label: tr('Ponów'), onClick: onRetry } });
}
