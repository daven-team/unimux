// What the user can do with the AI accounts (1.3.0, plan 03 SH-3; until then part of the limits panel): use another
// account, switch to the one with the most left, renew, sign in again and remove, each with its confirmation and
// toast. The limits card, the Usage page, the page of a provider and the command palette use it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import type { LoginTarget } from '../../../shared/accounts';
import type { AccountGroup } from '../../../shared/accountGroups';
import type { ProviderId } from '../../../shared/providers';
import { updateSettings } from '../../../shared/state';
import { swapErrorKey, swapErrorText } from '../../../shared/swapMessages';
import { cardState, effectivePercent, removedCardKey, withoutRemovedCards, type ProviderUsage, type UsageProvider, type UsageState } from '../../../shared/usage';
import { useI18n } from '../i18n';
import { askChoice, getS, setUi, toast, update } from '../store';
import { leaveSettings } from '../settings/openSettings';
import { useHoldBusy } from '../ui/Spinner';
import { useUsage } from '../usage';
import { openRailPage } from './railPins';

type Tr = ReturnType<typeof useI18n>['tr'];

export const ACCOUNT_NAMES: Record<UsageProvider, string> = { claude: 'Claude', codex: 'Codex' };
export const ADOPT_LABEL = 'Odświeżaj tę kopię w unimuxie';
const ADOPT_BODY = 'Od teraz unimux będzie sam odnawiać logowanie tego konta.\n\nJeśli tego samego logowania używa też inny program, może on poprosić o ponowne zalogowanie.';
const ADOPT_FAILED = 'Nie udało się zmienić sposobu odnawiania tej kopii.';
const ADOPT_LIVE = 'To konto jest teraz zalogowane w Claude Code - jego logowanie odnawia Claude Code, nie unimux.';
const ADOPT_READ_ONLY = 'Nie można teraz zmieniać kont: pliku kont aplikacji nie da się bezpiecznie odczytać (szczegóły na stronie Użycie).';
const READ_ONLY_REMOVE = 'Nie można teraz usuwać kont: pliku kont aplikacji nie da się bezpiecznie odczytać (szczegóły na stronie Użycie).';
const LIVE_REMOVE = 'Nie można usunąć konta, które jest w użyciu. Najpierw przełącz na inne.';
/** The record id of a saved card (`claude:<id>` / `codex:<id>`). */
export const recordId = (usage: ProviderUsage) => usage.accountId.replace(/^(claude|codex):/, '');

/** The program that signs in with these accounts. */
const PROGRAMS: Record<UsageProvider, string> = { claude: 'Claude Code', codex: 'Codex' };

/** 1.1.2: whether a saved Codex card can be switched to: a valid copy that is not the live login and not switched out elsewhere. */
export function codexMakeMainOffered(usage: Pick<ProviderUsage, 'provider' | 'managed' | 'active' | 'heldBy' | 'status'>): boolean {
  return usage.provider === 'codex' && !!usage.managed && !usage.active && !usage.heldBy && usage.status !== 'expired' && usage.status !== 'elsewhere' && usage.status !== 'signedOut';
}

/** Removes a saved Claude account (or a set-aside copy of one); refusals are told in a toast. */
async function removeSaved(id: string, tr: Tr, provider: UsageProvider = 'claude'): Promise<void> {
  try {
    if (provider === 'codex') {
      const result = await window.mc.removeCodexAccount(id);
      if (!result.ok && result.error) toast(result.error === 'readOnly' ? tr(READ_ONLY_REMOVE) : tr(swapErrorKey(result.error)), 'error');
      return;
    }
    const result = await window.mc.removeAccount(id);
    if (!result.ok && result.error) toast(result.error === 'readOnly' ? tr(READ_ONLY_REMOVE) : result.error === 'live' ? tr(LIVE_REMOVE) : tr(swapErrorKey(result.error)), 'error');
  } catch { /* the next usage refresh shows the real state */ }
}

/** Which account the program uses from now on. */
const toastSwitched = (provider: UsageProvider, email: string | undefined, tr: Tr): void =>
  void toast(email ? tr('{program} używa teraz konta {email}', { program: PROGRAMS[provider], email }) : tr('{program} używa teraz tego konta', { program: PROGRAMS[provider] }));

/** The account whose swap is running, or null. One for the whole window: every view with accounts shows it and locks its buttons. */
const useSwap = create<{ swapping: string | null }>(() => ({ swapping: null }));

/** Runs one swap at a time; `accountId` is the account that shows it. */
async function runSwap(accountId: string, act: () => Promise<void>): Promise<void> {
  if (useSwap.getState().swapping !== null) return;
  useSwap.setState({ swapping: accountId });
  try { await act(); } finally { useSwap.setState({ swapping: null }); }
}

/** Uses one account from now on, and tells how that went. */
const swapTo = (accountId: string, provider: UsageProvider, email: string | undefined, act: () => Promise<{ ok: boolean; error?: string; email?: string }>, tr: Tr): Promise<void> => runSwap(accountId, async () => {
  try {
    const result = await act();
    // The texts name the account: the e-mail of the answer, else the card's.
    if (result.ok) { toastSwitched(provider, result.email ?? email, tr); return; }
    const text = swapErrorText({ error: result.error, email: result.email ?? email });
    toast(tr(text.key, text.params), 'error');
  } catch {
    toast(tr('Nie udało się zmienić konta.'), 'error');
  }
});

const SESSIONS_NOTE = 'Rozmowy otwarte w Claude Code mogą przejść na nowe konto bez pytania w każdej z nich. Nowe konto zobaczy wtedy ich historię, także pliki, które Claude przeczytał. Ten wybór zostaje na później, a zmienisz go w Ustawieniach, na stronie Konta i limity.';

const setSessions = (sessions: 'continue' | 'ask'): void =>
  update((st) => updateSettings(st, { accountSwitch: { ...st.settings.accountSwitch, sessions } }));

/** 1.3.1: before the first change of the Claude account the user says once what happens to the open conversations. False: they closed the question. */
async function sessionsChosen(provider: UsageProvider, tr: Tr): Promise<boolean> {
  if (provider !== 'claude' || getS().settings.accountSwitch.sessions) return true;
  const choice = await askChoice(tr('Zabrać otwarte rozmowy na nowe konto?'), tr(SESSIONS_NOTE), [
    { label: tr('Zabierz rozmowy'), value: 'continue', primary: true, testId: 'sessions-continue' },
    { label: tr('Niech Claude Code pyta'), value: 'ask', testId: 'sessions-ask' },
  ]);
  if (choice !== 'continue' && choice !== 'ask') return false;
  setSessions(choice);
  return true;
}

/** 1.3.1: an account of the group takes over, unless one of them is in use already. `onChosen`: right before that, when the user did not close the question. */
export function useGroupNow(): (group: AccountGroup, onChosen: () => void) => Promise<void> {
  const { tr } = useI18n();
  return async ({ id, provider }, onChosen) => {
    if (!await sessionsChosen(provider, tr)) return;
    onChosen();
    await runSwap(`group:${id}`, async () => {
      try {
        const result = await window.mc.useAccountGroup(provider, id);
        if (result.ok) { if (result.email) toastSwitched(provider, result.email, tr); return; }
        if (result.error === 'noTarget') { toast(tr('Na wszystkich kontach z tej grupy skończył się limit, więc konto zostaje bez zmian.')); return; }
        const text = swapErrorText({ error: result.error, email: result.email });
        toast(tr(text.key, text.params), 'error');
      } catch {
        toast(tr('Nie udało się zmienić konta.'), 'error');
      }
    });
  };
}

/** 1.1.2: "switch now to the account with the most left" (account menu and palette); the outcome is told in a toast. */
export const switchToBest = (provider: UsageProvider, tr: Tr, shownAt = `${provider}:best`): Promise<void> => runSwap(shownAt, async () => {
  if (!await sessionsChosen(provider, tr)) return;
  try {
    const result = await window.mc.switchToBest(provider);
    if (result.ok) toastSwitched(provider, result.email, tr);
    else if (result.error === 'noTarget') toast(tr('Na żadnym innym koncie {provider} nie zostało teraz więcej niż na tym w użyciu.', { provider: ACCOUNT_NAMES[provider] }));
    else { const text = swapErrorText({ error: result.error, email: result.email }); toast(tr(text.key, text.params), 'error'); }
  } catch {
    toast(tr('Nie udało się zmienić konta.'), 'error');
  }
});

export const openAuth = (provider: UsageProvider, target: LoginTarget) => setUi({ modal: { kind: 'auth', provider, target } });

/** The login target that renews this account. */
function reloginTarget(usage: ProviderUsage): LoginTarget {
  return usage.managed && !usage.active ? { type: 'account', id: recordId(usage) } : { type: 'main' };
}

/** 1.2.5: the keys of the expired main-login cards taken off the limits (removedCardKey), remembered across restarts. */
const REMOVED_CARDS_KEY = 'mc.usage.removedCards';
function readRemovedCards(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(REMOVED_CARDS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string').slice(0, 50) : [];
  } catch { return []; }
}
const useRemovedCards = create<{ removed: string[] }>(() => ({ removed: readRemovedCards() }));
function setRemovedCards(removed: string[]): void {
  useRemovedCards.setState({ removed });
  try { localStorage.setItem(REMOVED_CARDS_KEY, JSON.stringify(removed)); } catch { /* kept for this run */ }
}

/**
 * Counts the requests to show the limits (showLimits). On each the rail opens the card of the ring with `provider`, or of its
 * most critical ring when there is none.
 */
export const useCardRequest = create<{ seq: number; provider?: ProviderId }>(() => ({ seq: 0 }));

/**
 * Shows the limits from outside the rail (a clicked limit warning): the hover card of a ring. The Usage page
 * only when the rings are off. `provider` is the one the warning is about.
 */
export function showLimits(provider?: ProviderId): void {
  leaveSettings();
  if (getS().settings.showAiUsage || !openRailPage('usage')) useCardRequest.setState(({ seq }) => ({ seq: seq + 1, provider }));
}

export interface AccountActions {
  /** The accounts and notices the actions work on, without the cards the user removed. */
  usage: UsageState;
  makeMain(u: ProviderUsage): Promise<void>;
  switchBest(provider: UsageProvider): Promise<void>;
  acceptOffer(): Promise<void>;
  refresh(): Promise<void>;
  /** A refresh is running (held for a moment, so its spinner never just flashes). */
  refreshing: boolean;
  /** The account whose swap is running (every card is locked meanwhile), or null. */
  swapping: string | null;
  /** An interrupted swap blocks further ones until the user has checked the accounts and cleared the warning. */
  swapPending: boolean;
  clearWarning(): Promise<void>;
  /** Removes a saved account; the card of a main login only leaves the limits (the login is not the app's to delete). */
  removeCard(u: ProviderUsage): void;
  /** Removes a set-aside copy of a saved Claude account, or with `whole` the set-aside account itself. */
  removeCopy(recordId: string | undefined, email: string | undefined, whole?: boolean): Promise<void>;
  relogin(u: ProviderUsage): void;
  adoptCopy(u: ProviderUsage): Promise<void>;
}

export function useAccountActions(): AccountActions {
  const { tr } = useI18n();
  const state = useUsage();
  const removedCards = useRemovedCards((s) => s.removed);
  const { providers, switchOffer } = state;
  const [refreshing, setRefreshing] = useState(false);
  const spinning = useHoldBusy(refreshing, 700);
  const swapping = useSwap((s) => s.swapping);
  const [swapPending, setSwapPending] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const view = useMemo(() => withoutRemovedCards(providers, removedCards), [providers, removedCards]);
  const usage = useMemo<UsageState>(() => ({ ...state, providers: view.cards }), [state, view]);
  // A removed card whose login works again (or that another account signed in to) is forgotten, so it shows next time too.
  const staleRemoved = providers.length > 0 && view.removed.length !== removedCards.length;
  useEffect(() => { if (staleRemoved) setRemovedCards(view.removed); }, [staleRemoved, view.removed]);
  useEffect(() => {
    void window.mc.swapPending().then((pending) => { if (alive.current) setSwapPending(pending); }).catch(() => undefined);
    return window.mc.on('accounts:swapPending', (pending) => { if (alive.current) setSwapPending(pending); });
  }, []);

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try { await window.mc.refreshUsage(); } catch { /* the next scheduled refresh retries */ } finally { if (alive.current) setRefreshing(false); }
  };
  const clearWarning = async (): Promise<void> => {
    const choice = await askChoice(
      tr('Wyczyścić ostrzeżenie?'),
      tr('Kopia awaryjna poprzedniej zamiany (z danymi logowania) zostanie usunięta na stałe, a zamiany kont zostaną odblokowane. Zrób to dopiero po sprawdzeniu, że oba konta działają.'),
      [{ label: tr('Wyczyść ostrzeżenie'), value: 'yes', danger: true }],
    );
    if (choice !== 'yes') return;
    try {
      const result = await window.mc.clearSwapPending();
      if (result.ok) { if (alive.current) setSwapPending(false); }
      // The recovery of an interrupted activation waits for Claude Code's locks and keeps its backups until it is done.
      else if (result.error === 'locked') toast(tr('Claude Code trzyma teraz blokady plików logowania. Aplikacja sama ponawia naprawę przerwanej zamiany - spróbuj wyczyścić ostrzeżenie za chwilę.'));
      else toast(tr('Nie udało się wyczyścić ostrzeżenia.'), 'error');
    } catch {
      toast(tr('Nie udało się wyczyścić ostrzeżenia.'), 'error');
    }
  };
  const makeMain = async (target: ProviderUsage): Promise<void> => {
    if (swapping !== null) return;
    const isClaude = target.provider === 'claude';
    const { sessions } = getS().settings.accountSwitch;
    const main = providers.find((usage) => usage.provider === target.provider && usage.active);
    const current = main?.email || tr('obecnego konta');
    const name = target.email || ACCOUNT_NAMES[target.provider];
    // What happens to the sign-in in use: it is saved, unless it expired. With nobody signed in there is nothing to tell.
    const saved = !main || main.status === 'signedOut' ? null : isClaude && main.status === 'expired'
      ? tr('Logowanie {current} wygasło, więc nie zostanie zapisane.', { current })
      : tr('Logowanie {current} zostanie zapisane.', { current });
    const body = [
      [tr('{program} będzie używać tego konta.', { program: PROGRAMS[target.provider] }), saved].filter(Boolean).join(' '),
      tr(isClaude ? sessions === undefined ? SESSIONS_NOTE : sessions === 'continue' ? 'Otwarte rozmowy Claude przejdą na to konto razem z historią.' : 'Claude Code zapyta w każdej otwartej rozmowie, czy prowadzić ją dalej na tym koncie.' : 'Otwarte sesje Codex zostają na poprzednim koncie, dopóki nie uruchomisz ich ponownie.'),
      isClaude && target.windows.some((window) => effectivePercent(window, Date.now()) >= 100) && tr('Na tym koncie nic nie zostało z limitu, więc sesje mogą nie działać do resetu.'),
      cardState(target) === 'denied' && tr('Serwer odmawia teraz temu kontu dostępu, więc sesje mogą nie działać.'),
    ].filter(Boolean).join('\n\n');
    const choice = await askChoice(tr('Przełączyć na {name}?', { name }), body, isClaude && sessions === undefined
      ? [{ label: tr('Przełącz i zabierz rozmowy'), value: 'continue', primary: true, testId: 'sessions-continue' }, { label: tr('Przełącz, niech Claude Code pyta'), value: 'ask', testId: 'sessions-ask' }]
      : [{ label: tr('Przełącz'), value: 'yes', primary: true }]);
    if (choice !== 'yes' && choice !== 'continue' && choice !== 'ask') return;
    if (choice !== 'yes') setSessions(choice);
    await swapTo(target.accountId, target.provider, target.email, () => (isClaude ? window.mc.makeMainAccount(recordId(target)) : window.mc.makeMainCodexAccount(recordId(target))), tr);
  };
  const switchBest = (provider: UsageProvider): Promise<void> => switchToBest(provider, tr, providers.find((usage) => usage.provider === provider && usage.active)?.accountId);
  const acceptOffer = async (): Promise<void> => {
    if (switchOffer && await sessionsChosen(switchOffer.provider, tr)) await swapTo(switchOffer.to, switchOffer.provider, switchOffer.toEmail, () => window.mc.acceptSwitchOffer(), tr);
  };
  const removeCard = (u: ProviderUsage): void => {
    void (async () => {
      const choice = await askChoice(
        tr('Usunąć konto {name}?', { name: u.email || ACCOUNT_NAMES[u.provider] }),
        // 1.2.5: an expired main login (Claude Code's or Codex CLI's own) offers "Usuń konto" too: its card goes.
        u.managed ? tr('Logowanie zostanie usunięte z aplikacji. Samo konto pozostaje bez zmian.')
          : tr('Konto zniknie z listy limitów. Samo logowanie pozostaje bez zmian, a konto wróci, gdy zalogujesz się ponownie.'),
        [{ label: tr('Usuń konto'), value: 'yes', danger: true }],
      );
      if (choice !== 'yes') return;
      if (u.managed) await removeSaved(recordId(u), tr, u.provider);
      else setRemovedCards([...useRemovedCards.getState().removed, removedCardKey(u)]);
    })();
  };
  // A second copy goes while the account's card stays; a set-aside card is the account's card itself ("Usuń konto").
  const removeCopy = async (id: string | undefined, email: string | undefined, whole = false): Promise<void> => {
    const name = email ?? ACCOUNT_NAMES.claude;
    const choice = whole
      ? await askChoice(tr('Usunąć konto {name}?', { name }), tr('Logowanie zostanie usunięte z aplikacji. Samo konto pozostaje bez zmian.'), [{ label: tr('Usuń konto'), value: 'yes', danger: true }])
      : await askChoice(tr('Usunąć kopię konta {name}?', { name }), tr('Kopia logowania zostanie usunięta z aplikacji. Konto i jego karta pozostają bez zmian.'), [{ label: tr('Usuń kopię'), value: 'yes', danger: true }]);
    if (choice !== 'yes' || !id) return;
    await removeSaved(id, tr);
  };
  // "Renew this copy in unimux": only after the user confirms; the main process checks the record again.
  const adoptCopy = async (usage: ProviderUsage): Promise<void> => {
    const name = usage.email || ACCOUNT_NAMES[usage.provider];
    const choice = await askChoice(tr('Odświeżać kopię konta {name} w unimuxie?', { name }), tr(ADOPT_BODY), [{ label: tr(ADOPT_LABEL), value: 'yes', primary: true }]);
    if (choice !== 'yes') return;
    try {
      const result = await window.mc.adoptAccountCopy(recordId(usage));
      if (result.ok) toast(tr('unimux odnawia teraz kopię konta {name}.', { name }));
      else if (result.error === 'readOnly') toast(tr(ADOPT_READ_ONLY), 'error');
      else if (result.error === 'live') toast(tr(ADOPT_LIVE), 'error');
      else if (result.error === 'busy' || result.error === 'pending') toast(tr(swapErrorKey(result.error)), 'error');
      else toast(tr(ADOPT_FAILED), 'error');
    } catch {
      toast(tr(ADOPT_FAILED), 'error');
    }
  };
  const relogin = (u: ProviderUsage): void => openAuth(u.provider, reloginTarget(u));

  return { usage, makeMain, switchBest, acceptOffer, refresh, refreshing: spinning, swapping, swapPending, clearWarning, removeCard, removeCopy, relogin, adoptCopy };
}
