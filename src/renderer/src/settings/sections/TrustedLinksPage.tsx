// Settings, page "Zaufane strony": the addresses whose links open from a terminal without a question.
import { SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { EmptyState, IconButton } from '../../ui';
import { trustedHosts, withoutTrustedHost } from '../../../../shared/linkTrust';
import { updateSettings } from '../../../../shared/state';

export function TrustedLinksPage() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.trustedLinkHosts);
  const hosts = trustedHosts(saved);
  if (hosts.length === 0) return <EmptyState icon="link" title={tr('Brak zaufanych stron')} />;
  return <SettingsGroup>
    {hosts.map((host) => (
      <div key={host} className="setting-entry" data-testid="trusted-link">
        <span>{host}</span>
        <IconButton icon="trash" size="sm" label={tr('Usuń {host}', { host })}
          onClick={() => update((st) => updateSettings(st, { trustedLinkHosts: withoutTrustedHost(st.settings.trustedLinkHosts, host) }))} />
      </div>
    ))}
  </SettingsGroup>;
}
