// 1.1.2: the automatic account switch outside its settings section: which accounts it can name, its state per provider (the
// hover card of the limit rings, the provider's page) and the way to its settings.
import { accountKey, autoSwitchOn, autoSwitchStatus, enableAutoSwitch, type AutoSwitchSettings } from '../../../shared/autoSwitch';
import type { Translate } from '../../../shared/alertBurst';
import type { MessageKey } from '../../../shared/i18n';
import { updateSettings } from '../../../shared/state';
import { claudeLoginActions, type ProviderUsage, type UsageProvider } from '../../../shared/usage';
import { update } from '../store';
import { openSettings } from '../settings/openSettings';

const NAMES: Record<UsageProvider, string> = { claude: 'Claude', codex: 'Codex' };

/** The accounts of a provider the switch can name (main and saved, with an e-mail or card id), for the menus and settings. */
export function switchAccounts(providers: ProviderUsage[], provider: UsageProvider): Array<{ key: string; label: string }> {
  const seen = new Set<string>();
  return providers.filter((usage) => usage.provider === provider && usage.status !== 'signedOut' && (usage.active || usage.managed)).flatMap((usage) => {
    const key = accountKey(usage);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ key, label: usage.email || NAMES[provider] }];
  });
}

/** Whether the switch has anything to choose from for this provider here (a main and a saved account; Claude not on macOS). */
export function switchUseful(providers: ProviderUsage[], provider: UsageProvider): boolean {
  if (provider === 'claude' && !claudeLoginActions(window.mc.platform, true).managedAccounts) return false;
  return providers.some((u) => u.provider === provider && u.active) && providers.some((u) => u.provider === provider && u.managed && !u.active);
}

export const setAutoSwitch = (change: (current: AutoSwitchSettings) => AutoSwitchSettings) =>
  update((st) => updateSettings(st, { accountSwitch: change(st.settings.accountSwitch) }));

/** Settings at a row of the "Konta i limity" section (by default the switcher's). */
export const openAccountSettings = (focus = 'settings-switch-enabled') => openSettings('providers', { focus });

/** Whether the switcher watches a provider's accounts, and why its switch cannot be turned on now (a message key, else null). */
export function providerSwitch(settings: AutoSwitchSettings, provider: UsageProvider): { on: boolean; blocked: MessageKey | null } {
  if (provider === 'claude') return { on: settings.enabled, blocked: null };
  // The switcher looks at Codex accounts only while it is on itself (the switch of the Claude page) and watches a limit.
  if (autoSwitchOn({ ...settings, codex: true }, 'codex')) return { on: settings.codex, blocked: null };
  return {
    on: false,
    blocked: settings.enabled ? 'Najpierw włącz próg limitu 5-godzinnego lub 7-dniowego w sekcji „Konta i limity”.' : 'Najpierw włącz automatyczne przełączanie konta na stronie dostawcy Claude Code. Bez niego konta Codex się nie przełączają.',
  };
}

/** Turns the switcher on or off for a provider (`providers`: the accounts, for the primary account it returns to). */
export const setProviderSwitch = (provider: UsageProvider, on: boolean, providers: ProviderUsage[]): void =>
  setAutoSwitch((current) => (provider === 'codex' ? { ...current, codex: on } : on ? enableAutoSwitch(current, providers) : { ...current, enabled: false }));

/** What the switcher watches for a provider: the limits, where it switches to and where it goes back; '' while it is off. */
export function switcherSummary(settings: AutoSwitchSettings, provider: UsageProvider, providers: ProviderUsage[], away: Partial<Record<UsageProvider, string>> | undefined, tr: Translate): string {
  if (!autoSwitchOn(settings, provider)) return '';
  const limits = [settings.fiveHour.enabled ? `5 h ${settings.fiveHour.percent}%` : '', settings.sevenDay.enabled ? `7 d ${settings.sevenDay.percent}%` : ''].filter(Boolean).join(', ');
  const parts = [tr('pilnuje limitów: {limits}', { limits }), ...autoSwitchStatus(settings, provider, { away: away ?? {} }, tr).split(' · ').slice(1)];
  if (!switchUseful(providers, provider)) parts.push(tr('dodaj drugie konto, aby było na co przełączać'));
  return parts.join(' · ');
}
