// The accounts of Claude and Codex: the page "Konta i limity" of Settings, and the list on the page of a provider. The settings
// keep how much of a limit was used; what is left shows, like everywhere (percentLeft).
import { useContext, useId, useState, type ReactNode } from 'react';
import { SettingDisclosure, SettingRow, SettingsCard, SettingsGroup, SettingsHomeContext, SettingsTargetContext } from './SettingRow';
import { PercentSlider } from './PercentSlider';
import { THRESHOLD_MAX, THRESHOLD_MIN, type LimitAlertSettings, type LimitWindowAlert } from '../../../shared/alerts';
import { AUTO_SWITCH_COOLDOWNS, enableAutoSwitch, isCodexLeftOut, strategyOf, type AutoSwitchSettings } from '../../../shared/autoSwitch';
import { cardState, claudeLoginActions, formatAge, orgTag, planName, unpaidSubscription, USAGE_INTERVALS_MINUTES, type ProviderUsage, type UsageProvider } from '../../../shared/usage';
import { accountLeft } from '../../../shared/usageRings';
import { loginResumeOn } from '../../../shared/loginResume';
import { updateSettings } from '../../../shared/state';
import { useUsage } from '../usage';
import { accountMenu, canExchange, switchOffered } from '../usage/accountMenu';
import { RingsOff } from '../usage/RingsOff';
import { needsWayOut, WayOutButton } from '../usage/WayOutButton';
import { openAccountSettings, switchAccounts } from './UsageAutoSwitch';
import { useI18n } from '../i18n';
import { DetailRow } from '../providers/DetailRow';
import { openSettings } from '../settings/openSettings';
import { useAccountActions } from '../shell/usageActions';
import { AccountGroups } from './AccountGroups';
import { setUi, update, useStore } from '../store';
import { useWaitClock } from '../waitClock';
import { Badge, Button, Item, PanelList, Select, Switch } from '../ui';
import { MoreButton } from '../ui/MoreButton';

type Window = 'fiveHour' | 'sevenDay';
const WINDOWS: readonly Window[] = ['fiveHour', 'sevenDay'];

/** A switch over two limits that are both left out does nothing: it shows as off, and turning it on takes both. */
const isOnAnywhere = (group: { enabled: boolean } & Record<Window, LimitWindowAlert>): boolean => group.enabled && WINDOWS.some((id) => group[id].enabled);
const withWindows = (group: Record<Window, LimitWindowAlert>): Partial<Record<Window, LimitWindowAlert>> =>
  (WINDOWS.some((id) => group[id].enabled) ? {} : { fiveHour: { ...group.fiveHour, enabled: true }, sevenDay: { ...group.sevenDay, enabled: true } });

/** The whole page, or with `provider` (the provider's own page) only that provider's accounts. */
export function AccountsSettings({ provider }: { provider?: UsageProvider } = {}) {
  return provider ? <ProviderAccounts provider={provider} /> : <AllAccountsSettings />;
}

/** The rows that stand in the open; a link or a hit of the search that leads to another one opens the rest. */
const OPEN_ROWS: readonly string[] = ['switch-enabled', 'switch-codex', 'switch-mode', 'switch-sessions', 'account-groups', 'account-groups-add', 'limits-enabled'];

/** "Zaawansowane" of the page: closed, until it is opened by hand or for the row a link leads to. */
function Advanced({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  const bodyId = useId();
  const target = useContext(SettingsTargetContext);
  const [isOpen, setOpen] = useState(false);
  // Once for each link: from then on it is closed and used like one opened by hand.
  const [followed, setFollowed] = useState<typeof target>(null);
  if (target !== followed) {
    setFollowed(target);
    if (target?.row && target.row !== 'accounts' && !OPEN_ROWS.includes(target.row)) setOpen(true);
  }
  return <>
    <SettingsCard><SettingDisclosure title={tr('Zaawansowane')} isOpen={isOpen} body={bodyId} testId="accounts-advanced" onToggle={() => setOpen(!isOpen)} /></SettingsCard>
    {isOpen && <div id={bodyId} className="settings-groups">{children}</div>}
  </>;
}

function AllAccountsSettings() {
  const { tr } = useI18n();
  const focusHome = useContext(SettingsHomeContext);
  const settings = useStore((st) => st.s.settings);
  const showAiUsage = settings.showAiUsage;
  const alertsOn = settings.alerts.enabled;
  const limits = settings.alerts.limits;
  const autoSwitch = settings.accountSwitch;
  const { providers: usageCards } = useUsage();
  // Until 1.3.0 the accounts of Codex had a switch of their own. Who left it off keeps that, whatever happens to the main one, and
  // the row stays while the page is open, so it does not vanish under the pointer.
  const isCodexApart = isCodexLeftOut(autoSwitch);
  const [hasCodexRow, setCodexRow] = useState(isCodexApart);
  if (isCodexApart && !hasCodexRow) setCodexRow(true);

  // Every edit reads the current state, so a slider saved after its pause never overwrites a change made in the meantime.
  const setLimits = (change: (current: LimitAlertSettings) => Partial<LimitAlertSettings>) =>
    update((st) => updateSettings(st, { alerts: { ...st.settings.alerts, limits: { ...st.settings.alerts.limits, ...change(st.settings.alerts.limits) } } }));
  const setAutoSwitch = (change: (current: AutoSwitchSettings) => Partial<AutoSwitchSettings>) =>
    update((st) => updateSettings(st, { accountSwitch: { ...st.settings.accountSwitch, ...change(st.settings.accountSwitch) } }));
  const autoPick = strategyOf(autoSwitch) === 'weekly-first' ? tr('Konto z najbliższym resetem tygodniowym') : tr('Konto, na którym zostało najwięcej');
  /** A threshold as what is left. */
  const slider = { min: 100 - THRESHOLD_MAX, max: 100 - THRESHOLD_MIN };
  const titleOf = (id: Window) => tr(id === 'fiveHour' ? 'Limit 5 godzin' : 'Limit 7 dni');
  const thresholdTitle = (id: Window) => tr(id === 'fiveHour' ? 'Limit 5 godzin: mniej niż' : 'Limit 7 dni: mniej niż');
  const isSwitching = isOnAnywhere(autoSwitch);
  const isWarning = isOnAnywhere(limits);
  /** The limits the warnings watch: only their numbers count in the one row. */
  const watched = WINDOWS.filter((id) => limits[id].enabled);
  const left = (id: Window) => 100 - limits[id].percent;
  /** One of two numbers with its limit, which stay on one line. */
  const leftWords = (id: Window) => `${left(id)}% (${tr(id === 'fiveHour' ? '5 godzin' : '7 dni')})`.replaceAll(' ', '\u00a0');
  const isApart = watched.length === 2 && left('fiveHour') !== left('sevenDay');

  /** The controls of one threshold row (`settings-<kind>-<id>`): the slider (any whole percent) and the window's own switch. */
  const thresholdControls = (kind: 'limit' | 'switch', id: Window) => {
    const title = titleOf(id);
    const config = kind === 'limit' ? limits[id] : autoSwitch[id];
    const set = (patch: Partial<LimitWindowAlert>) => {
      if (kind === 'limit') setLimits((current) => ({ [id]: { ...current[id], ...patch } }));
      else setAutoSwitch((current) => ({ [id]: { ...current[id], ...patch } }));
    };
    const label = `${tr(kind === 'limit' ? 'Ostrzegaj, gdy zostanie mniej niż' : 'Przełączaj, gdy zostanie mniej niż')}: ${title}`;
    return <>
      <PercentSlider id={`settings-${kind}-${id}-percent`} label={label} value={100 - config.percent} {...slider} disabled={!config.enabled}
        onCommit={(percent) => set({ percent: 100 - percent })} />
      <Switch id={`settings-${kind}-${id}`} label={title} checked={config.enabled} onChange={(enabled) => set({ enabled })} />
    </>;
  };

  /**
   * "Przełączaj na" and "Konto podstawowe" of one provider (`settings-switch-<field>-<provider>`): the accounts the app
   * knows (the saved choice stays listed).
   */
  const accountSelect = (provider: UsageProvider, field: 'target' | 'primary', none: string) => {
    const accounts = switchAccounts(usageCards, provider);
    const value = autoSwitch[field][provider] ?? '';
    const listed = value && !accounts.some((a) => a.key === value) ? [...accounts, { key: value, label: value }] : accounts;
    return <Select id={`settings-switch-${field}-${provider}`} value={value}
      onChange={(e) => { const key = e.target.value || undefined; setAutoSwitch((current) => ({ [field]: { ...current[field], [provider]: key } })); }}>
      <option value="">{none}</option>
      {listed.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
    </Select>;
  };

  return <>
    {/* The switcher has its own settings key and is not silenced by the alerts master switch; the warnings are notifications: that
        switch and the quiet hours still silence them. */}
    <SettingsCard>
      {!showAiUsage && <div className="setting-row"><RingsOff className="settings-note" onTurnedOn={focusHome} /></div>}
      <SettingRow rowId="switch-enabled" title={tr('Przełączaj konta, gdy skończy się limit')} htmlFor="settings-switch-enabled">
        <Switch id="settings-switch-enabled" label={tr('Przełączaj konta, gdy skończy się limit')} checked={isSwitching}
          onChange={(on) => setAutoSwitch((current) => (on ? { ...enableAutoSwitch(current, usageCards), ...withWindows(current), codex: current.codex || !hasCodexRow } : { enabled: false }))} />
      </SettingRow>
      {hasCodexRow && <SettingRow rowId="switch-codex" title={tr('Także konta Codex')} htmlFor="settings-switch-codex">
        <Switch id="settings-switch-codex" label={tr('Także konta Codex')} checked={autoSwitch.codex} onChange={(codex) => setAutoSwitch(() => ({ codex }))} />
      </SettingRow>}
      <SettingRow rowId="switch-mode" title={tr('Zanim przełączysz')} htmlFor="settings-switch-mode">
        <Select id="settings-switch-mode" value={autoSwitch.mode} onChange={(e) => { const mode = e.target.value === 'switch' ? 'switch' : 'ask'; setAutoSwitch(() => ({ mode })); }}>
          <option value="ask">{tr('Zapytaj')}</option>
          <option value="switch">{tr('Przełącz od razu')}</option>
        </Select>
      </SettingRow>
      <SettingRow rowId="switch-sessions" title={tr('Otwarte rozmowy Claude po zmianie konta')} htmlFor="settings-switch-sessions"
        hint={tr('Nowe konto zobaczy historię rozmów, które na nim idą dalej, także pliki, które Claude przeczytał.')}>
        <Select id="settings-switch-sessions" value={autoSwitch.sessions ?? 'ask'} onChange={(e) => { const sessions = e.target.value === 'continue' ? 'continue' as const : 'ask' as const; setAutoSwitch(() => ({ sessions })); }}>
          <option value="ask">{tr('Claude Code pyta w każdej')}</option>
          <option value="continue">{tr('Idą dalej na nowym koncie')}</option>
        </Select>
      </SettingRow>
      <SettingRow rowId="limits-enabled" title={tr('Ostrzegaj, gdy zostanie mniej niż')} htmlFor="settings-limits-enabled"
        hint={!alertsOn ? <>{tr('Powiadomienia są wyłączone, więc ostrzeżenia się nie pokażą.')} <Button variant="link" size="sm" onClick={() => openSettings('alerts', { row: 'alerts-enabled' })}>{tr('Otwórz ustawienia powiadomień')}</Button></> : undefined}>
        {/* One number for the limits it watches; two that differ (the first ones do) both show in words, until the slider is moved. */}
        <PercentSlider id="settings-limits-percent" label={tr('Ostrzegaj, gdy zostanie mniej niż')} value={left(watched[0] ?? 'fiveHour')} {...slider} disabled={!isWarning}
          text={isApart ? { shown: `${leftWords('fiveHour')}, ${leftWords('sevenDay')}`, heard: `${titleOf('fiveHour')}: ${left('fiveHour')}%, ${titleOf('sevenDay')}: ${left('sevenDay')}%` } : undefined}
          onCommit={(percent) => setLimits((current) => Object.fromEntries(WINDOWS.filter((id) => current[id].enabled).map((id) => [id, { ...current[id], percent: 100 - percent }])))} />
        <Switch id="settings-limits-enabled" label={tr('Ostrzegaj, gdy zostanie mniej niż')} checked={isWarning}
          onChange={(on) => setLimits((current) => (on ? { enabled: true, ...withWindows(current) } : { enabled: false }))} />
      </SettingRow>
    </SettingsCard>
    <AccountGroups />
    <Advanced>
      <SettingsGroup title={tr('Przełączanie')}>
        <SettingRow rowId="switch-fiveHour" title={thresholdTitle('fiveHour')} htmlFor="settings-switch-fiveHour">{thresholdControls('switch', 'fiveHour')}</SettingRow>
        <SettingRow rowId="switch-sevenDay" title={thresholdTitle('sevenDay')} htmlFor="settings-switch-sevenDay">{thresholdControls('switch', 'sevenDay')}</SettingRow>
        <SettingRow rowId="switch-cooldown" title={tr('Najwyżej jedno przełączenie na')} htmlFor="settings-switch-cooldown">
          <Select id="settings-switch-cooldown" value={String(autoSwitch.cooldownMinutes)} onChange={(e) => { const cooldownMinutes = Number(e.target.value); setAutoSwitch(() => ({ cooldownMinutes })); }}>
            {AUTO_SWITCH_COOLDOWNS.map((minutes) => <option key={minutes} value={String(minutes)}>{tr('{minutes} min', { minutes })}</option>)}
          </Select>
        </SettingRow>
        <SettingRow rowId="login-resume" title={tr('Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code')} htmlFor="settings-login-resume">
          <Switch id="settings-login-resume" label={tr('Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code')} checked={loginResumeOn(settings)} onChange={(resumeAfterLoginChange) => update((st) => updateSettings(st, { resumeAfterLoginChange }))} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={tr('Na jakie konto przełączać')}>
        {/* 1.2.6: one choice for Claude and Codex; the account with the most left is the default and is not written. */}
        <SettingRow rowId="switch-strategy" title={tr('Wybór konta')} htmlFor="settings-switch-strategy">
          <Select id="settings-switch-strategy" value={strategyOf(autoSwitch)} onChange={(e) => { const strategy = e.target.value === 'weekly-first' ? 'weekly-first' as const : undefined; setAutoSwitch(() => ({ strategy })); }}>
            <option value="room">{tr('Konto, na którym zostało najwięcej')}</option>
            <option value="weekly-first">{tr('Konto z najbliższym resetem tygodniowym')}</option>
          </Select>
        </SettingRow>
        <SettingRow rowId="switch-target-claude" title={`Claude: ${tr('Przełączaj na')}`} htmlFor="settings-switch-target-claude">{accountSelect('claude', 'target', autoPick)}</SettingRow>
        <SettingRow rowId="switch-primary-claude" title={`Claude: ${tr('Konto podstawowe')}`} htmlFor="settings-switch-primary-claude">{accountSelect('claude', 'primary', tr('Brak'))}</SettingRow>
        {autoSwitch.codex && <SettingRow rowId="switch-target-codex" title={`Codex: ${tr('Przełączaj na')}`} htmlFor="settings-switch-target-codex">{accountSelect('codex', 'target', autoPick)}</SettingRow>}
        {autoSwitch.codex && <SettingRow rowId="switch-primary-codex" title={`Codex: ${tr('Konto podstawowe')}`} htmlFor="settings-switch-primary-codex">{accountSelect('codex', 'primary', tr('Brak'))}</SettingRow>}
        <SettingRow rowId="switch-return" title={tr('Wracaj na konto podstawowe po resecie')} htmlFor="settings-switch-return">
          <Switch id="settings-switch-return" label={tr('Wracaj na konto podstawowe po resecie')} checked={autoSwitch.returnHome} onChange={(returnHome) => setAutoSwitch(() => ({ returnHome }))} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={tr('Ostrzeżenia')}>
        <SettingRow rowId="limit-fiveHour" title={thresholdTitle('fiveHour')} htmlFor="settings-limit-fiveHour">{thresholdControls('limit', 'fiveHour')}</SettingRow>
        <SettingRow rowId="limit-sevenDay" title={thresholdTitle('sevenDay')} htmlFor="settings-limit-sevenDay">{thresholdControls('limit', 'sevenDay')}</SettingRow>
        <SettingRow rowId="limits-resets" title={tr('Powiadom, gdy limit znowu jest dostępny')} htmlFor="settings-limits-resets">
          <Switch id="settings-limits-resets" label={tr('Powiadom, gdy limit znowu jest dostępny')} checked={limits.resets} onChange={(resets) => setLimits(() => ({ resets }))} />
        </SettingRow>
        <div className="setting-row"><Button testId="alert-test" disabled={!isWarning || !alertsOn} onClick={() => window.mc.testLimitAlert()}>{tr('Pokaż przykładowe ostrzeżenie')}</Button></div>
      </SettingsGroup>
      <SettingsGroup title={tr('Pierścienie limitów')}>
        <SettingRow rowId="ai-usage" title={tr('Pokazuj pierścienie limitów')} htmlFor="settings-ai-usage">
          <Switch id="settings-ai-usage" label={tr('Pokazuj pierścienie limitów')} checked={showAiUsage} onChange={(on) => update((st) => updateSettings(st, { showAiUsage: on }))} />
        </SettingRow>
        <SettingRow rowId="usage-interval" title={tr('Odświeżanie limitów')} htmlFor="settings-usage-interval">
          <Select id="settings-usage-interval" value={settings.usageIntervalMinutes}
            onChange={(e) => update((st) => updateSettings(st, { usageIntervalMinutes: Number(e.target.value) }))}>
            {USAGE_INTERVALS_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{tr('co {count} min', { count: minutes })}</option>)}
          </Select>
        </SettingRow>
      </SettingsGroup>
    </Advanced>
  </>;
}

const nothing = () => undefined;

/** The accounts of one provider on its page: what is left on each, the one way out when there is nothing to show, and its menu. */
function ProviderAccounts({ provider }: { provider: UsageProvider }) {
  const { tr } = useI18n();
  const focusHome = useContext(SettingsHomeContext);
  const isOn = useStore((st) => st.s.settings.showAiUsage);
  const actions = useAccountActions();
  const now = useWaitClock(isOn);
  const { providers: usageCards, accountsReadOnly } = actions.usage;
  const accounts = usageCards.filter((usage) => usage.provider === provider && usage.status !== 'signedOut');
  const hasMain = accounts.some((usage) => usage.active || !usage.managed);
  // The same offer as in the menu of the limits card.
  const login = provider === 'claude' ? claudeLoginActions(window.mc.platform, hasMain).menu : hasMain ? 'new' : 'main';

  /** What is left, or what stands in the way of knowing it. */
  const wordsOf = (usage: ProviderUsage): string => {
    const state = cardState(usage);
    if (state === 'expired') return tr('Logowanie wygasło');
    if (state === 'lapsed') return tr('Subskrypcja wygasła');
    if (state === 'denied') return tr(unpaidSubscription(usage) ? 'Subskrypcja nieopłacona' : 'Odmowa dostępu (HTTP 403)');
    if (state === 'apiKey') return tr('Codex: logowanie kluczem API, brak limitów.');
    const left = accountLeft(usage, now);
    if (left === null) return '?';
    const words = tr('Zostało {percent}%', { percent: left });
    // An older number never passes as a current one.
    return state === 'stale' || usage.source === 'log' ? `${words}, ${tr('sprzed {age}', { age: formatAge(now - usage.fetchedAt) })}` : words;
  };
  /** The one button of a row, as in the limits card. */
  const buttonOf = (usage: ProviderUsage): ReactNode => {
    const name = usage.email ?? '';
    if (needsWayOut(usage)) return <WayOutButton usage={usage} actions={actions} />;
    if (!switchOffered(usage, actions.usage)) return null;
    return <Button size="sm" loading={actions.swapping === usage.accountId} disabled={actions.swapping !== null} testId={`provider-account-use-${usage.accountId}`} aria-label={tr('Przełącz na {to}', { to: name || tr('to konto') })} onClick={() => void actions.makeMain(usage)}>{tr('Przełącz')}</Button>;
  };

  const addAccount = login && isOn && (
    <Button icon="plus" testId="provider-account-add" disabled={!!accountsReadOnly && login === 'new'} onClick={() => setUi({ modal: { kind: 'auth', provider, target: { type: login } } })}>{tr('Dodaj konto')}</Button>
  );
  return (
    <DetailRow title={tr('Konta')} action={addAccount || undefined} testId="provider-accounts">
      <div className="providers-form">
        {!isOn && <RingsOff className="providers-note" onTurnedOn={focusHome} />}
        {isOn && !accounts.length && <p className="providers-note">{tr('Zaloguj się, aby widzieć limity.')}</p>}
        {accounts.length > 0 && (
          <PanelList ariaLabel={tr('Konta')}>
            {accounts.map((usage) => (
              <Item
                key={usage.accountId}
                testId={`provider-account-${usage.accountId}`}
                title={usage.email || (provider === 'claude' ? 'Claude' : 'Codex')}
                description={[wordsOf(usage), orgTag(usage, accounts), planName(usage.plan)].filter(Boolean).join(' · ') || undefined}
                meta={usage.active && accounts.length > 1 ? <Badge>{tr('w użyciu')}</Badge> : undefined}
                keepsActions
                actions={<>
                  {buttonOf(usage)}
                  <MoreButton size="sm" label={`${tr('Menu konta')}: ${usage.email ?? ''}`} testId={`provider-account-menu-${usage.accountId}`} items={accountMenu(usage, actions, tr, now, nothing)} />
                </>}
              />
            ))}
          </PanelList>
        )}
        {canExchange(provider) && <div className="provider-accounts-more"><Button variant="link" size="sm" testId="provider-account-switching" onClick={() => openAccountSettings()}>{tr('Przełączanie kont…')}</Button></div>}
      </div>
    </DetailRow>
  );
}
