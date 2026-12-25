// The hover card of a limit ring (1.3.0, plan 03 SH-3): the accounts of the ring's providers with every limit window, their
// extra usage and credits, what the accounts have to say (notices, an interrupted swap, an offered switch), the account menu,
// the switcher and the refresh button. Until 1.2.8 this was the limits panel (UsagePanel, SwitcherPopover).
import type { ReactNode } from 'react';
import { switchOfferText } from '../../../shared/autoSwitch';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { adoptCopyOffered, cardState, claudeLoginActions, diagnosticLabel, effectivePercent, formatDuration, limitWindowsOf, loginEndNotice, makeMainOffered, orgTag, removableCardState, unpaidSubscription, usageDiagnostics, usageErrorKind, windowUnknown, type ExtraUsage, type LimitWindow, type ProviderUsage, type UsageProvider, type UsageWindowKind } from '../../../shared/usage';
import { cswapNoteText, noticeText, setAsideText, usageErrorKey } from '../../../shared/usageMessages';
import { paceRemaining, type RingModel } from '../../../shared/usageRings';
import { openAccountSettings, providerSwitch, setProviderSwitch, switcherSummary } from '../components/UsageAutoSwitch';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Chip } from '../ui/Chip';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Meter } from '../ui/Meter';
import { BusyRing } from '../ui/Spinner';
import { Switch } from '../ui/Switch';
import type { MenuItem } from '../ui/types';
import { ACCOUNT_NAMES, ADOPT_LABEL, codexMakeMainOffered, openAuth, type AccountActions } from './usageActions';

/** The owner of the menus opened from the card (the card stays open under them). */
export const USAGE_MENU_OWNER = 'usage-card';

const DORMANT_NOTE = 'Token dostępu wygasł - Claude Code odświeży go przy najbliższym użyciu. Uruchom sesję Claude (albo wyślij wiadomość), a limity wrócą.';
const HELD_NOTE = {
  live: 'To konto jest teraz zalogowane w Claude Code - jego limity pokazuje karta oznaczona jako główna.',
  'switched-out': 'Przełączone poza aplikacją (cswap lub /login), więc aplikacja nie odnawia tej kopii.',
} as const;
const DORMANT_SHORT = 'Limity wrócą po następnej wiadomości w Claude.';
const UNKNOWN_NOTE = 'Okno limitu zresetowało się, a nowego odczytu jeszcze nie ma: zużycie nieznane.';
const FORBIDDEN_NOTE = 'Odmowa dostępu (HTTP 403), np. wygasła lub wstrzymana subskrypcja. Zaloguj się ponownie; jeśli to nie pomoże, usuń konto w menu karty.';
const FORBIDDEN_SHORT = 'Odmowa dostępu (HTTP 403)';
const UNPAID_NOTE = 'Subskrypcja tego konta jest nieopłacona, więc serwer odmawia limitów. Po opłaceniu faktury limity wrócą same (aplikacja sprawdza co pół godziny). Możesz też usunąć konto.';
const LAPSED_NOTE = 'Subskrypcja tego konta wygasła, więc nie ma limitów do pokazania. Aplikacja sprawdza ją co kilka godzin - po odnowieniu limity wrócą same. Możesz też usunąć konto.';
const CSWAP_NOTE = 'Kopię tego logowania ma też cswap, więc aplikacja jej nie odnawia.';
const CODEX_DORMANT = 'Token dostępu tej kopii wygasł. Codex odnowi go, gdy to konto będzie głównym - wtedy limity wrócą.';
const CODEX_OUTDATED = 'To konto przełączono poza aplikacją, więc ta kopia logowania może być nieaktualna. Zaloguj się do niego ponownie.';

const KIND_LABEL: Record<UsageWindowKind, MessageKey> = {
  '5h': '5 godz.', '7d': '7 dni', '7d-opus': '7 dni (Opus)', '7d-sonnet': '7 dni (Sonnet)', daily: 'Dziennie', monthly: 'Miesięcznie', credits: 'Kredyty',
};

/** The product name of a provider (the registry's), else its id. */
export const providerName = (id: ProviderId): string => PROVIDER_REGISTRY.find((d) => d.id === id)?.displayName ?? id;

export interface UsageHoverCardProps {
  /** The rings the card stands for: one, or every provider of the overflow ring. */
  rings: readonly RingModel[];
  actions: AccountActions;
  /** Limits reported by Agent-mode sessions, per provider. */
  extra: Readonly<Record<ProviderId, LimitWindow[]>>;
  now: number;
  /** Opens the Usage page; absent while that page is not there. */
  onOpenUsage?: () => void;
  /** Closes the card (an action opened a dialog, a sign-in or Settings). */
  onClose: () => void;
}

export function UsageHoverCard({ rings, actions, extra, now, onOpenUsage, onClose }: UsageHoverCardProps) {
  const { tr } = useI18n();
  return (
    <div className="shell-usage-card">
      {rings.map((ring) => <ProviderSection key={ring.provider} ring={ring} reported={extra[ring.provider] ?? []} actions={actions} now={now} onClose={onClose} />)}
      <div className="shell-usage-foot">
        <Button variant="ghost" size="sm" icon="refresh" loading={actions.refreshing} testId="usage-refresh" onClick={() => void actions.refresh()}>{tr('Odśwież')}</Button>
        <AddAccount actions={actions} onClose={onClose} />
        {onOpenUsage && <Button variant="link" size="sm" className="shell-usage-open" testId="usage-open" onClick={onOpenUsage}>{tr('Otwórz Użycie')}</Button>}
      </div>
    </div>
  );
}

/** "+": signs in another Claude or Codex account (the menu of the 1.2.8 panel). */
function AddAccount({ actions, onClose }: { actions: AccountActions; onClose: () => void }) {
  const { tr } = useI18n();
  const { providers, accountsReadOnly } = actions.usage;
  const signedIn = providers.filter((u) => u.status !== 'signedOut');
  const hasCodex = signedIn.some((u) => u.provider === 'codex');
  // On macOS Claude keeps its tokens in the Keychain, so isolated profiles cannot work there.
  const claude = claudeLoginActions(window.mc.platform, signedIn.some((u) => u.provider === 'claude' && u.active)).menu;
  const blocked = !!accountsReadOnly;
  const auth = (provider: UsageProvider, type: 'main' | 'new') => () => { onClose(); openAuth(provider, { type }); };
  const items: MenuItem[] = [
    ...(claude ? [{ id: 'claude', label: tr(claude === 'new' ? 'Dodaj konto Claude' : 'Zaloguj się do Claude'), disabled: blocked, onSelect: auth('claude', claude) }] : []),
    // No Claude login can be saved while accounts.json is read-only: the entry stays visible, disabled, with the reason.
    ...(claude && blocked ? [{ id: 'reason', label: tr('Niedostępne: pliku kont aplikacji nie da się bezpiecznie odczytać (szczegóły w panelu limitów).'), disabled: true }] : []),
    { id: 'codex', label: tr(hasCodex ? 'Dodaj konto Codex' : 'Zaloguj się do Codex'), onSelect: auth('codex', hasCodex ? 'new' : 'main') },
  ];
  return <IconButton icon="plus" size="sm" label={tr('Dodaj konto')} testId="usage-add" aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, items, { owner: USAGE_MENU_OWNER })} />;
}

function ProviderSection({ ring, reported, actions, now, onClose }: { ring: RingModel; reported: LimitWindow[]; actions: AccountActions; now: number; onClose: () => void }) {
  const { tr } = useI18n();
  const { provider } = ring;
  const cards = actions.usage.providers.filter((u) => u.provider === provider);
  // The numbers of the sessions show only while no account has its own (the ring reads them the same way).
  const windows = ring.accountId === null ? reported : [];
  const empty = !cards.length && !windows.length;
  return (
    <section className="shell-usage-provider" aria-label={providerName(provider)}>
      <ProviderNotices provider={provider} actions={actions} onClose={onClose} />
      {cards.map((usage) => <AccountBlock key={usage.accountId} usage={usage} cards={cards} actions={actions} now={now} onClose={onClose} />)}
      {windows.length > 0 && (
        <div className="shell-usage-account" data-testid={`usage-reported-${provider}`}>
          <div className="shell-usage-head"><ProviderIcon provider={provider} /><span className="shell-usage-name">{providerName(provider)}</span></div>
          {windows.map((window) => <WindowRow key={`${window.kind}:${window.label ?? ''}`} provider={provider} window={window} now={now} unknown={window.resetsAt > 0 && window.resetsAt * 1000 <= now} />)}
        </div>
      )}
      {empty && <p data-testid="usage-empty" className="shell-usage-note">{tr('Brak podłączonych kont. Dodaj konto, aby zobaczyć limity.')}</p>}
      {(provider === 'claude' || provider === 'codex') && cards.some((u) => u.status !== 'signedOut') && <SwitcherRow provider={provider} actions={actions} onClose={onClose} />}
    </section>
  );
}

/**
 * What the accounts have to say: an accounts.json that cannot be read safely, an interrupted swap, an offered switch, cards
 * set aside after a failed restore and the account notices (outside switches, set-aside copies, the upgrade).
 */
function ProviderNotices({ provider, actions, onClose }: { provider: ProviderId; actions: AccountActions; onClose: () => void }) {
  const { tr } = useI18n();
  const { notices = [], setAside = [], duplicateCopies = [], accountsReadOnly, switchOffer } = actions.usage;
  const offer = switchOffer?.provider === provider ? switchOffer : undefined;
  const claude = provider === 'claude';
  return (
    <>
      {claude && accountsReadOnly && (
        <Callout tone="danger" testId="usage-warning">
          {tr('Pliku kont aplikacji ({path}) nie da się bezpiecznie odczytać, więc aplikacja niczego w nim nie zapisuje. Do tego czasu nowych logowań nie można zapisać, a kont nie można usuwać. Napraw albo usuń ten plik i uruchom aplikację ponownie.', { path: accountsReadOnly })}
        </Callout>
      )}
      {claude && actions.swapPending && (
        <Callout tone="danger" testId="usage-warning" actions={<Button size="sm" onClick={() => { onClose(); void actions.clearWarning(); }}>{tr('Wyczyść ostrzeżenie')}</Button>}>
          {tr('Poprzednia zamiana kont została przerwana. Konta mogą wymagać ponownego zalogowania: sprawdź oba konta, a po wyczyszczeniu ostrzeżenia zaloguj się ponownie na każde, które przestało działać (logowanie Claude zawsze można wykonać od nowa). Do czasu wyczyszczenia ostrzeżenia kolejne zamiany są zablokowane.')}
        </Callout>
      )}
      {offer && (
        <Callout tone="info" testId="usage-switch-offer" actions={<>
          <Button size="sm" variant="primary" disabled={actions.swapping !== null} onClick={() => void actions.acceptOffer()}>{tr('Przełącz na {to}', { to: offer.toEmail ?? ACCOUNT_NAMES[offer.provider] })}</Button>
          <Button size="sm" variant="ghost" onClick={() => void window.mc.dismissSwitchOffer().catch(() => undefined)}>{tr('Ukryj')}</Button>
        </>}>
          {switchOfferText(offer, tr)}
        </Callout>
      )}
      {claude && setAside.map((card) => (
        <Callout key={card.recordId} tone="warning" testId="usage-warning" actions={<>
          <Button size="sm" onClick={() => { onClose(); openAuth('claude', { type: 'account', id: card.recordId }); }}>{tr('Zaloguj ponownie')}</Button>
          <Button size="sm" onClick={() => { onClose(); void actions.removeCopy(card.recordId, card.email, true); }}>{tr('Usuń konto')}</Button>
        </>}>
          {tr(setAsideText(card.restoring), { email: card.email ?? ACCOUNT_NAMES.claude })}
        </Callout>
      ))}
      {claude && notices.map((notice) => {
        const text = noticeText(notice, window.mc.platform);
        const copy = notice.kind === 'quarantined' && notice.recordId && duplicateCopies.includes(notice.recordId);
        return (
          <Callout key={notice.id} tone="info" testId="usage-notice" actions={<>
            {copy && <Button size="sm" onClick={() => { onClose(); void actions.removeCopy(notice.recordId, notice.email); }}>{tr('Usuń kopię')}</Button>}
            <Button size="sm" variant="ghost" onClick={() => void window.mc.dismissAccountNotice(notice.id).catch(() => undefined)}>{tr('Ukryj')}</Button>
          </>}>
            {tr(text.key, text.params)}
          </Callout>
        );
      })}
    </>
  );
}

/** A line with a bar: its name, the used percent ("?" when unknown) and an optional line of text under it. */
function MeterRow({ label, percent, pace, provider, title, children }: { label: string; percent: number | null; pace?: number; provider: ProviderId; title?: string; children?: ReactNode }) {
  return (
    <div className="shell-usage-row">
      <span className="shell-usage-label">{label}</span>
      <Meter value={percent ?? 0} tone="auto" provider={provider} size="sm" pace={pace} label={label} aria-valuetext={percent === null ? title ?? '?' : undefined} />
      <span className="shell-usage-percent" title={title}>{percent === null ? '?' : `${Math.round(percent)}%`}</span>
      {children && <span className="shell-usage-detail">{children}</span>}
    </div>
  );
}

function WindowRow({ provider, window: w, now, unknown }: { provider: ProviderId; window: LimitWindow; now: number; unknown: boolean }) {
  const { tr, language } = useI18n();
  const known = !unknown && Number.isFinite(w.usedPercent);
  const upcoming = w.resetsAt * 1000 > now;
  const at = new Date(w.resetsAt * 1000);
  const clock = w.kind === '5h'
    ? at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // The ring's pace is the share still ahead; the bar shows what is used, so its tick is the share that has passed.
  const ahead = known && upcoming ? paceRemaining(w, now) : null;
  return (
    <MeterRow label={w.label ?? tr(KIND_LABEL[w.kind])} provider={provider} title={known ? undefined : tr(UNKNOWN_NOTE)}
      percent={known ? effectivePercent({ id: w.kind, usedPercent: w.usedPercent, resetsAt: w.resetsAt }, now) : null}
      pace={ahead === null ? undefined : 100 - ahead}>
      {upcoming ? `${tr('reset {time}', { time: clock })} · ${tr('za {time}', { time: formatDuration(w.resetsAt - now / 1000) })}` : null}
    </MeterRow>
  );
}

/** Claude's paid usage beyond the plan and Codex credits, in the units the endpoints send. */
function ExtraRows({ provider, extra }: { provider: ProviderId; extra: ExtraUsage }) {
  const { tr, language } = useI18n();
  const number = (value: number) => value.toLocaleString(language, { maximumFractionDigits: 2 });
  const { overage, credits } = extra;
  const used = overage?.usedCredits ?? null;
  const limit = overage?.monthlyLimit ?? null;
  const share = overage?.utilization ?? (used !== null && limit ? (used / limit) * 100 : null);
  const amount = used === null ? null : limit === null ? number(used) : tr('{used} z {limit}', { used: number(used), limit: number(limit) });
  const balance = credits?.unlimited ? tr('Bez limitu') : credits && credits.balance !== null ? tr('Saldo: {balance}', { balance: number(credits.balance) }) : null;
  return (
    <>
      {overage?.enabled && share !== null && <MeterRow label={tr('Dodatkowe użycie')} provider={provider} percent={Math.min(100, Math.max(0, share))}>{amount}</MeterRow>}
      {overage?.enabled && share === null && amount !== null && <div className="shell-usage-line"><span className="shell-usage-label">{tr('Dodatkowe użycie')}</span><span>{amount}</span></div>}
      {balance !== null && <div className="shell-usage-line"><span className="shell-usage-label">{tr('Kredyty')}</span><span>{balance}</span></div>}
    </>
  );
}

/** One account: its name, plan and menu, then its limits, or one line (and at most one button) when it has none to show. */
function AccountBlock({ usage, cards, actions, now, onClose }: { usage: ProviderUsage; cards: ProviderUsage[]; actions: AccountActions; now: number; onClose: () => void }) {
  const { tr, language } = useI18n();
  const { provider } = usage;
  const { swapping } = actions;
  const busy = swapping !== null;
  // On macOS Claude keeps its tokens in the Keychain, so the main login cannot be exchanged there.
  const managedClaude = claudeLoginActions(window.mc.platform, true).managedAccounts;
  const vendor = ACCOUNT_NAMES[provider];
  const name = usage.email || vendor;
  const signedOut = usage.status === 'signedOut';
  // One of a few fixed states (cardState): the same situation always looks the same, whatever the reason behind it.
  const state = cardState(usage);
  const expired = state === 'expired';
  const removable = !signedOut && removableCardState(state);
  const dormant = usage.status === 'dormant';
  // 1.2.6: the stored Claude login ends within a week (or ended and the card does not say so yet).
  const loginEnd = state === 'lapsed' || signedOut ? undefined : loginEndNotice(usage, now);
  const org = orgTag(usage, cards);
  const signedIn = cards.filter((u) => u.status !== 'signedOut');
  /** Runs an action that opens a dialog or a sign-in: the card closes first. */
  const away = (action: () => void) => () => { onClose(); action(); };
  const relogin = away(() => actions.relogin(usage));
  const remove = away(() => actions.removeCard(usage));

  const kind = usageErrorKind(usage.error);
  // Temporary trouble (limits server, network, renewal) is told calmly; only an unknown or unreadable answer is shown as a warning.
  const calm = kind !== 'other' && kind !== 'parse';
  const retry = usage.retryAt !== undefined && usage.retryAt > now ? tr('za {time}', { time: formatDuration((usage.retryAt - now) / 1000) }) : tr('wkrótce');
  const failureText = tr(usageErrorKey(kind, provider), { name: vendor, retry });
  const reasonTitle = usage.error ? tr('Przyczyna techniczna: {code}', { code: usage.error }) : undefined;
  // Details of a state are a tooltip at most: the card itself shows one short line and, when expired, one button.
  const heldTitle = provider === 'codex' && usage.heldBy ? tr(CODEX_OUTDATED)
    : usage.heldBy === 'cswap' ? tr(cswapNoteText(usage.status) ?? CSWAP_NOTE) : usage.heldBy ? tr(HELD_NOTE[usage.heldBy]) : undefined;

  const menu = (): MenuItem[] => {
    // Without a sign-in and a config of Claude Code the exchange is refused: the main card offers to sign in.
    const canMakeMain = (makeMainOffered(usage) && managedClaude && !actions.usage.noClaudeConfig) || codexMakeMainOffered(usage);
    // The main card offers "switch to the account with the most room" once another saved account of its provider exists.
    const canSwitchBest = usage.active && signedIn.some((other) => other.managed && !other.active) && (provider === 'codex' || managedClaude);
    // A saved Claude account whose sign-in cannot be renewed (server limits, rejected renewal, a copy cswap or an outside switch
    // holds) must never leave the user stuck: signing in again is always offered. Not on access denied (403): the sign-in is valid.
    const heldElsewhere = usage.heldBy === 'cswap' || usage.heldBy === 'switched-out';
    const canRelogin = (usage.managed && !usage.active && provider === 'claude' && !expired && usage.status !== 'forbidden'
      && (kind === 'refreshLimited' || kind === 'refresh' || heldElsewhere) && managedClaude)
      // A saved Codex copy can always be signed in again (into its own profile).
      || (provider === 'codex' && !!usage.managed && !usage.active && !expired)
      // 1.2.6: a login that ends soon (or ended) can be renewed by signing in again before it stops working.
      || (!!loginEnd && (usage.managed && !usage.active ? managedClaude : true));
    const copyDiagnostics = () => {
      const savedIndex = signedIn.filter((u) => u.managed).indexOf(usage) + 1;
      window.mc.clipboardWrite(usageDiagnostics(usage, Date.now(), diagnosticLabel(usage, savedIndex), useStore.getState().s.settings.usageIntervalMinutes));
      toast(tr('Skopiowano diagnostykę.'));
    };
    return [
      ...(canMakeMain ? [{ id: 'main', label: tr('Ustaw jako główne'), disabled: busy, onSelect: away(() => void actions.makeMain(usage)) }] : []),
      ...(canSwitchBest ? [{ id: 'best', label: tr('Przełącz teraz na konto z największym zapasem'), testId: 'switcher-best', disabled: busy, onSelect: () => void actions.switchBest(provider) }] : []),
      ...(adoptCopyOffered(usage) && managedClaude ? [{ id: 'adopt', label: tr(ADOPT_LABEL), disabled: busy, onSelect: away(() => void actions.adoptCopy(usage)) }] : []),
      ...(canRelogin ? [{ id: 'relogin', label: tr('Zaloguj ponownie to konto'), disabled: busy, onSelect: relogin }] : []),
      { id: 'diagnostics', label: tr('Skopiuj diagnostykę'), onSelect: copyDiagnostics },
      ...(usage.managed || removable ? [{ id: 'remove', label: tr('Usuń konto'), danger: true, disabled: !!usage.managed && busy, onSelect: remove }] : []),
    ];
  };

  /** One line and at most one button: the same row for every state without numbers. */
  const row = (text: string, title: string | undefined, button?: ReactNode, warn = false) => (
    <div data-testid="usage-expired" className="shell-usage-state" title={title}>
      <span data-testid="usage-note" className={cx('shell-usage-note', warn && 'is-warning')}>{text}</span>
      {button}
    </div>
  );
  const signIn = <Button size="sm" variant="primary" onClick={relogin}>{tr('Zaloguj ponownie')}</Button>;
  let body: ReactNode;
  if (signedOut) {
    // No Claude login can be saved while accounts.json is read-only.
    body = <Button size="sm" className="shell-usage-signin" testId="usage-sign-in" disabled={provider === 'claude' && !!actions.usage.accountsReadOnly} onClick={relogin}>{tr(provider === 'claude' ? 'Zaloguj się do Claude' : 'Zaloguj się do Codex')}</Button>;
  } else if (expired) {
    // The same row for every expired sign-in (a rejected renewal, a dead main login, a dead or outdated copy).
    body = row(tr('Logowanie wygasło'), heldTitle ?? reasonTitle, signIn);
  } else if (state === 'denied' && unpaidSubscription(usage)) {
    // 1.2.7: an unpaid subscription: signing in again would not help; the button opens claude.ai's page for the overdue invoice.
    const pay = usage.paymentUrl;
    body = row(tr('Subskrypcja nieopłacona'), tr(UNPAID_NOTE), pay && <Button size="sm" variant="primary" onClick={() => window.mc.openExternal(pay)}>{tr('Opłać')}</Button>, true);
  } else if (state === 'denied') {
    body = row(tr(FORBIDDEN_SHORT), tr(FORBIDDEN_NOTE), signIn);
  } else if (state === 'lapsed') {
    // The remove action of the account menu, on the card itself: a saved account goes, a main login's card leaves the limits.
    body = row(tr('Subskrypcja wygasła'), tr(LAPSED_NOTE), <Button size="sm" disabled={!!usage.managed && busy} onClick={remove}>{tr('Usuń konto')}</Button>, true);
  } else if (state === 'apiKey') {
    body = <p data-testid="usage-note" className="shell-usage-note">{tr('Codex: logowanie kluczem API, brak limitów.')}</p>;
  } else if (state === 'unavailable') {
    const codexDormant = dormant && provider === 'codex';
    const text = codexDormant ? tr(CODEX_DORMANT) : dormant ? tr(DORMANT_SHORT) : failureText;
    const title = codexDormant ? tr(CODEX_DORMANT) : dormant ? tr(DORMANT_NOTE) : reasonTitle;
    body = <p data-testid="usage-note" className={cx('shell-usage-note', !calm && !dormant && 'is-warning')} title={title}>{text}</p>;
  } else {
    // `ok` and `stale`: the numbers, then at most one short line (why they are old). Whose copy this is (cswap, an outside
    // switch) is only a tooltip: a card with valid limits looks like every other one.
    const age = formatDuration((now - usage.fetchedAt) / 1000);
    const ageNote = usage.source === 'log' ? tr('stan z ostatniej sesji, sprzed {age}', { age }) : state === 'stale' ? tr('dane sprzed {age}', { age }) : '';
    const failed = usage.status === 'error';
    const line = failed ? (ageNote ? `${failureText} (${ageNote})` : failureText) : ageNote;
    body = (
      <>
        <div className="shell-usage-windows" title={line ? undefined : heldTitle}>
          {limitWindowsOf(usage).map((w) => <WindowRow key={w.kind} provider={provider} window={w} now={now} unknown={windowUnknown(usage, { id: w.kind, usedPercent: w.usedPercent, resetsAt: w.resetsAt }, now)} />)}
          {usage.extra && <ExtraRows provider={provider} extra={usage.extra} />}
        </div>
        {line && <p data-testid="usage-note" className={cx('shell-usage-note', failed && !calm && 'is-warning')} title={failed ? reasonTitle : dormant ? tr(DORMANT_NOTE) : heldTitle}>{line}</p>}
      </>
    );
  }

  return (
    <div className="shell-usage-account" data-testid={`usage-card-${usage.accountId}`} data-state={signedOut ? 'signed-out' : removable ? 'expired' : dormant ? 'dormant' : undefined} aria-busy={swapping === usage.accountId || undefined}>
      <div className="shell-usage-head">
        <ProviderIcon provider={provider} />
        <span className="shell-usage-name" title={name}>{name}</span>
        {org && <span className="shell-usage-org" title={org}>{org}</span>}
        {usage.plan && <Chip className="shell-usage-chip" testId={`usage-chip-${provider}`}>{usage.plan}</Chip>}
        {/* With one account there is nothing to tell apart. */}
        {usage.active && signedIn.length > 1 && <Chip tone="accent" className="shell-usage-chip" testId={`usage-chip-${provider}`} data-state="main">{tr('główne')}</Chip>}
        {swapping === usage.accountId
          ? <span className="shell-usage-swapping" role="status" aria-label={tr('Przełączam konto…')} title={tr('Przełączam konto…')}><BusyRing className="shell-usage-spinner" /></span>
          : !signedOut && <IconButton icon="more-horizontal" size="sm" className="shell-usage-menu" label={tr('Menu konta')} testId={`usage-card-menu-${usage.accountId}`} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, menu(), { owner: USAGE_MENU_OWNER })} />}
      </div>
      {body}
      {loginEnd && (
        <p data-testid="usage-note" className="shell-usage-note is-warning" title={loginEnd.kind === 'soon'
          ? tr('Zapisane logowanie tego konta wygasa {date}. Potem trzeba będzie zalogować się ponownie.', { date: new Date(now + loginEnd.leftMs).toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })
          : tr('Zapisane logowanie tego konta wygasło. Zaloguj się ponownie, aby znów widzieć limity.')}>
          {loginEnd.kind === 'soon' ? tr('Zaloguj ponownie za {time}', { time: formatDuration(loginEnd.leftMs / 1000) }) : tr('Wymaga ponownego logowania')}
        </p>
      )}
    </div>
  );
}

/** The switcher of a provider: on or off, what it watches, and the way to its settings (none where accounts cannot switch). */
function SwitcherRow({ provider, actions, onClose }: { provider: UsageProvider; actions: AccountActions; onClose: () => void }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings.accountSwitch);
  if (provider === 'claude' && !claudeLoginActions(window.mc.platform, true).managedAccounts) return null;
  const { providers, switchAway } = actions.usage;
  const { on, blocked } = providerSwitch(settings, provider);
  const summary = blocked ? tr(blocked) : switcherSummary(settings, provider, providers, switchAway, tr);
  const label = tr('Automatyczne przełączanie kont');
  return (
    <div className="shell-usage-switcher" data-testid={`usage-switcher-${provider}`}>
      <div className="shell-usage-line"><span>{label}</span><Switch checked={on} disabled={!!blocked} label={label} testId={`usage-switch-${provider}`} onChange={(next) => setProviderSwitch(provider, next, providers)} /></div>
      {summary && <p className="shell-usage-note" data-testid="usage-switcher-summary">{summary}</p>}
      <Button variant="link" size="sm" testId={`usage-switcher-settings-${provider}`} onClick={() => { onClose(); openAccountSettings(); }}>{tr('Wszystkie ustawienia…')}</Button>
    </div>
  );
}
