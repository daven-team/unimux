// "Zostało" at the top of the Usage page: what is left on every account, in the rows and words of the limits card.
import { useMemo, useRef } from 'react';
import { buildRings } from '../../../shared/usageRings';
import { useI18n } from '../i18n';
import { useProviderLimits } from '../shell/extraLimits';
import { useAccountActions } from '../shell/usageActions';
import { useStore } from '../store';
import { Card } from '../ui/Card';
import { IconButton } from '../ui/IconButton';
import { useWaitClock } from '../waitClock';
import { ProviderLimits } from './AccountLimits';
import { RingsOff } from './RingsOff';

const nothing = () => undefined;

export function LimitsSection() {
  const { tr } = useI18n();
  // Without the rings nothing reads the limits.
  const isOn = useStore((st) => st.s.settings.showAiUsage);
  const actions = useAccountActions();
  const extra = useProviderLimits();
  const now = useWaitClock(isOn);
  const title = useRef<HTMLHeadingElement>(null);
  const { usage, refreshing } = actions;
  const rings = useMemo(() => (isOn ? buildRings({ usage, extra, nowMs: now }) : []), [isOn, usage, extra, now]);
  if (isOn && !rings.length) return null;
  return (
    <section className="usage-part" data-testid="usage-limits" aria-labelledby="usage-limits-title">
      <div className="usage-part-head">
        <h2 ref={title} tabIndex={-1} id="usage-limits-title" className="usage-part-title">{tr('Zostało')}</h2>
        {isOn && <IconButton icon="refresh" label={tr('Odśwież')} spinning={refreshing} aria-busy={refreshing || undefined} testId="usage-limits-refresh" onClick={() => { if (!refreshing) void actions.refresh(); }} />}
      </div>
      {!isOn ? <RingsOff className="usage-part-note" onTurnedOn={() => title.current?.focus()} /> : <Card className="usage-accounts">
        {rings.map((ring) => <ProviderLimits key={ring.provider} place="page" ring={ring} reported={extra[ring.provider] ?? []} actions={actions} now={now} onAway={nothing} />)}
      </Card>}
    </section>
  );
}
