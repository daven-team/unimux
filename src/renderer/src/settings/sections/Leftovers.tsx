// Settings > Zaawansowane, last row: what the user had changed in an earlier version and has no row any more
// (shared/settingsLeftovers.ts). Closed by default; open, it shows the old controls. One button puts the defaults back.
import { useContext, useId, useState, type ReactNode } from 'react';
import { AGENT_MODE_RANGES, setAgentModeField } from '../../agent/agentModeSettings';
import { SettingRow, SettingsCard, SettingsTargetContext, useSettingsRowAttrs } from '../../components/SettingRow';
import { BAR_ITEM_LABELS, setBarItem, showBarEverywhere } from '../../components/ssh/SshStatusBar';
import { useI18n } from '../../i18n';
import { getS, update, useStore } from '../../store';
import { Button, Checkbox, Icon, NumberField, Select, Switch, toast } from '../../ui';
import { MAX_CELL_GAP, MIN_CELL_GAP, resolveAppearance } from '../../../../shared/appearance';
import type { AlertSettings } from '../../../../shared/alerts';
import { BACKGROUND_LOAD_MODES, normalizeBackgroundLoad, type BackgroundLoadMode } from '../../../../shared/backgroundLoad';
import { agentModeSettingsOf, normalizeAgentModeSettings, type AgentModeCaps, type AgentModeSettings } from '../../../../shared/chat';
import { memberWorktreesOn } from '../../../../shared/conductor';
import { delegationOf, normalizeDelegation } from '../../../../shared/delegation';
import type { MessageKey } from '../../../../shared/i18n';
import { changedLeftovers, LEFTOVERS, resetLeftovers, restoreLeftovers, type LeftoverId } from '../../../../shared/settingsLeftovers';
import { shownBarItems, SSH_BAR_ITEMS } from '../../../../shared/sshBar';
import { updateSettings } from '../../../../shared/state';
import type { Settings } from '../../../../shared/types';
import { normalizeUpdateMode } from '../../../../shared/updateMode';
import { normalizeStripScope } from '../../../../shared/workspaceOrder';

const CAP_RANGES = {
  capsPerProject: { key: 'perProject', min: 1, max: 32 },
  capsMaxDepth: { key: 'maxDepth', min: 0, max: 2 },
  capsPerMinute: { key: 'perMinute', min: 1, max: 60 },
  capsPerDay: { key: 'perDay', min: 1, max: 1000 },
} as const satisfies Partial<Record<LeftoverId, { key: keyof AgentModeCaps; min: number; max: number }>>;

const ALERT_KEYS = {
  'alert-focused': 'notifyWhenFocused',
  'alert-actions': 'notificationActions',
  'alert-flash': 'flashWindow',
  'taskbar-badge': 'taskbarBadge',
} as const satisfies Partial<Record<LeftoverId, keyof AlertSettings>>;

const BACKGROUND_LABEL: Record<BackgroundLoadMode, MessageKey> = { visible: 'Tylko widoczne (jak dotąd)', project: 'Zakładki aktywnego projektu', all: 'Wszystkie projekty' };

/** The old control of one row. */
function LeftoverControl({ id, title }: { id: LeftoverId; title: string }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agentMode = agentModeSettingsOf(settings);
  const controlId = `settings-${id}`;
  const set = (patch: Partial<Settings>) => update((st) => updateSettings(st, patch));
  const saveAgentMode = <K extends keyof AgentModeSettings>(key: K, value: AgentModeSettings[K]) => update((st) => ({ ...st, settings: setAgentModeField(st.settings, key, value) }));
  const toggle = (checked: boolean, onChange: (on: boolean) => void): ReactNode => <Switch id={controlId} label={title} checked={checked} onChange={onChange} />;
  const choice = <T extends string>(value: T, options: ReadonlyArray<readonly [T, MessageKey]>, onChange: (value: string) => void): ReactNode => (
    <Select id={controlId} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([option, label]) => <option key={option} value={option}>{tr(label)}</option>)}
    </Select>
  );

  switch (id) {
    case 'strip-scope':
      return choice(settings.stripScope, [['all', 'Wszystkich projektów'], ['project', 'Tylko aktywnego projektu']], (v) => set({ stripScope: normalizeStripScope(v) }));
    case 'updates':
      return choice(settings.updateMode, [['ask', 'Automatycznie'], ['manual', 'Ręcznie']], (v) => set({ updateMode: normalizeUpdateMode(v) }));
    case 'cellGap':
      return <NumberField id={controlId} className="setting-number" value={resolveAppearance(settings.appearance).cellGap} min={MIN_CELL_GAP} max={MAX_CELL_GAP} step={2} unit="px"
        onChange={(cellGap) => set({ appearance: { ...getS().settings.appearance, cellGap } })} />;
    case 'background-load':
      return choice(settings.backgroundLoad, BACKGROUND_LOAD_MODES.map((mode) => [mode, BACKGROUND_LABEL[mode]] as const), (v) => set({ backgroundLoad: normalizeBackgroundLoad(v) }));
    case 'alert-focused': case 'alert-actions': case 'alert-flash': case 'taskbar-badge': {
      const key = ALERT_KEYS[id];
      return toggle(settings.alerts[key], (on) => set({ alerts: { ...getS().settings.alerts, [key]: on } }));
    }
    case 'delegation-mode':
      return choice(delegationOf({ settings }).mode, [['auto', 'Sam, gdy się opłaca'], ['ask', 'Tylko na prośbę']], (mode) => set({ delegation: normalizeDelegation({ ...delegationOf(getS()), mode }) }));
    case 'memberWorktrees':
      return toggle(memberWorktreesOn(settings), (on) => set({ memberWorktrees: on ? undefined : false }));
    case 'maxLiveSessions': case 'idleStopMinutes': case 'approvalTimeoutMinutes': case 'archiveAfterDays':
      return <NumberField id={controlId} className="setting-number" value={agentMode[id]} {...AGENT_MODE_RANGES[id]} onChange={(n) => saveAgentMode(id, n)} />;
    case 'capsPerProject': case 'capsMaxDepth': case 'capsPerMinute': case 'capsPerDay': {
      const { key, min, max } = CAP_RANGES[id];
      return <NumberField id={controlId} className="setting-number" value={agentMode.caps[key]} min={min} max={max}
        onChange={(n) => saveAgentMode('caps', normalizeAgentModeSettings({ caps: { ...agentModeSettingsOf(getS().settings).caps, [key]: n } }).caps)} />;
    }
    case 'ssh-bar':
      return toggle(settings.sshStatusBar !== false, (on) => set({ sshStatusBar: on }));
    case 'bar-items': {
      const shown = new Set(shownBarItems(settings.sshStatusBarItems));
      return <span data-testid="ssh-bar-setting-items" className="ssh-bar-setting-items">
        {SSH_BAR_ITEMS.map((item) => (
          <Checkbox key={item} data-item={item} checked={shown.has(item)} disabled={shown.has(item) && shown.size === 1} onChange={(on) => setBarItem(item, on)} label={tr(BAR_ITEM_LABELS[item])} />
        ))}
      </span>;
    }
    case 'cells-with-the-bar-hidden':
      return <Button onClick={showBarEverywhere}>{tr('Pokaż we wszystkich')}</Button>;
    case 'ssh-autocomplete':
      return toggle(settings.sshAutocomplete !== false, (on) => set({ sshAutocomplete: on }));
    case 'ssh-path-complete':
      return toggle(settings.sshPathComplete !== false, (on) => set({ sshPathComplete: on }));
  }
}

export function Leftovers() {
  const { tr } = useI18n();
  const marks = useSettingsRowAttrs('leftovers');
  const target = useContext(SettingsTargetContext);
  const listId = useId();
  const state = useStore((st) => st.s);
  const platform = window.mc.platform;
  const changed = changedLeftovers(state, platform).map((row) => row.id);
  // A row put back by hand stays in the open list, so a control does not vanish under the pointer; null while it is closed.
  const [listed, setListed] = useState<readonly LeftoverId[] | null>(null);
  const isWanted = target !== null && changed.some((id) => id === target);
  const isOpen = listed !== null || isWanted;
  if (changed.length === 0 && listed === null) return null;
  const shown = LEFTOVERS.filter(({ id }) => changed.includes(id) || listed?.includes(id));

  const reset = () => {
    const before = getS();
    update((st) => resetLeftovers(st, platform));
    setListed(null);
    toast({ tone: 'ok', text: tr('Przywrócono domyślne'), action: { label: tr('Cofnij'), onClick: () => update((st) => restoreLeftovers(st, before, platform)) } });
  };

  return <SettingsCard>
    <div {...marks} className="setting-row">
      <Button variant="ghost" className="setting-disclosure" aria-expanded={isOpen} aria-controls={isOpen ? listId : undefined} onClick={() => setListed(isOpen ? null : changed)}>
        <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} />
        {tr('Ustawienia z poprzedniej wersji ({n})', { n: changed.length })}
      </Button>
      {changed.length > 0 && <div className="setting-control"><Button testId="settings-leftovers-reset" onClick={reset}>{tr('Przywróć domyślne')}</Button></div>}
    </div>
    {isOpen && <div id={listId} className="settings-rows setting-leftovers">
      {shown.map(({ id, titleKey }) => (
        <SettingRow key={id} rowId={id} title={tr(titleKey)} htmlFor={id === 'bar-items' || id === 'cells-with-the-bar-hidden' ? undefined : `settings-${id}`}>
          <LeftoverControl id={id} title={tr(titleKey)} />
        </SettingRow>
      ))}
    </div>}
  </SettingsCard>;
}
