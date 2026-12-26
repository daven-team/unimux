// Without the encryption of the system nothing secret is written to the disk: said once, with the reason in the tooltip.
import { useI18n } from '../../i18n';
import { Callout } from '../../ui';

export function NotKept() {
  const { tr } = useI18n();
  return (
    <div title={tr('Szyfrowanie systemowe jest niedostępne - klucze i hasła są trzymane tylko do zamknięcia aplikacji')}>
      <Callout tone="warning" testId="ssh-banner-warn">{tr('Klucze i hasła znikną po zamknięciu aplikacji')}</Callout>
    </div>
  );
}
