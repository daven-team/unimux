import { tr } from '../i18n';
import { toast } from '../store';
import { requestConfirm } from '../ui/ConfirmDialog';

/** Asks first: every sign-in goes, in every chat. */
export async function clearBrowserData(): Promise<void> {
  const isSure = await requestConfirm({
    title: tr('Wyczyścić dane przeglądarki?'),
    message: tr('Otwarte strony się zamkną i wylogujesz się z nich we wszystkich czatach. Zniknie też lista tego, co robili agenci.'),
    confirmLabel: tr('Wyczyść'), tone: 'danger',
  });
  if (!isSure) return;
  await window.mc.browser.clear().then(
    () => toast(tr('Dane przeglądarki są wyczyszczone')),
    () => toast(tr('Nie udało się wyczyścić danych przeglądarki'), 'error'),
  );
}
