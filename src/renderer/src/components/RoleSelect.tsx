import type { AgentRole } from '../../../shared/automation';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { delegationOf } from '../../../shared/delegation';
import { Button, openMenuAt } from '../ui';
import './roleSelect.css';

export function RoleSelect({ value, disabled, onChange }: { value?: AgentRole; disabled?: boolean; onChange: (role?: AgentRole) => void }) {
  const { tr } = useI18n();
  const delegation = delegationOf({ settings: { delegation: useStore((st) => st.s.settings.delegation) } });
  return (
    <Button testId="role-select" className="role-select" iconRight="chevron-down" aria-label={`${tr('Rola agenta')}: ${tr(value === 'coordinator' ? 'Koordynator' : value === 'worker' ? 'Wykonawca' : 'Bez roli')}`}
      aria-haspopup="menu" data-role={value ?? ''} disabled={disabled}
      onClick={(e) => openMenuAt(e.currentTarget, [
        { header: tr('Rola / MCP') },
        { id: 'none', label: tr('Bez roli'), checked: !value, onSelect: () => onChange(undefined) },
        { id: 'coordinator', label: tr('Koordynator'), checked: value === 'coordinator', onSelect: () => onChange('coordinator') },
        { id: 'worker', label: tr('Wykonawca'), checked: value === 'worker', onSelect: () => onChange('worker') },
        { separator: true },
        // 1.1.4: what a coordinator does on its own (Settings > Agenci).
        { header: delegation.mode === 'auto'
          ? tr('Koordynator sam deleguje duże zadania (do {max} agentów)', { max: delegation.maxAgents })
          : tr('Koordynator deleguje tylko na prośbę') },
      ])}
    >
      {tr(value === 'coordinator' ? 'Koordynator' : value === 'worker' ? 'Wykonawca' : 'Bez roli')}
    </Button>
  );
}
