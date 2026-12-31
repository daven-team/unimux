// What is left on the AI accounts of a provider: the same rows, words and buttons in the card of a limit ring
// (shell/UsageHoverCard.tsx) and at the top of the Usage page. Every number says how much is left; `usedPercent` never shows.
import { useId, useState, type ReactNode } from 'react';
import { groupCandidates } from '../../../shared/accountGroupState';
import { groupKeys } from '../../../shared/accountGroups';
import { switchOfferText } from '../../../shared/autoSwitch';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { cardState, effectivePercent, formatAge, formatDuration, limitWindowsOf, loginEndNotice, orgTag, percentLeft, planName, unpaidSubscription, usageErrorKind, windowUnknown, type ExtraUsage, type LimitWindow, type ProviderUsage, type UsageWindowKind } from '../../../shared/usage';
import { cswapNoteText, noticeText, setAsideText, usageErrorKey } from '../../../shared/usageMessages';
import { accountLeft, isOldReading, paceLeft, type RingModel } from '../../../shared/usageRings';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { ACCOUNT_NAMES, openAuth, type AccountActions } from '../shell/usageActions';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { openMenuAt } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Meter } from '../ui/Meter';
import { autoTone } from '../ui/ringGeometry';
import { Skeleton } from '../ui/Skeleton';
import { BusyRing } from '../ui/Spinner';
import type { MenuItem } from '../ui/types';
import { accountMenu, providerMenu, switchOffered } from './accountMenu';
import { needsWayOut, WayOutButton } from './WayOutButton';

/** The owner of the menus opened from the card (the card stays open under them). */
export const USAGE_MENU_OWNER = 'usage-card';

const DORMANT_NOTE = 'Token dostępu wygasł - Claude Code odświeży go przy najbliższym użyciu. Uruchom sesję Claude (albo wyślij wiadomość), a limity wrócą.';
const HELD_NOTE = {
  live: 'Claude Code używa teraz tego konta. Jego limity są przy koncie w użyciu.',
  'switched-out': 'To konto przełączono poza aplikacją, więc unimux nie odnawia jego logowania.',
} as const;
const DORMANT_SHORT = 'Limity wrócą po następnej wiadomości w Claude.';
const UNKNOWN_NOTE = 'Limit się odnowił, a nowego odczytu jeszcze nie ma.';
const FORBIDDEN_NOTE = 'Odmowa dostępu (HTTP 403), np. wygasła lub wstrzymana subskrypcja. Zaloguj się ponownie; jeśli to nie pomoże, usuń konto.';
const FORBIDDEN_SHORT = 'Odmowa dostępu (HTTP 403)';
const UNPAID_NOTE = 'Subskrypcja tego konta jest nieopłacona, więc serwer odmawia limitów. Po opłaceniu faktury limity wrócą same (aplikacja sprawdza co pół godziny). Możesz też usunąć konto.';
const LAPSED_NOTE = 'Subskrypcja tego konta wygasła, więc nie ma limitów do pokazania. Aplikacja sprawdza ją co kilka godzin - po odnowieniu limity wrócą same. Możesz też usunąć konto.';
const OTHER_PROGRAM_NOTE = 'Kopię tego logowania ma też inny program, więc unimux jej nie odnawia.';
const CODEX_DORMANT = 'Logowanie tego konta czeka na odnowienie. Codex odnowi je, gdy zaczniesz używać tego konta.';
const CODEX_OUTDATED = 'To konto przełączono poza aplikacją, więc ta kopia logowania może być nieaktualna. Zaloguj się do niego ponownie.';

const KIND_LABEL: Record<UsageWindowKind, MessageKey> = {
  '5h': '5 godzin', '7d': '7 dni', '7d-opus': '7 dni (Opus)', '7d-sonnet': '7 dni (Sonnet)', daily: 'Dziennie', monthly: 'Miesięcznie', credits: 'Kredyty',
};

type Tr = ReturnType<typeof useI18n>['tr'];

/** The name of a limit: the one a session gave it, else the one of its kind. */
export const windowName = (w: { kind: UsageWindowKind; label?: string }, tr: Tr): string => w.label ?? tr(KIND_LABEL[w.kind]);

/** The product name of a provider (the registry's), else its id. */
export const providerName = (id: ProviderId): string => PROVIDER_REGISTRY.find((d) => d.id === id)?.displayName ?? id;

export interface ProviderLimitsProps {
  ring: RingModel;
  actions: AccountActions;
  /** The limits its Agent-mode sessions report: they show only while no account has its own, like the ring reads them. */
  reported: readonly LimitWindow[];
  now: number;
  /** The card has room for one open account, the page shows them all. */
  place: 'card' | 'page';
  /** Buttons in the head of the first account. */
  tools?: ReactNode;
  /** Runs before an action that opens a window, a question or Settings. */
  onAway: () => void;
}

/** The accounts of one provider: the one in use first and open, the others under it. */
export function ProviderLimits({ ring, reported, place, tools, ...shared }: ProviderLimitsProps) {
  const { tr } = useI18n();
  const { provider } = ring;
  const { actions, now, onAway } = shared;
  const cards = actions.usage.providers.filter((u) => u.provider === provider);
  // Without an account in use, the one the ring reads: the number on the ring is then the first one here.
  const first = cards.find((u) => u.active) ?? cards.find((u) => u.accountId === ring.accountId) ?? cards[0];
  const windows = ring.accountId === null ? reported : [];
  const isAccount = provider === 'claude' || provider === 'codex';
  return (
    <section className="shell-usage-provider" data-place={place} aria-label={providerName(provider)}>
      <ProviderNotices provider={provider} actions={actions} onAway={onAway} />
      <GroupLine provider={provider} cards={cards} inUse={isAccount ? actions.usage.switchGroups?.[provider] : undefined} now={now} />
      {first && <Account {...shared} usage={first} cards={cards} place={place} isFirst tools={tools} />}
      {cards.filter((u) => u !== first).map((usage) => <Account key={usage.accountId} {...shared} usage={usage} cards={cards} place={place} />)}
      {(windows.length > 0 || !first) && (
        <div className="shell-usage-account" data-testid={windows.length ? `usage-reported-${provider}` : 'usage-empty'}>
          <Head provider={provider} title={providerName(provider)}>
            {first ? null : tools}
            {!first && isAccount && <MoreItems label={tr('Menu konta')} testId={`usage-card-menu-${provider}`} items={providerMenu(provider, actions, tr, onAway)} />}
          </Head>
          <div className="shell-usage-windows">
            {windows.map((window) => <WindowRow key={`${window.kind}:${window.label ?? ''}`} window={window} now={now} isUnknown={window.resetsAt > 0 && window.resetsAt * 1000 <= now} />)}
          </div>
          {!windows.length && <SignIn provider={provider} actions={actions} onClick={() => { onAway(); if (isAccount) openAuth(provider, { type: provider === 'claude' && window.mc.platform !== 'darwin' ? 'new' : 'main' }); }} />}
        </div>
      )}
    </section>
  );
}

/** 1.3.1: the group of accounts in use, and the account that comes after this one. */
function GroupLine({ provider, cards, inUse, now }: { provider: ProviderId; cards: ProviderUsage[]; inUse: string | undefined; now: number }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings.accountSwitch);
  const group = inUse === undefined ? undefined : settings.groups?.find(({ id }) => id === inUse);
  if (!group) return null;
  const next = groupCandidates(cards, group, settings, now)[0];
  const text = next ? tr('Grupa {group}, następne konto: {name}', { group: group.name, name: next.email || providerName(provider) })
    : tr(groupKeys(group).length > 1 ? 'Grupa {group}, żadne inne konto nie może teraz przejąć pracy' : 'Grupa kont: {group}', { group: group.name });
  return (
    <div className="shell-usage-state" data-testid={`usage-group-${provider}`}>
      <span className="shell-usage-note">{text}</span>
    </div>
  );
}

/** The mark, the name and what stands behind it, the buttons at the right. */
function Head({ provider, title, note, sub, children }: { provider: ProviderId; title: string; note?: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="shell-usage-head">
      <ProviderIcon provider={provider} />
      <div className="shell-usage-names">
        <div className="shell-usage-title"><span className="shell-usage-name" title={title}>{title}</span>{note}</div>
        {sub}
      </div>
      <div className="shell-usage-tools">{children}</div>
    </div>
  );
}

const MoreItems = ({ label, testId, items }: { label: string; testId: string; items: MenuItem[] }) =>
  items.length ? <IconButton icon="more-horizontal" size="sm" label={label} testId={testId} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, items, { owner: USAGE_MENU_OWNER })} /> : null;

/** Nobody is signed in: what a sign-in brings, and its button. */
function SignIn({ provider, actions, onClick }: { provider: ProviderId; actions: AccountActions; onClick: () => void }) {
  const { tr } = useI18n();
  return (
    <div className="shell-usage-state">
      <span className="shell-usage-note">{tr('Zaloguj się, aby widzieć limity.')}</span>
      {/* No Claude login can be saved while accounts.json is read-only. */}
      <Button size="sm" testId="usage-sign-in" aria-label={`${tr('Zaloguj się')}: ${providerName(provider)}`} disabled={provider === 'claude' && !!actions.usage.accountsReadOnly} onClick={onClick}>{tr('Zaloguj się')}</Button>
    </div>
  );
}

/**
 * What the accounts have to say: an accounts.json that cannot be read safely, an interrupted swap, an offered switch, cards
 * set aside after a failed restore and the account notices (outside switches, set-aside copies, the upgrade).
 */
function ProviderNotices({ provider, actions, onAway }: { provider: ProviderId; actions: AccountActions; onAway: () => void }) {
  const { tr } = useI18n();
  const { notices = [], setAside = [], duplicateCopies = [], accountsReadOnly, switchOffer } = actions.usage;
  const offer = switchOffer?.provider === provider ? switchOffer : undefined;
  const isClaude = provider === 'claude';
  return (
    <>
      {isClaude && accountsReadOnly && (
        <Callout tone="danger" testId="usage-warning">
          {tr('Pliku kont aplikacji ({path}) nie da się bezpiecznie odczytać, więc aplikacja niczego w nim nie zapisuje. Do tego czasu nowych logowań nie można zapisać, a kont nie można usuwać. Napraw albo usuń ten plik i uruchom aplikację ponownie.', { path: accountsReadOnly })}
        </Callout>
      )}
      {isClaude && actions.swapPending && (
        <Callout tone="danger" testId="usage-warning" actions={<Button size="sm" onClick={() => { onAway(); void actions.clearWarning(); }}>{tr('Wyczyść ostrzeżenie')}</Button>}>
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
      {isClaude && setAside.map((card) => (
        <Callout key={card.recordId} tone="info" testId="usage-warning" actions={<>
          <Button size="sm" onClick={() => { onAway(); openAuth('claude', { type: 'account', id: card.recordId }); }}>{tr('Zaloguj ponownie')}</Button>
          <Button size="sm" onClick={() => { onAway(); void actions.removeCopy(card.recordId, card.email, true); }}>{tr('Usuń konto')}</Button>
        </>}>
          {tr(setAsideText(card.restoring), { email: card.email ?? ACCOUNT_NAMES.claude })}
        </Callout>
      ))}
      {isClaude && notices.map((notice) => {
        const text = noticeText(notice, window.mc.platform);
        const isCopy = notice.kind === 'quarantined' && notice.recordId && duplicateCopies.includes(notice.recordId);
        return (
          <Callout key={notice.id} tone="info" testId="usage-notice" actions={<>
            {isCopy && <Button size="sm" onClick={() => { onAway(); void actions.removeCopy(notice.recordId, notice.email); }}>{tr('Usuń kopię')}</Button>}
            <Button size="sm" variant="ghost" onClick={() => void window.mc.dismissAccountNotice(notice.id).catch(() => undefined)}>{tr('Ukryj')}</Button>
          </>}>
            {tr(text.key, text.params)}
          </Callout>
        );
      })}
    </>
  );
}

/** What the line on a bar says: what would be left now at an even pace, and how far from it the user is. */
function paceText(shown: number, pace: number, tr: Tr): string {
  const spare = shown - pace;
  if (spare === 0) return tr('Równe tempo: zostałoby teraz {percent}%. Tyle właśnie masz.', { percent: pace });
  return spare > 0 ? tr('Równe tempo: zostałoby teraz {percent}%. Masz {spare}% zapasu.', { percent: pace, spare })
    : tr('Równe tempo: zostałoby teraz {percent}%. Zużywasz szybciej o {over}%.', { percent: pace, over: -spare });
}

/** One limit: what is left of it in words and as a bar in the colours of the rings; `left` is null while it is not known. `pace` puts the line of an even pace on the bar. */
function LeftRow({ label, left, pace = null, title, children }: { label: string; left: number | null; pace?: number | null; title?: string; children?: ReactNode }) {
  const { tr } = useI18n();
  const shown = left === null ? null : percentLeft(100 - left);
  const words = shown === null ? '?' : tr('Zostało {percent}%', { percent: shown });
  const paceWords = shown === null || pace === null ? undefined : paceText(shown, pace, tr);
  const tone = autoTone(left);
  return (
    <div className="shell-usage-row" title={paceWords}>
      <div className="shell-usage-words">
        <span className="shell-usage-left" title={title}>{words}</span>
        <span className="shell-usage-label">{label}</span>
        {children}
      </div>
      <Meter value={left ?? 0} tone={tone === 'neutral' ? 'ok' : tone} size="sm" label={label} pace={paceWords === undefined ? undefined : pace ?? undefined}
        aria-valuetext={left === null ? title ?? '?' : paceWords === undefined ? words : `${words}. ${paceWords}`} />
    </div>
  );
}

function WindowRow({ window: w, now, isUnknown, isOld = false }: { window: LimitWindow; now: number; isUnknown: boolean; isOld?: boolean }) {
  const { tr, language } = useI18n();
  const isKnown = !isUnknown && Number.isFinite(w.usedPercent);
  const isAhead = w.resetsAt * 1000 > now;
  const at = new Date(w.resetsAt * 1000);
  const clock = w.kind === '5h'
    ? at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <LeftRow label={windowName(w, tr)} pace={isOld ? null : paceLeft(w, now)} title={isKnown ? undefined : tr(UNKNOWN_NOTE)}
      left={isKnown ? 100 - effectivePercent({ id: w.kind, usedPercent: w.usedPercent, resetsAt: w.resetsAt }, now) : null}>
      {isAhead && <span className="shell-usage-reset" title={tr('reset {time}', { time: clock })}>{tr('reset za {time}', { time: formatDuration(w.resetsAt - now / 1000) })}</span>}
    </LeftRow>
  );
}

/** Claude's paid usage beyond the plan and Codex credits, in the units the endpoints send: a number without a unit shows only where no share is known. */
function ExtraRows({ extra }: { extra: ExtraUsage }) {
  const { tr, language } = useI18n();
  const number = (value: number) => value.toLocaleString(language, { maximumFractionDigits: 2 });
  const { overage, credits } = extra;
  const used = overage?.usedCredits ?? null;
  const limit = overage?.monthlyLimit ?? null;
  const share = overage?.utilization ?? (used !== null && limit ? (used / limit) * 100 : null);
  const balance = credits?.unlimited ? tr('Bez limitu') : credits && credits.balance !== null ? tr('Saldo: {balance}', { balance: number(credits.balance) }) : null;
  const line = (label: string, value: string) => <div className="shell-usage-line"><span className="shell-usage-label">{label}</span><span>{value}</span></div>;
  return (
    <>
      {overage?.enabled && share !== null && <LeftRow label={tr('Dodatkowe użycie')} left={Math.min(100, Math.max(0, 100 - share))} />}
      {overage?.enabled && share === null && used !== null && line(tr('Dodatkowe użycie'), number(used))}
      {balance !== null && line(tr('Kredyty'), balance)}
    </>
  );
}

/** One line and at most one button (WayOutButton): the same row for every state without numbers. */
const StateRow = ({ text, title, children }: { text: string; title?: string; children?: ReactNode }) => (
  <div data-testid="usage-expired" className="shell-usage-state" title={title}>
    <span data-testid="usage-note">{text}</span>
    {children}
  </div>
);

type AccountProps = Pick<ProviderLimitsProps, 'actions' | 'now' | 'place' | 'tools' | 'onAway'> & { usage: ProviderUsage; cards: readonly ProviderUsage[]; isFirst?: boolean };

/** One account: its name and menu, then its limits, or one line (and at most one button) when it has none to show. */
function Account({ usage, cards, actions, now, place, tools, isFirst = false, onAway }: AccountProps) {
  const { tr, language } = useI18n();
  const [isChosen, setChosen] = useState(false);
  const bodyId = useId();
  const { provider } = usage;
  const { swapping } = actions;
  const product = providerName(provider);
  const name = usage.email || product;
  const isSignedOut = usage.status === 'signedOut';
  // One of a few fixed states (cardState): the same situation always looks the same, whatever the reason behind it.
  const state = cardState(usage);
  const isDormant = usage.status === 'dormant';
  // Its line and its button are all there is to see: they never hide behind a click.
  const needsUser = isSignedOut || needsWayOut(usage);
  const canSwitch = !needsUser && switchOffered(usage, actions.usage);
  const isLine = place === 'card' && !isFirst && !needsUser;
  const isOpen = !isLine || isChosen;
  // 1.2.6: the stored Claude login ends within a week (or ended and the card does not say so yet).
  const loginEnd = state === 'lapsed' || isSignedOut ? undefined : loginEndNotice(usage, now);
  const org = orgTag(usage, [...cards]);
  const isOneOfMany = cards.filter((u) => u.status !== 'signedOut').length > 1;

  const kind = usageErrorKind(usage.error);
  const retry = usage.retryAt !== undefined && usage.retryAt > now ? tr('za {time}', { time: formatDuration((usage.retryAt - now) / 1000) }) : tr('wkrótce');
  const failureText = tr(usageErrorKey(kind, provider), { name: ACCOUNT_NAMES[provider], retry });
  const reasonTitle = usage.error ? tr('Przyczyna techniczna: {code}', { code: usage.error }) : undefined;
  // Details of a state are a tooltip at most.
  const heldTitle = provider === 'codex' && usage.heldBy ? tr(CODEX_OUTDATED)
    : usage.heldBy === 'cswap' ? tr(cswapNoteText(usage.status) ?? OTHER_PROGRAM_NOTE) : usage.heldBy ? tr(HELD_NOTE[usage.heldBy]) : undefined;

  // Numbers that were not read just now say how old they are, also in the one line; why is the tooltip.
  const hasNumbers = !isSignedOut && (state === 'ok' || state === 'stale');
  const isOld = hasNumbers && isOldReading(usage);
  const age = formatAge(now - usage.fetchedAt);
  const oldNote = isOld && (
    <span data-testid="usage-note" className="shell-usage-age"
      title={usage.status === 'error' ? [failureText, reasonTitle].filter(Boolean).join('\n') : isDormant ? tr(DORMANT_NOTE) : usage.source === 'log' ? tr('stan z ostatniej sesji, sprzed {age}', { age }) : heldTitle}>
      {tr('sprzed {age}', { age })}
    </span>
  );

  const wayOut = <WayOutButton usage={usage} actions={actions} away={onAway} />;
  let body: ReactNode;
  if (isSignedOut) {
    body = <SignIn provider={provider} actions={actions} onClick={() => { onAway(); actions.relogin(usage); }} />;
  } else if (state === 'expired') {
    // The same row for every expired sign-in (a rejected renewal, a dead login in use, a dead or outdated copy).
    body = <StateRow text={tr('Logowanie wygasło')} title={heldTitle ?? reasonTitle}>{wayOut}</StateRow>;
  } else if (state === 'denied' && unpaidSubscription(usage)) {
    body = <StateRow text={tr('Subskrypcja nieopłacona')} title={tr(UNPAID_NOTE)}>{wayOut}</StateRow>;
  } else if (state === 'denied') {
    body = <StateRow text={tr(FORBIDDEN_SHORT)} title={tr(FORBIDDEN_NOTE)}>{wayOut}</StateRow>;
  } else if (state === 'lapsed') {
    body = <StateRow text={tr('Subskrypcja wygasła')} title={tr(LAPSED_NOTE)}>{wayOut}</StateRow>;
  } else if (state === 'apiKey') {
    body = <p data-testid="usage-note" className="shell-usage-note">{tr('Codex: logowanie kluczem API, brak limitów.')}</p>;
  } else if (state === 'unavailable') {
    const isCodexDormant = isDormant && provider === 'codex';
    body = usage.status === 'ok' && !usage.error
      // Not read yet.
      ? <div className="shell-usage-windows"><Skeleton height={20} /><div aria-hidden="true"><Skeleton height={20} /></div></div>
      : <p data-testid="usage-note" className="shell-usage-note" title={isDormant ? (isCodexDormant ? undefined : tr(DORMANT_NOTE)) : heldTitle ?? reasonTitle}>
        {isCodexDormant ? tr(CODEX_DORMANT) : isDormant ? tr(DORMANT_SHORT) : usage.heldBy === 'live' ? tr(HELD_NOTE.live) : failureText}
      </p>;
  } else {
    // Whose copy this is (another program's, an outside switch) is only a tooltip: a card with valid limits looks like every other one.
    body = (
      <div className="shell-usage-windows" title={isOld ? undefined : heldTitle}>
        {limitWindowsOf(usage).map((w) => <WindowRow key={w.kind} window={w} now={now} isOld={isOld} isUnknown={windowUnknown(usage, { id: w.kind, usedPercent: w.usedPercent, resetsAt: w.resetsAt }, now)} />)}
        {usage.extra && <ExtraRows extra={usage.extra} />}
      </div>
    );
  }

  const isSwapping = swapping === usage.accountId;
  const items = [
    ...(isSignedOut ? [] : accountMenu(usage, actions, tr, now, onAway)),
    ...(isFirst ? providerMenu(provider, actions, tr, onAway) : []),
  ];
  const buttons = <>
    {canSwitch && (
      <Button size="sm" loading={isSwapping} disabled={swapping !== null && !isSwapping} testId={`usage-switch-to-${usage.accountId}`} aria-label={tr('Przełącz na {to}', { to: name })}
        onClick={() => { onAway(); void actions.makeMain(usage); }}>{tr('Przełącz')}</Button>
    )}
    {isSwapping && !canSwitch && <span className="shell-usage-swapping" role="status" aria-label={tr('Przełączam konto…')} title={tr('Przełączam konto…')}><BusyRing className="shell-usage-spinner" /></span>}
  </>;
  const more = <MoreItems label={isFirst ? tr('Menu konta') : `${tr('Menu konta')}: ${name}`} testId={`usage-card-menu-${usage.accountId}`} items={items} />;
  // In the card the name of the provider is the head of its accounts; on the page every account stands for itself.
  const isNamedByProduct = isFirst && place === 'card';
  const details = [isNamedByProduct ? usage.email : place === 'page' && usage.email ? product : undefined, org, planName(usage.plan)].filter(Boolean).join(' · ');
  const left = isLine && hasNumbers ? accountLeft(usage, now) : null;

  return (
    <div className="shell-usage-account" data-testid={`usage-card-${usage.accountId}`} data-in-use={(usage.active && !isSignedOut) || undefined} data-state={isSignedOut ? 'signed-out' : needsUser ? 'expired' : isDormant ? 'dormant' : undefined} aria-busy={isSwapping || undefined}>
      {isLine ? (
        <div className="shell-usage-head">
          <Button variant="ghost" size="sm" className="shell-usage-other" aria-expanded={isOpen} aria-controls={isOpen ? bodyId : undefined} testId={`usage-other-${usage.accountId}`} onClick={() => setChosen(!isOpen)}>
            <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} />
            <span className="shell-usage-name" title={[name, details].filter(Boolean).join(' · ')}>{org ? `${name} · ${org}` : name}</span>
            {isOpen ? oldNote : <span className="shell-usage-short">{left === null ? '?' : <>{tr('zostało {percent}%', { percent: left })}{oldNote && <> {oldNote}</>}</>}</span>}
          </Button>
          <div className="shell-usage-tools">{buttons}{isOpen && more}</div>
        </div>
      ) : (
        <Head provider={provider} title={isNamedByProduct ? product : name} note={<>
          {place === 'page' && usage.active && isOneOfMany && <Badge>{tr('w użyciu')}</Badge>}
          {oldNote}
        </>} sub={details ? <div className="shell-usage-details" title={details}>{details}</div> : null}>
          {buttons}
          {tools}
          {more}
        </Head>
      )}
      {isOpen && <div id={bodyId} className="shell-usage-body">{body}</div>}
      {loginEnd && (
        <p data-testid="usage-note" className="shell-usage-note" title={loginEnd.kind === 'soon'
          ? tr('Zapisane logowanie tego konta wygasa {date}. Potem trzeba będzie zalogować się ponownie.', { date: new Date(now + loginEnd.leftMs).toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })
          : tr('Zapisane logowanie tego konta wygasło. Zaloguj się ponownie, aby znów widzieć limity.')}>
          {loginEnd.kind === 'soon' ? tr('Zaloguj ponownie za {time}', { time: formatDuration(loginEnd.leftMs / 1000) }) : tr('Wymaga ponownego logowania')}
        </p>
      )}
    </div>
  );
}
