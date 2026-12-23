// What the user can do with the AI accounts of the limits (1.3.0, plan 03 SH-3; until then part of the limits panel): make an
// account the main one, switch to the one with the most room, renew, sign in again and remove, each with its confirmation and
// toast. The hover card of the limit rings and the command palette use it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import type { LoginTarget } from '../../../shared/accounts';
import type { ProviderId } from '../../../shared/providers';
import { swapErrorKey, swapErrorText } from '../../../shared/swapMessages';
import { effectivePercent, removedCardKey, withoutRemovedCards, type ProviderUsage, type UsageProvider, type UsageState } from '../../../shared/usage';
import { useI18n } from '../i18n';
import { askChoice, getS, setUi, toast } from '../store';
import { useHoldBusy } from '../ui/Spinner';
import { useUsage } from '../usage';
import { openRailPage } from './railPins';

export const ACCOUNT_NAMES: Record<UsageProvider, string> = { claude: 'Claude', codex: 'Codex' };
export const ADOPT_LABEL = 'Odświeżaj tę kopię w unimuxie';
const ADOPT_BODY = 'Od teraz unimux będzie sam odnawiał tę kopię logowania.\n\nTo bezpieczne, jeśli logowano się do tego konta w unimuxie. Jeśli kopia pochodzi z „Ustaw jako główne” w starszej wersji, cswap może stracić swój token dla tego konta - wtedy wystarczy raz zalogować się do niego ponownie w cswap.\n\n„Zaloguj ponownie” pozostaje dostępne dla logowań, które naprawdę wygasły.';
const ADOPT_FAILED = 'Nie udało się zmienić sposobu odnawiania tej kopii.';
const ADOPT_LIVE = 'To konto jest teraz zalogowane w Claude Code - jego logowanie odnawia Claude Code, nie unimux.';
const ADOPT_READ_ONLY = 'Nie można teraz zmieniać kont: pliku kont aplikacji nie da się bezpiecznie odczytać (szczegóły w panelu limitów).';
const READ_ONLY_REMOVE = 'Nie można teraz usuwać kont: pliku kont aplikacji nie da się bezpiecznie odczytać (szczegóły w panelu limitów).';
const LIVE_REMOVE = 'Konta głównego nie można usunąć. Najpierw ustaw jako główne inne konto.';
/** The record id of a saved card (`claude:<id>` / `codex:<id>`). */
export const recordId = (usage: ProviderUsage) => usage.accountId.replace(/^(claude|codex):/, '');

/** 1.1.2: "make main" of a saved Codex card: a valid copy that is not the live login and not switched out elsewhere. */
export function codexMakeMainOffered(usage: Pick<ProviderUsage, 'provider' | 'managed' | 'active' | 'heldBy' | 'status'>): boolean {
  return usage.provider === 'codex' && !!usage.managed && !usage.active && !usage.heldBy && usage.status !== 'expired' && usage.status !== 'elsewhere' && usage.status !== 'signedOut';
}

/** Removes a saved Claude account (or a set-aside copy of one); refusals are told in a toast. */
async function removeSaved(id: string, tr: ReturnType<typeof useI18n>['tr'], provider: UsageProvider = 'claude'): Promise<void> {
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

/** 1.1.2: "switch now to the account with the most room" (limits panel and palette); the outcome is told in a toast. */
export async function switchToBest(provider: UsageProvider, tr: ReturnType<typeof useI18n>['tr']): Promise<void> {
  try {
    const result = await window.mc.switchToBest(provider);
    if (result.ok) toast(tr('Konto główne: {email}', { email: result.email ?? ACCOUNT_NAMES[provider] }));
    else if (result.error === 'noTarget') toast(tr('Żadne inne zapisane konto {provider} nie ma teraz więcej zapasu niż konto główne.', { provider: ACCOUNT_NAMES[provider] }));
    else { const text = swapErrorText({ error: result.error, email: result.email }); toast(tr(text.key, text.params), 'error'); }
  } catch {
    toast(tr('Nie udało się zmienić konta głównego.'), 'error');
  }
}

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
 * Shows the limits from outside the rail (a clicked limit warning): the hover card of a ring, as the Usage page has costs
 * but no limits. That page only when the rings are off. `provider` is the one the warning is about.
 */
export function showLimits(provider?: ProviderId): void {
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
  const [swapping, setSwapping] = useState<string | null>(null);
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
    if (target.provider === 'codex') { await makeMainCodex(target); return; }
    const main = providers.find((usage) => usage.provider === 'claude' && usage.active);
    const current = main?.email || tr('obecne konto główne');
    const name = target.email || ACCOUNT_NAMES.claude;
    const exhausted = target.windows.some((window) => effectivePercent(window, Date.now()) >= 100);
    // The main sign-in expired or is gone: there is nothing to save, the swap simply puts the chosen account in its place.
    const noMainLogin = !main || main.status === 'expired' || main.status === 'signedOut';
    const body = (noMainLogin
      ? tr('Obecne konto główne ({current}) nie ma ważnego logowania, więc nie ma czego zapisywać. Wybrane konto stanie się głównym logowaniem Claude Code. Otwarte sesje Claude zwykle przejmują nowe logowanie przy następnej wiadomości - sesję, która tego nie zrobi, wystarczy zrestartować lub wznowić.', { current })
      : tr('Logowanie obecnego konta głównego ({current}) zostanie zapisane na jego karcie, a wybrane konto stanie się głównym logowaniem Claude Code. Na czas zamiany aplikacja blokuje pliki logowania tak samo jak Claude Code. Otwarte sesje Claude zwykle przejmują nowe logowanie przy następnej wiadomości - sesję, która tego nie zrobi, wystarczy zrestartować lub wznowić.', { current }))
      + (exhausted ? `\n\n${tr('Limity tego konta są wyczerpane (100%), więc sesje mogą nie działać do czasu resetu.')}` : '');
    const choice = await askChoice(tr('Ustawić {name} jako konto główne?', { name }), body, [{ label: tr('Ustaw jako główne'), value: 'yes', primary: true }]);
    if (choice !== 'yes') return;
    setSwapping(target.accountId);
    try {
      const result = await window.mc.makeMainAccount(target.accountId.replace(/^claude:/, ''));
      if (result.ok) toast(result.email ? tr('Konto główne: {email}', { email: result.email }) : tr('Zmieniono konto główne.'));
      // The texts name the account: the main process' e-mail, else the card's.
      else { const text = swapErrorText({ error: result.error, email: result.email ?? target.email }); toast(tr(text.key, text.params), 'error'); }
    } catch {
      toast(tr('Nie udało się zmienić konta głównego.'), 'error');
    } finally {
      if (alive.current) setSwapping(null);
    }
  };
  const makeMainCodex = async (target: ProviderUsage) => {
    const main = providers.find((usage) => usage.provider === 'codex' && usage.active);
    const current = main?.email || tr('obecne konto główne');
    const name = target.email || ACCOUNT_NAMES.codex;
    const choice = await askChoice(tr('Ustawić {name} jako konto główne?', { name }),
      tr('Logowanie obecnego konta głównego Codex ({current}) zostanie zapisane na jego karcie, a logowanie wybranego konta trafi do folderu Codex. Sesje, historia i ustawienia Codex zostają bez zmian. Otwarte sesje Codex mogą korzystać z poprzedniego konta, dopóki nie uruchomisz ich ponownie.', { current }),
      [{ label: tr('Ustaw jako główne'), value: 'yes', primary: true }]);
    if (choice !== 'yes') return;
    setSwapping(target.accountId);
    try {
      const result = await window.mc.makeMainCodexAccount(recordId(target));
      if (result.ok) toast(result.email ? tr('Konto główne: {email}', { email: result.email }) : tr('Zmieniono konto główne.'));
      else { const text = swapErrorText({ error: result.error, email: result.email ?? target.email }); toast(tr(text.key, text.params), 'error'); }
    } catch {
      toast(tr('Nie udało się zmienić konta głównego.'), 'error');
    } finally {
      if (alive.current) setSwapping(null);
    }
  };
  const switchBest = async (provider: UsageProvider): Promise<void> => {
    if (swapping !== null) return;
    const main = providers.find((usage) => usage.provider === provider && usage.active);
    setSwapping(main?.accountId ?? `${provider}:best`);
    try { await switchToBest(provider, tr); } finally { if (alive.current) setSwapping(null); }
  };
  const acceptOffer = async (): Promise<void> => {
    if (swapping !== null || !switchOffer) return;
    setSwapping(switchOffer.to);
    try {
      const result = await window.mc.acceptSwitchOffer();
      if (result.ok) toast(tr('Konto główne: {email}', { email: result.email ?? switchOffer.toEmail ?? ACCOUNT_NAMES[switchOffer.provider] }));
      else { const text = swapErrorText({ error: result.error, email: result.email ?? switchOffer.toEmail }); toast(tr(text.key, text.params), 'error'); }
    } catch {
      toast(tr('Nie udało się zmienić konta głównego.'), 'error');
    } finally {
      if (alive.current) setSwapping(null);
    }
  };
  const removeCard = (u: ProviderUsage): void => {
    void (async () => {
      const choice = await askChoice(
        tr('Usunąć konto {name}?', { name: u.email || ACCOUNT_NAMES[u.provider] }),
        // 1.2.5: an expired main login (Claude Code's or Codex CLI's own) offers "Usuń konto" too: its card goes.
        u.managed ? tr('Logowanie zostanie usunięte z aplikacji. Samo konto pozostaje bez zmian.')
          : tr('Karta zniknie z panelu. Samo logowanie pozostaje bez zmian, a karta wróci, gdy zalogujesz się ponownie.'),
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
