// The one button of an account that has no limits to show, the same in the limits card, on the Usage page and on the page of its
// provider: pay, sign in again, or remove the account.
import { cardState, unpaidSubscription, type ProviderUsage } from '../../../shared/usage';
import { useI18n } from '../i18n';
import { ACCOUNT_NAMES, type AccountActions } from '../shell/usageActions';
import { Button } from '../ui/Button';

/** Whether the account only waits for the user: its line and this button are then all there is to see, and "Przełącz" is in its menu. */
export const needsWayOut = (usage: ProviderUsage): boolean => ['expired', 'denied', 'lapsed'].includes(cardState(usage));

export function WayOutButton({ usage, actions, away }: { usage: ProviderUsage; actions: AccountActions; away?: () => void }) {
  const { tr } = useI18n();
  const state = cardState(usage);
  const button = (text: string, act: () => void, disabled = false) => <Button size="sm" aria-label={`${text}: ${usage.email || ACCOUNT_NAMES[usage.provider]}`} disabled={disabled} onClick={act}>{text}</Button>;
  // 1.2.7: an unpaid subscription: signing in again would not help; the button opens claude.ai's page for the overdue invoice.
  const pay = usage.paymentUrl;
  if (state === 'denied' && unpaidSubscription(usage)) return pay ? button(tr('Opłać'), () => window.mc.openExternal(pay)) : null;
  if (state === 'expired' || state === 'denied') return button(tr('Zaloguj ponownie'), () => { away?.(); actions.relogin(usage); });
  // The remove action of the account menu: a saved account goes, a login in use leaves the limits.
  if (state === 'lapsed') return button(tr('Usuń konto'), () => { away?.(); actions.removeCard(usage); }, !!usage.managed && actions.swapping !== null);
  return null;
}
