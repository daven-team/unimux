// 1.1.2: the "Konta i limity" settings section, named like the panel: the panel itself, the account switcher and the limit
// warnings (until 1.1.2 the last two lived under "Powiadomienia i dźwięki", the panel under "Agenci").
import { useId } from 'react';
import { Select } from './Select';
import { SettingRow, SettingsGroup } from './SettingRow';
import { PercentSlider } from './PercentSlider';
import type { LimitAlertSettings, LimitWindowAlert } from '../../../shared/alerts';
import { AUTO_SWITCH_COOLDOWNS, autoSwitchOn, enableAutoSwitch, strategyOf, type AutoSwitchSettings } from '../../../shared/autoSwitch';
import { claudeLoginActions, USAGE_INTERVALS_MINUTES, type UsageProvider } from '../../../shared/usage';
import { loginResumeOn } from '../../../shared/loginResume';
import { updateSettings } from '../../../shared/state';
import { useUsage } from '../usage';
import { switchAccounts } from './UsageAutoSwitch';
import { useI18n } from '../i18n';
import { setUi, update, useStore } from '../store';
import { Badge, Button, Card, Field, Item, PanelList, Select as UiSelect, Switch } from '../ui';

type Window = 'fiveHour' | 'sevenDay';

/** The whole section, or with `provider` (1.3.0, the provider's detail page) only that provider's accounts. */
export function AccountsSettings({ provider }: { provider?: UsageProvider } = {}) {
  return provider ? <ProviderAccounts provider={provider} /> : <AllAccountsSettings />;
}

function AllAccountsSettings() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const showAiUsage = settings.showAiUsage;
  const alertsOn = settings.alerts.enabled;
  const limits = settings.alerts.limits;
  const autoSwitch = settings.accountSwitch;
  const { providers: usageCards } = useUsage();

  // Every edit reads the current state, so a slider saved after its pause never overwrites a change made in the meantime.
  const setLimits = (change: (current: LimitAlertSettings) => Partial<LimitAlertSettings>) =>
    update((st) => updateSettings(st, { alerts: { ...st.settings.alerts, limits: { ...st.settings.alerts.limits, ...change(st.settings.alerts.limits) } } }));
  const setAutoSwitch = (change: (current: AutoSwitchSettings) => Partial<AutoSwitchSettings>) =>
    update((st) => updateSettings(st, { accountSwitch: { ...st.settings.accountSwitch, ...change(st.settings.accountSwitch) } }));
  const autoPick = strategyOf(autoSwitch) === 'weekly-first' ? tr('Konto z najbliższym resetem tygodniowym') : tr('Konto z największym zapasem');
  const notAvailable = showAiUsage ? undefined : tr('Działa tylko przy włączonym panelu „Konta i limity”.');

  /** The controls of one threshold row (`settings-<kind>-<id>`): the slider (any whole percent) and the window's own switch. */
  const thresholdControls = (kind: 'limit' | 'switch', id: Window, title: string) => {
    const config = kind === 'limit' ? limits[id] : autoSwitch[id];
    const set = (patch: Partial<LimitWindowAlert>) => {
      if (kind === 'limit') setLimits((current) => ({ [id]: { ...current[id], ...patch } }));
      else setAutoSwitch((current) => ({ [id]: { ...current[id], ...patch } }));
    };
    return <>
      <PercentSlider id={`settings-${kind}-${id}-percent`} label={tr('Próg: {window}', { window: title })} value={config.percent} disabled={!config.enabled}
        onCommit={(percent) => set({ percent })} />
      <input id={`settings-${kind}-${id}`} className="setting-switch" type="checkbox" role="switch" checked={config.enabled}
        onChange={(e) => set({ enabled: e.target.checked })} />
    </>;
  };

  /**
   * "Przełączaj na" and "Konto podstawowe" of one provider (`settings-switch-<field>-<provider>`): the accounts the panel
   * knows (the saved choice stays listed).
   */
  const accountSelect = (provider: UsageProvider, field: 'target' | 'primary', none: string) => {
    const accounts = switchAccounts(usageCards, provider);
    const value = autoSwitch[field][provider] ?? '';
    const listed = value && !accounts.some((a) => a.key === value) ? [...accounts, { key: value, label: value }] : accounts;
    return <Select id={`settings-switch-${field}-${provider}`} className="select" value={value}
      onChange={(e) => { const key = e.target.value || undefined; setAutoSwitch((current) => ({ [field]: { ...current[field], [provider]: key } })); }}>
      <option value="">{none}</option>
      {listed.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
    </Select>;
  };

  return <>
    <SettingsGroup title={tr('Panel boczny')}>
      <SettingRow rowId="ai-usage" title={tr('Pokazuj panel „Konta i limity”')} htmlFor="settings-ai-usage" hint={tr('Pasek zużycia limitów Claude i Codex w panelu bocznym.')}>
        <input id="settings-ai-usage" className="setting-switch" type="checkbox" role="switch" checked={showAiUsage} onChange={(e) => update((st) => updateSettings(st, { showAiUsage: e.target.checked }))} />
      </SettingRow>
      <SettingRow rowId="usage-interval" title={tr('Odświeżanie limitów')} htmlFor="settings-usage-interval" hint={tr('Jak często odświeżać zużycie limitów.')}>
        <Select id="settings-usage-interval" className="select" value={settings.usageIntervalMinutes}
          onChange={(e) => update((st) => updateSettings(st, { usageIntervalMinutes: Number(e.target.value) }))}>
          {USAGE_INTERVALS_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{tr('co {count} min', { count: minutes })}</option>)}
        </Select>
      </SettingRow>
    </SettingsGroup>
    {/* The switcher has its own settings key and is not silenced by the alerts master switch. */}
    <SettingsGroup title={tr('Switcher kont')} description={tr('Gdy konto główne przekroczy próg, aplikacja przełącza na wybrane konto albo na zapisane konto z największym zapasem (przy równym zapasie - z najwcześniejszym resetem): tylko z ważnym logowaniem, poniżej progów i takie, którego zasady cswap nie blokują. Nigdy w trakcie zamiany ani logowania, najwyżej raz na wybrany czas i nigdy z powrotem na konto opuszczone z powodu limitu przed jego resetem. Gdy żadne konto nie ma zapasu, konto główne zostaje, a aplikacja powie o tym raz. Otwarte sesje Claude działają dalej i przejmują nowe logowanie przy następnej wiadomości.')}>
      <SettingRow rowId="switch-enabled" title={tr('Przełączaj konto Claude automatycznie')} htmlFor="settings-switch-enabled" hint={notAvailable}>
        <input id="settings-switch-enabled" className="setting-switch" type="checkbox" role="switch" checked={autoSwitch.enabled} onChange={(e) => { const on = e.target.checked; update((st) => updateSettings(st, { accountSwitch: on ? enableAutoSwitch(st.settings.accountSwitch, usageCards) : { ...st.settings.accountSwitch, enabled: false } })); }} />
      </SettingRow>
      <SettingRow rowId="switch-fiveHour" title={tr('Limit 5-godzinny')} htmlFor="settings-switch-fiveHour">{thresholdControls('switch', 'fiveHour', tr('Limit 5-godzinny'))}</SettingRow>
      <SettingRow rowId="switch-sevenDay" title={tr('Limit 7-dniowy')} htmlFor="settings-switch-sevenDay">{thresholdControls('switch', 'sevenDay', tr('Limit 7-dniowy'))}</SettingRow>
      <SettingRow rowId="switch-mode" title={tr('Gdy jest konto z zapasem')} htmlFor="settings-switch-mode">
        <Select id="settings-switch-mode" className="select" value={autoSwitch.mode} onChange={(e) => { const mode = e.target.value === 'switch' ? 'switch' : 'ask'; setAutoSwitch(() => ({ mode })); }}>
          <option value="ask">{tr('Zapytaj w powiadomieniu')}</option>
          <option value="switch">{tr('Przełącz od razu')}</option>
        </Select>
      </SettingRow>
      {/* 1.2.6: one candidate choice for Claude and Codex; "most room" is the default and is not written. */}
      <SettingRow rowId="switch-strategy" title={tr('Wybór konta')} htmlFor="settings-switch-strategy" hint={tr('Dotyczy kont Claude i Codex, gdy kilka ma zapas. Najwcześniejszy reset tygodniowy najpierw zużywa limit, który i tak by przepadł (konto z co najmniej 10 punktami zapasu do progów ma pierwszeństwo). Konto wybrane w „Przełączaj na” zawsze wygrywa. Gdy konto główne wyczerpie limit, a wszystkie konta są ponad progami, aplikacja przełącza na konto z największym zapasem (co najmniej 3 punkty).')}>
        <Select id="settings-switch-strategy" className="select" value={strategyOf(autoSwitch)} onChange={(e) => { const strategy = e.target.value === 'weekly-first' ? 'weekly-first' as const : undefined; setAutoSwitch(() => ({ strategy })); }}>
          <option value="room">{tr('Najwięcej zapasu')}</option>
          <option value="weekly-first">{tr('Najpierw konto, którego limit tygodniowy resetuje się najwcześniej')}</option>
        </Select>
      </SettingRow>
      <SettingRow rowId="switch-target-claude" title={tr('Przełączaj na')} htmlFor="settings-switch-target-claude">{accountSelect('claude', 'target', autoPick)}</SettingRow>
      <SettingRow rowId="switch-primary-claude" title={tr('Konto podstawowe')} htmlFor="settings-switch-primary-claude">{accountSelect('claude', 'primary', tr('Brak'))}</SettingRow>
      <SettingRow rowId="switch-return" title={tr('Wracaj na konto podstawowe po resecie')} htmlFor="settings-switch-return" hint={tr('Gdy konto podstawowe opuszczone z powodu limitu znowu jest poniżej progów po swoim resecie.')}>
        <input id="settings-switch-return" className="setting-switch" type="checkbox" role="switch" checked={autoSwitch.returnHome} onChange={(e) => { const returnHome = e.target.checked; setAutoSwitch(() => ({ returnHome })); }} />
      </SettingRow>
      <SettingRow rowId="switch-cooldown" title={tr('Najwyżej jedno przełączenie na')} htmlFor="settings-switch-cooldown">
        <Select id="settings-switch-cooldown" className="select" value={String(autoSwitch.cooldownMinutes)} onChange={(e) => { const cooldownMinutes = Number(e.target.value); setAutoSwitch(() => ({ cooldownMinutes })); }}>
          {AUTO_SWITCH_COOLDOWNS.map((minutes) => <option key={minutes} value={String(minutes)}>{tr('{minutes} min', { minutes })}</option>)}
        </Select>
      </SettingRow>
      <SettingRow rowId="switch-codex" title={tr('Także konta Codex')} htmlFor="settings-switch-codex" hint={tr('Konta Codex zapisane w aplikacji. Otwarte sesje Codex mogą korzystać z poprzedniego konta, dopóki nie uruchomisz ich ponownie.')}>
        <input id="settings-switch-codex" className="setting-switch" type="checkbox" role="switch" checked={autoSwitch.codex} onChange={(e) => { const codex = e.target.checked; setAutoSwitch(() => ({ codex })); }} />
      </SettingRow>
      {autoSwitch.codex && <SettingRow rowId="switch-target-codex" title={`Codex: ${tr('Przełączaj na')}`} htmlFor="settings-switch-target-codex">{accountSelect('codex', 'target', autoPick)}</SettingRow>}
      {autoSwitch.codex && <SettingRow rowId="switch-primary-codex" title={`Codex: ${tr('Konto podstawowe')}`} htmlFor="settings-switch-primary-codex">{accountSelect('codex', 'primary', tr('Brak'))}</SettingRow>}
      <SettingRow rowId="login-resume" title={tr('Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code')} htmlFor="settings-login-resume" hint={tr('Gdy konto główne Claude zmieni się na konto z zapasem, aplikacja wyśle „continue” do sesji zatrzymanych na limicie: także gdy Claude Code pyta, czy czekać na reset limitu (aplikacja zamyka to pytanie klawiszem Esc), i gdy przerwał automatyczne wznowienie. Tylko gdy w sesji nic nie wpisano i nie czeka inne pytanie.')}>
        <input id="settings-login-resume" className="setting-switch" type="checkbox" role="switch" checked={loginResumeOn(settings)} onChange={(e) => { const resumeAfterLoginChange = e.target.checked; update((st) => updateSettings(st, { resumeAfterLoginChange })); }} />
      </SettingRow>
    </SettingsGroup>
    {/* The warnings are notifications: the alerts master switch and quiet hours (Powiadomienia i dźwięki) still silence them. */}
    <SettingsGroup title={tr('Ostrzeżenia o limitach')} description={tr('Powiadomienie systemowe, gdy konto Claude lub Codex wykorzysta wybraną część limitu: raz na konto, okno i okres limitu, także po ponownym uruchomieniu aplikacji. Nie dotyczy kont z wygasłym logowaniem. Kliknięcie otwiera panel „Konta i limity”. Obowiązują główny przełącznik i godziny ciszy z sekcji „Powiadomienia i dźwięki”.')}>
      <SettingRow rowId="limits-enabled" title={tr('Ostrzeżenia o limitach')} htmlFor="settings-limits-enabled"
        hint={!alertsOn ? tr('Powiadomienia są wyłączone w sekcji „Powiadomienia i dźwięki”, więc ostrzeżenia się nie pokażą.') : notAvailable}>
        <button type="button" data-testid="alert-test" className="btn alert-test" disabled={!limits.enabled || !alertsOn} aria-label={tr('Test: {event}', { event: tr('Ostrzeżenia o limitach') })} onClick={() => window.mc.testLimitAlert()}>{tr('Test')}</button>
        <input id="settings-limits-enabled" className="setting-switch" type="checkbox" role="switch" checked={limits.enabled} onChange={(e) => { const enabled = e.target.checked; setLimits(() => ({ enabled })); }} />
      </SettingRow>
      <SettingRow rowId="limit-fiveHour" title={tr('Limit 5-godzinny')} htmlFor="settings-limit-fiveHour">{thresholdControls('limit', 'fiveHour', tr('Limit 5-godzinny'))}</SettingRow>
      <SettingRow rowId="limit-sevenDay" title={tr('Limit 7-dniowy')} htmlFor="settings-limit-sevenDay">{thresholdControls('limit', 'sevenDay', tr('Limit 7-dniowy'))}</SettingRow>
      <SettingRow rowId="limits-resets" title={tr('Powiadom, gdy limit znowu jest dostępny')} htmlFor="settings-limits-resets" hint={tr('Po resecie okna, które przekroczyło próg.')}>
        <input id="settings-limits-resets" className="setting-switch" type="checkbox" role="switch" checked={limits.resets} onChange={(e) => { const resets = e.target.checked; setLimits(() => ({ resets })); }} />
      </SettingRow>
    </SettingsGroup>
  </>;
}

/** 1.3.0: the accounts of one provider the limits panel knows, a sign-in button and the provider's part of the switcher. */
function ProviderAccounts({ provider }: { provider: UsageProvider }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { providers: usageCards, accountsReadOnly } = useUsage();
  const autoSwitch = settings.accountSwitch;
  const accounts = usageCards.filter((usage) => usage.provider === provider && usage.status !== 'signedOut');
  const hasMain = accounts.some((usage) => usage.active || !usage.managed);
  // The same offer as the "+" menu of the limits panel.
  const login = provider === 'claude' ? claudeLoginActions(window.mc.platform, hasMain).menu : hasMain ? 'new' : 'main';
  // The switcher looks at Codex accounts only while it is on itself (the switch of the Claude page) and watches a limit.
  const codexReady = autoSwitchOn({ ...autoSwitch, codex: true }, 'codex');
  const blocked = provider === 'codex' && !codexReady
    ? tr(autoSwitch.enabled ? 'Najpierw włącz próg limitu 5-godzinnego lub 7-dniowego w sekcji „Konta i limity”.' : 'Najpierw włącz automatyczne przełączanie konta na stronie dostawcy Claude Code. Bez niego konta Codex się nie przełączają.')
    : null;
  const on = provider === 'claude' ? autoSwitch.enabled : autoSwitch.codex && codexReady;
  const switchLabel = tr(provider === 'claude' ? 'Przełączaj konto Claude automatycznie' : 'Przełączaj konto Codex automatycznie');
  const blockedId = useId();
  const setOn = (next: boolean) => update((st) => {
    const current = st.settings.accountSwitch;
    if (provider === 'codex') return updateSettings(st, { accountSwitch: { ...current, codex: next } });
    return updateSettings(st, { accountSwitch: next ? enableAutoSwitch(current, usageCards) : { ...current, enabled: false } });
  });
  const autoPick = strategyOf(autoSwitch) === 'weekly-first' ? tr('Konto z najbliższym resetem tygodniowym') : tr('Konto z największym zapasem');
  const known = switchAccounts(usageCards, provider);

  /** The account the switcher goes to, or comes back to (a saved choice the panel no longer knows stays listed). */
  const choice = (field: 'target' | 'primary', label: string, none: string) => {
    const value = autoSwitch[field][provider] ?? '';
    return (
      <Field label={label}>
        <UiSelect value={value} onChange={(e) => {
          const key = e.target.value || undefined;
          update((st) => updateSettings(st, { accountSwitch: { ...st.settings.accountSwitch, [field]: { ...st.settings.accountSwitch[field], [provider]: key } } }));
        }}>
          <option value="">{none}</option>
          {value && !known.some((a) => a.key === value) && <option value={value}>{value}</option>}
          {known.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </UiSelect>
      </Field>
    );
  };

  const addAccount = login && settings.showAiUsage && (
    <Button size="sm" icon="plus" testId="provider-account-add" disabled={!!accountsReadOnly && login === 'new'} onClick={() => setUi({ modal: { kind: 'auth', provider, target: { type: login } } })}>{tr('Dodaj konto')}</Button>
  );
  return (
    <Card title={tr('Konta')} actions={addAccount || undefined} testId="provider-accounts">
      <div className="providers-form">
        {!settings.showAiUsage && <p className="providers-note">{tr('Działa tylko przy włączonym panelu „Konta i limity”.')}</p>}
        {settings.showAiUsage && !accounts.length && <p className="providers-note">{tr('Brak podłączonych kont. Dodaj konto, aby zobaczyć limity.')}</p>}
        {accounts.length > 0 && (
          <PanelList ariaLabel={tr('Konta')}>
            {accounts.map((usage) => (
              <Item
                key={usage.accountId}
                title={usage.email || (provider === 'claude' ? 'Claude' : 'Codex')}
                description={usage.org}
                meta={<>
                  {usage.plan ? <Badge>{usage.plan}</Badge> : null}
                  {usage.active ? <Badge tone="accent">{tr('główne')}</Badge> : null}
                </>}
              />
            ))}
          </PanelList>
        )}
        <div className="providers-toggle">
          <span>{switchLabel}</span>
          <Switch checked={on} disabled={!!blocked} label={switchLabel} aria-describedby={blocked ? blockedId : undefined} testId="provider-account-switch" onChange={setOn} />
        </div>
        {blocked && <p id={blockedId} className="providers-note">{blocked}</p>}
        {on && <>
          {choice('target', tr('Przełączaj na'), autoPick)}
          {choice('primary', tr('Konto podstawowe'), tr('Brak'))}
        </>}
      </div>
    </Card>
  );
}
