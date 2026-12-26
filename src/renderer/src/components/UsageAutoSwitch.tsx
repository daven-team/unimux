// 1.1.2: the automatic account switch outside its settings page: which accounts it can name, and the way to its settings.
import { accountKey } from '../../../shared/autoSwitch';
import type { ProviderUsage, UsageProvider } from '../../../shared/usage';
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

/** Settings at a row of the page "Konta i limity" (by default the switch of the accounts). */
export const openAccountSettings = (focus = 'settings-switch-enabled') => openSettings('providers', { focus });
