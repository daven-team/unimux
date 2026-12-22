/** Settings > Tryb Agent: how many agents other agents may start, and how deep (`settings.agentMode.caps`). */
import { normalizeAgentModeSettings, type AgentModeCaps } from '../../../shared/chat';
import { SettingRow, SettingsGroup } from '../components/SettingRow';
import { useI18n } from '../i18n';
import { NumberField } from '../ui';

/** What the fields offer: the ranges `normalizeAgentModeSettings` keeps. */
const RANGES = {
  perProject: { min: 1, max: 32 },
  maxDepth: { min: 0, max: 2 },
  perMinute: { min: 1, max: 60 },
  perDay: { min: 1, max: 1000 },
} as const satisfies Record<keyof AgentModeCaps, { min: number; max: number }>;

const fieldId = (key: keyof AgentModeCaps) => `settings-agent-mode-caps-${key}`;

export function SpawnCapsRows({ value, onChange }: { value: AgentModeCaps; onChange: (next: AgentModeCaps) => void }) {
  const { tr } = useI18n();
  const number = (key: keyof AgentModeCaps) => (
    <NumberField id={fieldId(key)} className="agent-setting-number" value={value[key]} {...RANGES[key]}
      onChange={(n) => onChange(normalizeAgentModeSettings({ caps: { ...value, [key]: n } }).caps)} />
  );

  return <SettingsGroup title={tr('Agenci uruchamiani przez agentów')}
    description={tr('Limity dotyczą agentów uruchamianych przez agentów. Głębokość 2 zawsze wymaga Twojej zgody. Wstrzymanie automatyzacji wstrzymuje też uruchamianie.')}>
    <SettingRow rowId="capsPerProject" title={tr('Najwięcej agentów w projekcie')} htmlFor={fieldId('perProject')}>{number('perProject')}</SettingRow>
    <SettingRow rowId="capsMaxDepth" title={tr('Najgłębsze zagnieżdżenie')} htmlFor={fieldId('maxDepth')}>{number('maxDepth')}</SettingRow>
    <SettingRow rowId="capsPerMinute" title={tr('Uruchomień na minutę')} htmlFor={fieldId('perMinute')}>{number('perMinute')}</SettingRow>
    <SettingRow rowId="capsPerDay" title={tr('Uruchomień na dzień')} htmlFor={fieldId('perDay')}>{number('perDay')}</SettingRow>
  </SettingsGroup>;
}
