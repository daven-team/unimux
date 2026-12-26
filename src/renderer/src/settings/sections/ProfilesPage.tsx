// Settings, page "Polecenia w komórkach": the ways a terminal cell can start, each with a name, a colour and its options.
import { ColorPicker } from '../../components/ColorPicker';
import { ProfileOptions } from '../../components/ProfileOptions';
import { SettingsGroup } from '../../components/SettingRow';
import { featureOn } from '../../features';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Button, IconButton, Input, Select } from '../../ui';
import { profileCliChoices, shownProfileName } from '../../../../shared/profiles';
import { providerDisplayName, type ProviderNameSource } from '../../../../shared/providers';
import { NEW_PROFILE_COLOR, removeProfile, uid, upsertProfile } from '../../../../shared/state';
import type { CliKind } from '../../../../shared/types';

export function ProfilesPage() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const profiles = useStore((st) => st.s.profiles);
  return <>
    {profiles.map((p) => (
      <SettingsGroup key={p.id}>
        <div className="profile-card" role="group" aria-label={shownProfileName(p, settings.shell, tr) || tr('Nowe polecenie')}>
          <div className="profile-head">
            <ColorPicker value={p.color} label={`${tr('Kolor')}: ${shownProfileName(p, settings.shell, tr)}`} onChange={(color) => update((st) => upsertProfile(st, { ...p, color }))} />
            <Input id={`settings-profile-name-${p.id}`} className="profile-name" aria-label={tr('Nazwa')} value={shownProfileName(p, settings.shell, tr)} placeholder={tr('Nazwa')} onChange={(name) => update((st) => upsertProfile(st, { ...p, name }))} />
            <Select id={`settings-profile-cli-${p.id}`} className="profile-cli" aria-label="CLI" value={p.cli} onChange={(e) => update((st) => upsertProfile(st, { ...p, cli: e.target.value as CliKind }))}>
              {profileCliChoices(p.cli, settings.providers, featureOn('providers')).map(({ cli, available }) => {
                const name = cli === 'shell' ? 'shell' : providerDisplayName(cli, settings as ProviderNameSource);
                return <option key={cli} value={cli}>{available ? name : tr('{name} (niedostępny)', { name })}</option>;
              })}
            </Select>
            <IconButton icon="trash" label={tr('Usuń polecenie')} onClick={() => update((st) => removeProfile(st, p.id))} />
          </div>
          <ProfileOptions profile={p} onChange={(args) => update((st) => upsertProfile(st, { ...p, args }))} />
        </div>
      </SettingsGroup>
    ))}
    <div>
      <Button onClick={() => update((st) => upsertProfile(st, { id: uid(), name: tr('Nowe polecenie'), cli: 'claude', args: '', color: NEW_PROFILE_COLOR }))}>{tr('+ Dodaj polecenie')}</Button>
    </div>
  </>;
}
