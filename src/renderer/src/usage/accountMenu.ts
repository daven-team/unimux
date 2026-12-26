// What the user can do with one AI account, the same wherever it stands: the limits card, the Usage page and the page of its
// provider. The actions themselves, with their questions and answers, are in shell/usageActions.ts.
import type { ProviderId } from '../../../shared/providers';
import { adoptCopyOffered, cardState, claudeLoginActions, diagnosticLabel, loginEndNotice, makeMainOffered, removableCardState, usageDiagnostics, usageErrorKind, type ProviderUsage, type UsageProvider, type UsageState } from '../../../shared/usage';
import { openAccountSettings } from '../components/UsageAutoSwitch';
import type { useI18n } from '../i18n';
import { ADOPT_LABEL, codexMakeMainOffered, openAuth, type AccountActions } from '../shell/usageActions';
import { toast, useStore } from '../store';
import type { MenuItem } from '../ui/types';

type Tr = ReturnType<typeof useI18n>['tr'];

/** Whether accounts of this provider can be exchanged here: on macOS Claude keeps its tokens in the Keychain. */
export const canExchange = (provider: ProviderId): boolean => provider === 'codex' || (provider === 'claude' && claudeLoginActions(window.mc.platform, true).managedAccounts);

/** Whether this account can be switched to. Without a sign-in and a config of Claude Code the exchange is refused. */
export const switchOffered = (usage: ProviderUsage, state: UsageState): boolean =>
  (makeMainOffered(usage) && canExchange('claude') && !state.noClaudeConfig) || codexMakeMainOffered(usage);

/** Whether the app has a login of this provider at all, beyond the place where one could be. */
const signedIn = (state: UsageState, provider: ProviderId) => state.providers.filter((u) => u.provider === provider && u.status !== 'signedOut');

/** "Dodaj konto" and "Przełączanie kont…": what concerns every account of a provider. */
export function providerMenu(provider: UsageProvider, actions: AccountActions, tr: Tr, away: () => void): MenuItem[] {
  const { usage } = actions;
  const accounts = signedIn(usage, provider);
  // On macOS a second Claude account has no place to be saved in.
  const target = provider === 'claude' ? claudeLoginActions(window.mc.platform, accounts.some((u) => u.active)).menu : accounts.length ? 'new' : 'main';
  return [
    ...(target ? [{
      id: 'add', label: tr('Dodaj konto'), testId: 'usage-add',
      // No Claude login can be saved while accounts.json is read-only: the notice above the accounts says so.
      disabled: provider === 'claude' && !!usage.accountsReadOnly,
      onSelect: () => { away(); openAuth(provider, { type: target }); },
    }] : []),
    ...(canExchange(provider) ? [{ id: 'switching', label: tr('Przełączanie kont…'), testId: `usage-switcher-settings-${provider}`, onSelect: () => { away(); openAccountSettings(); } }] : []),
  ];
}

/** The menu of one account; `away` runs before an action that opens a window or a question. */
export function accountMenu(usage: ProviderUsage, actions: AccountActions, tr: Tr, now: number, away: () => void): MenuItem[] {
  const { provider } = usage;
  const isBusy = actions.swapping !== null;
  const state = cardState(usage);
  const accounts = signedIn(actions.usage, provider);
  // The account in use offers the one with the most left once another saved account of its provider is there.
  const canSwitchBest = usage.active && accounts.some((other) => other.managed && !other.active) && canExchange(provider);
  // A saved Claude account whose sign-in cannot be renewed (server limits, rejected renewal, a copy another program or an outside
  // switch holds) must never leave the user stuck: signing in again is always offered. Not on access denied (403): the sign-in is valid.
  const kind = usageErrorKind(usage.error);
  const isHeldElsewhere = usage.heldBy === 'cswap' || usage.heldBy === 'switched-out';
  const isSaved = !!usage.managed && !usage.active;
  const canRelogin = (isSaved && provider === 'claude' && state !== 'expired' && usage.status !== 'forbidden'
    && (kind === 'refreshLimited' || kind === 'refresh' || isHeldElsewhere) && canExchange('claude'))
    // A saved Codex copy can always be signed in again (into its own profile).
    || (provider === 'codex' && isSaved && state !== 'expired')
    // 1.2.6: a login that ends soon (or ended) can be renewed by signing in again before it stops working.
    || (state !== 'lapsed' && !!loginEndNotice(usage, now) && (!isSaved || canExchange('claude')));
  const copyDiagnostics = () => {
    const savedIndex = accounts.filter((u) => u.managed).indexOf(usage) + 1;
    window.mc.clipboardWrite(usageDiagnostics(usage, Date.now(), diagnosticLabel(usage, savedIndex), useStore.getState().s.settings.usageIntervalMinutes));
    toast(tr('Skopiowano diagnostykę.'));
  };
  return [
    ...(canSwitchBest ? [{ id: 'best', label: tr('Przełącz na konto, na którym zostało najwięcej'), testId: 'switcher-best', disabled: isBusy, onSelect: () => void actions.switchBest(provider) }] : []),
    // Refused by its server, it has another button in its row: this one is not hidden, only not in front.
    ...(state === 'denied' && switchOffered(usage, actions.usage) ? [{ id: 'switch', label: tr('Przełącz na {to}', { to: usage.email || tr('to konto') }), testId: `usage-menu-switch-${usage.accountId}`, disabled: isBusy, onSelect: () => { away(); void actions.makeMain(usage); } }] : []),
    ...(adoptCopyOffered(usage) && canExchange('claude') ? [{ id: 'adopt', label: tr(ADOPT_LABEL), disabled: isBusy, onSelect: () => { away(); void actions.adoptCopy(usage); } }] : []),
    ...(canRelogin ? [{ id: 'relogin', label: tr('Zaloguj ponownie to konto'), disabled: isBusy, onSelect: () => { away(); actions.relogin(usage); } }] : []),
    { id: 'diagnostics', label: tr('Skopiuj diagnostykę'), onSelect: copyDiagnostics },
    ...(usage.managed || removableCardState(state) ? [{ id: 'remove', label: tr('Usuń konto'), danger: true, disabled: !!usage.managed && isBusy, onSelect: () => { away(); actions.removeCard(usage); } }] : []),
  ];
}
