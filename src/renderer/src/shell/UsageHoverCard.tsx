// The hover card of a limit ring: what is left on the accounts of the ring's providers (usage/AccountLimits.tsx), with the two
// things one comes for on top: read it again, and the Usage page.
import type { ProviderId } from '../../../shared/providers';
import type { LimitWindow } from '../../../shared/usage';
import type { RingModel } from '../../../shared/usageRings';
import { useI18n } from '../i18n';
import { IconButton } from '../ui/IconButton';
import { ProviderLimits } from '../usage/AccountLimits';
import type { AccountActions } from './usageActions';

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
  const tools = <>
    <IconButton icon="refresh" size="sm" label={tr('Odśwież')} spinning={actions.refreshing} aria-busy={actions.refreshing || undefined} testId="usage-refresh" onClick={() => { if (!actions.refreshing) void actions.refresh(); }} />
    {onOpenUsage && <IconButton icon="usage" size="sm" label={tr('Otwórz Użycie')} testId="usage-open" onClick={onOpenUsage} />}
  </>;
  return (
    <div className="shell-usage-card">
      {rings.map((ring, i) => <ProviderLimits key={ring.provider} place="card" ring={ring} reported={extra[ring.provider] ?? []} actions={actions} now={now} tools={i === 0 ? tools : undefined} onAway={onClose} />)}
    </div>
  );
}
