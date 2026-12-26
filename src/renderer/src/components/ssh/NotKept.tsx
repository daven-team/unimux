// Without the encryption of the system nothing secret is written to the disk: said once, in one sentence.
import { useI18n } from '../../i18n';
import { Callout } from '../../ui';

export function NotKept() {
  const { tr } = useI18n();
  return <Callout tone="warning" testId="ssh-banner-warn">{tr('Bez szyfrowania systemu unimux pamięta klucze i hasła tylko do zakończenia.')}</Callout>;
}
