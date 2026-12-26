// Settings, page "Zaufane strony": the addresses whose links open from a terminal without a question.
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { trustedHosts, withoutTrustedHost } from '../../../../shared/linkTrust';
import { updateSettings } from '../../../../shared/state';
import { EntryList } from '../EntryList';

export function TrustedLinksPage() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.trustedLinkHosts);
  return <EntryList entries={trustedHosts(saved)} testId="trusted-link" empty={{ icon: 'link', title: tr('Brak zaufanych stron') }} removeLabel={(host) => tr('Usuń {host}', { host })}
    onRemove={(host) => update((st) => updateSettings(st, { trustedLinkHosts: withoutTrustedHost(st.settings.trustedLinkHosts, host) }))}>
    {(host) => <span>{host}</span>}
  </EntryList>;
}
