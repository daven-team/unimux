// Start options of one agent profile: typical switches with a plain-language explanation, the raw arguments and a preview of the command.
import type { Profile } from '../../../shared/types';
import { commandPreview, hasFlag, presetsFor, toggleFlag } from '../../../shared/agentPresets';
import { useI18n } from '../i18n';
import { Badge, CodeBox, Field, Input, Switch } from '../ui';
import './profileOptions.css';

export function ProfileOptions({ profile, onChange }: { profile: Profile; onChange(args: string): void }) {
  const { tr } = useI18n();
  if (profile.cli === 'shell') return null;
  const presets = presetsFor(profile.cli);
  const command = commandPreview(profile.cli, profile.args);
  const argsId = `settings-profile-args-${profile.id}`;
  return (
    <div className="profile-options">
      <div className="profile-preset-list" role="group" aria-label={tr('Opcje startowe')}>
        {presets.map((preset) => (
          <label key={preset.flag} className="profile-preset">
            <span className="profile-preset-copy">
              <code>{preset.flag}</code>
              {preset.risky && <Badge tone="danger">{tr('Ostrożnie')}</Badge>}
              <span className="profile-preset-hint">{tr(preset.hint)}</span>
            </span>
            <Switch label={preset.flag} checked={hasFlag(profile.args, preset.flag)}
              onChange={(on) => onChange(toggleFlag(profile.args, profile.cli, preset.flag, on))} />
          </label>
        ))}
      </div>
      <Field label={tr('Własne argumenty')} htmlFor={argsId} hint={tr('Dopisywane do polecenia przy każdym starcie komórki, np. --model opus.')}>
        <Input id={argsId} className="profile-args" aria-label={tr('argumenty CLI')} placeholder={tr('argumenty CLI')} value={profile.args} onChange={onChange} />
      </Field>
      <div className="profile-command" title={tr('Tym poleceniem startuje komórka')}>
        <span>{tr('Polecenie')}</span>
        <CodeBox label={tr('Tym poleceniem startuje komórka')}>{command}</CodeBox>
      </div>
    </div>
  );
}
