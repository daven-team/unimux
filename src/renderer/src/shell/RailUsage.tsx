// The limits at the bottom of the rail (1.3.0, plan 03 SH-3): one ring per provider that reports limits, with its mark inside,
// and a hover card with the details. Rings that do not fit the rail's height share one overflow ring. A click opens the Usage
// page, and on that page closes it; until that page is there it shows the card (the keyboard then goes into it).
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { ProviderId } from '../../../shared/providers';
import { railPagesFor, visiblePanels } from '../../../shared/sidebarPanels';
import type { LimitWindow } from '../../../shared/usage';
import { attentionCount, buildRings, fitRings, shownLeft, withAttentionRing, type RingModel } from '../../../shared/usageRings';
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
import { closeRailPage, pageOnScreen } from './railView';
import { useAccountActions, useCardRequest, type AccountActions } from './usageActions';
import { providerName, USAGE_MENU_OWNER } from '../usage/AccountLimits';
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

export function RailUsage({ slots, onCount }: RailUsageProps) {
  const { tr } = useI18n();
  const show = useStore((st) => st.s.settings.showAiUsage);
  const actions = useAccountActions();
  const extra = useProviderLimits();
  // "Now" for the reset times and the pace: refreshed every 30 s while the rings are on and the window is shown.
  const now = useWaitClock(show);
  const { usage, swapPending } = actions;
  const rings = useMemo(() => (show ? withAttentionRing(buildRings({ usage, extra, nowMs: now }), attentionCount(usage, 'claude', swapPending)) : []), [show, usage, extra, now, swapPending]);
  const wanted = useCardRequest((s) => s.provider);
  const count = rings.length;
  useLayoutEffect(() => onCount(count), [count, onCount]);
  // No place at all: nothing is drawn (fitRings has no such case, it would put every ring into the overflow one).
  if (!count || slots === 0) return null;
  const { shown, overflow } = fitRings(rings, slots ?? count);
  const front = rings.find((r) => r.provider === wanted) ?? mostCritical(rings);
  const ring = (group: readonly RingModel[], label: string, shared = false) => (
    <RailRing key={shared ? 'overflow' : `ring-${group[0]!.provider}`} shared={shared} label={label} rings={group} front={group.includes(front)} actions={actions} extra={extra} now={now} />
  );
  return (
    <div className="shell-rail-usage" data-testid="rail-usage" role="group" aria-label={tr('Konta i limity')}>
      {shown.map((r) => ring([r], r.critical === null
        ? tr('{provider}: brak danych o limitach', { provider: providerName(r.provider) })
        : tr('{provider}: zostało {percent}%', { provider: providerName(r.provider), percent: shownLeft(r.critical)! })))}
      {overflow.length > 0 && ring(overflow, tr('Inni dostawcy: {count}', { count: overflow.length }), true)}
    </div>
  );
}

function RailRing({ shared, label, rings, front, actions, extra, now }: {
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
    if (front) card.current?.open();
  }, [request, front]);

  // The overflow ring shows the lowest number of its providers, with the mark of the provider it belongs to.
  const top = mostCritical(rings);
  const attention = rings.reduce((sum, r) => sum + attentionCount(actions.usage, r.provider, actions.swapPending), 0);
  const close = () => card.current?.close();
  /** The card opens and the keyboard moves into it (Esc brings it back to the ring). */
  const enter = () => {
    card.current?.open();
    requestAnimationFrame(() => { if (content.current) focusableIn(content.current)[0]?.focus({ preventScroll: true }); });
  };
  const openUsage = () => { if (openRailPage('usage')) close(); };
  return (
    <HoverCard
      handle={card}
      hold={menuOpen}
      placement="right-start"
      testId="usage-hovercard"
      className="shell-usage-hovercard"
      trigger={(
        <button type="button" className="shell-usage-ring" data-testid={shared ? 'usage-ring-overflow' : `usage-ring-${top.provider}`} data-state={top.tone} aria-label={label}
          onClick={(e) => { if (pageOnScreen() === 'usage') { closeRailPage(); close(); } else if (openRailPage('usage')) close(); else if (e.detail === 0) enter(); else card.current?.open(); }}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); enter(); } }}>
          <Ring size={34} outer={shared ? top.critical : top.outer} inner={shared || top.innerKind === null ? undefined : top.inner}
            pace={shared ? undefined : top.pace ?? undefined} tone={top.tone} provider={top.provider} label={label}>
            <ProviderIcon provider={top.provider} size={14} />
          </Ring>
          {attention > 0 && <Badge tone="warning" className="shell-usage-attention" testId={shared ? 'usage-ring-overflow-attention' : `usage-ring-${top.provider}-attention`} aria-hidden="true">{attention}</Badge>}
        </button>
      )}
      content={() => <div ref={content}><UsageHoverCard rings={rings} actions={actions} extra={extra} now={now} onClose={close} onOpenUsage={usagePageThere() ? openUsage : undefined} /></div>}
    />
  );
}
