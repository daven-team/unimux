// The limits at the bottom of the rail (1.3.0, plan 03 SH-3): for each provider that reports limits its mark in two rings, the
// long window outside and the short one inside (1.3.1), and a card with the details. Those that do not fit the rail's height
// share one overflow ring. Hovering shows the card; a click keeps it open until a click beside it, Esc or a second click on the
// ring, and Enter or the right arrow also moves the keyboard into it. Only the button in the card opens the Usage page.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ProviderId } from '../../../shared/providers';
import { railPagesFor, visiblePanels } from '../../../shared/sidebarPanels';
import type { LimitWindow } from '../../../shared/usage';
import { attentionCount, buildRings, fitRings, withAttentionRing, type RingModel, type RingWindow } from '../../../shared/usageRings';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { panelContext } from '../panelActions';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { useStore } from '../store';
import { Badge } from '../ui/Badge';
import { useMenuOwner } from '../ui/ContextMenu';
import { HoverCard, type HoverCardHandle } from '../ui/HoverCard';
import { focusableIn } from '../ui/layers';
import { Ring } from '../ui/Ring';
import { useWaitClock } from '../waitClock';
import { getAppMode } from './appModeActions';
import { useProviderLimits } from './extraLimits';
import { openRailPage } from './railPins';
import { useAccountActions, useCardRequest, type AccountActions } from './usageActions';
import { providerName, USAGE_MENU_OWNER, windowName } from '../usage/AccountLimits';
import { UsageHoverCard } from './UsageHoverCard';

export interface RailUsageProps {
  /** Ring places in the rail (railLayout); null while the rail is not measured: every ring. */
  slots: number | null;
  /** Told how many rings there are to place, whenever that changes. */
  onCount: (count: number) => void;
}

/** Whether the Usage page is there to open (registered, and its feature is on). */
function usagePageThere(): boolean {
  const ctx = panelContext();
  return railPagesFor(getAppMode(), ctx).some((page) => page.id === 'usage') && visiblePanels(SIDEBAR_PANELS, ctx).some((entry) => entry.id === 'usage');
}

/** The ring with the least room left (an unknown one counts as the most room, ties by order). */
const mostCritical = (rings: readonly RingModel[]): RingModel => rings.reduce((least, ring) => ((ring.critical ?? Infinity) < (least.critical ?? Infinity) ? ring : least));

type Tr = ReturnType<typeof useI18n>['tr'];

/** What a ring says: its windows from the shortest and what is left of each. */
function ringLabel({ provider, inner, outer }: RingModel, tr: Tr): string {
  const windows = [inner, outer].filter((w): w is RingWindow => w !== null);
  if (windows.every((w) => w.left === null)) return tr('{provider}: brak danych o limitach', { provider: providerName(provider) });
  const limits = windows.map((w) => (w.left === null ? tr('{limit} brak danych', { limit: windowName(w, tr) }) : tr('{limit} {percent}%', { limit: windowName(w, tr), percent: w.left })));
  return tr('{provider}, zostało: {limits}', { provider: providerName(provider), limits: limits.join(', ') });
}

export function RailUsage({ slots, onCount }: RailUsageProps) {
  const { tr } = useI18n();
  const show = useStore((st) => st.s.settings.showAiUsage);
  const actions = useAccountActions();
  const extra = useProviderLimits();
  // "Now" for the reset times: refreshed every 30 s while the rings are on and the window is shown.
  const now = useWaitClock(show);
  const { usage, swapPending } = actions;
  const rings = useMemo(() => (show ? withAttentionRing(buildRings({ usage, extra, nowMs: now }), attentionCount(usage, 'claude', swapPending)) : []), [show, usage, extra, now, swapPending]);
  const wanted = useCardRequest((s) => s.provider);
  /** The ring whose card was clicked open. No other card opens over it from hovering. */
  const [pinned, setPinned] = useState<string | null>(null);
  const count = rings.length;
  useLayoutEffect(() => onCount(count), [count, onCount]);
  // No place at all: nothing is drawn (fitRings has no such case, it would put every ring into the overflow one).
  if (!count || slots === 0) return null;
  const { shown, overflow } = fitRings(rings, slots ?? count);
  const front = rings.find((r) => r.provider === wanted) ?? mostCritical(rings);
  const ring = (group: readonly RingModel[], label: string, shared = false) => {
    const id = shared ? 'overflow' : `ring-${group[0]!.provider}`;
    return <RailRing key={id} id={id} pinned={pinned} setPinned={setPinned} shared={shared} label={label} rings={group} front={group.includes(front)} actions={actions} extra={extra} now={now} />;
  };
  return (
    <div className="shell-rail-usage" data-testid="rail-usage" role="group" aria-label={tr('Konta i limity')}>
      {shown.map((r) => ring([r], ringLabel(r, tr)))}
      {overflow.length > 0 && ring(overflow, tr('Inni dostawcy: {count}', { count: overflow.length }), true)}
    </div>
  );
}

function RailRing({ id, pinned, setPinned, shared, label, rings, front, actions, extra, now }: {
  id: string;
  /** The id of the ring whose card was clicked open, or null. */
  pinned: string | null;
  setPinned: Dispatch<SetStateAction<string | null>>;
  /** The overflow ring, which stands for several providers. */
  shared: boolean;
  label: string;
  /** The provider of the ring, or every provider of the overflow ring. */
  rings: readonly RingModel[];
  /** The ring a request to show the limits opens (the provider it asks for is in it, else the most critical one). */
  front: boolean;
  actions: AccountActions;
  extra: Readonly<Record<ProviderId, LimitWindow[]>>;
  now: number;
}) {
  const card = useRef<HoverCardHandle>(null);
  const content = useRef<HTMLDivElement>(null);
  const menuOpen = useMenuOwner() === USAGE_MENU_OWNER;
  const request = useCardRequest((s) => s.seq);
  const answered = useRef(request);
  useEffect(() => {
    if (answered.current === request) return;
    answered.current = request;
    if (!front) return;
    // The card of another ring makes room.
    if (pinned !== id) setPinned(null);
    card.current?.open();
  }, [request, front, pinned, id, setPinned]);
  const unpin = useCallback(() => setPinned((now) => (now === id ? null : now)), [id, setPinned]);
  useEffect(() => unpin, [unpin]);

  // The overflow ring is the one of the provider with the least left.
  const top = mostCritical(rings);
  const attention = rings.reduce((sum, r) => sum + attentionCount(actions.usage, r.provider, actions.swapPending), 0);
  const close = () => card.current?.close();
  const keepOpen = () => { setPinned(id); card.current?.open(); };
  /** The card opens and the keyboard moves into it (Esc brings it back to the ring). */
  const enter = () => {
    keepOpen();
    requestAnimationFrame(() => { if (content.current) focusableIn(content.current)[0]?.focus({ preventScroll: true }); });
  };
  const openUsage = () => { if (openRailPage('usage')) close(); };
  return (
    <HoverCard
      handle={card}
      hold={menuOpen || pinned === id}
      quiet={pinned !== null && pinned !== id}
      onClose={unpin}
      placement="right-start"
      testId="usage-hovercard"
      className="shell-usage-hovercard"
      trigger={(
        <button type="button" className="shell-usage-ring" data-testid={shared ? 'usage-ring-overflow' : `usage-ring-${top.provider}`} data-state={top.tone} aria-label={label} aria-expanded={pinned === id}
          // A click without a pointer (0) is Enter, Space or a screen reader.
          onClick={(e) => { if (e.detail === 0) enter(); else if (pinned === id) close(); else keepOpen(); }}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); enter(); } }}>
          <Ring left={top.outer?.left ?? null} tone={top.outer?.tone ?? 'provider'} inner={top.inner ?? undefined} label={label}><ProviderIcon provider={top.provider} size={18} /></Ring>
          {attention > 0 && <Badge tone="warning" className="shell-usage-attention" testId={shared ? 'usage-ring-overflow-attention' : `usage-ring-${top.provider}-attention`} aria-hidden="true">{attention}</Badge>}
        </button>
      )}
      content={() => <div ref={content}><UsageHoverCard rings={rings} actions={actions} extra={extra} now={now} onClose={close} onOpenUsage={usagePageThere() ? openUsage : undefined} /></div>}
    />
  );
}
