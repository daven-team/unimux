import { useI18n } from '../i18n';
import { WAKES } from './automations';

/** Above the button that lets unimux start agents by itself. */
export function WakesNote() {
  const { tr } = useI18n();
  return <p className="automation-wakes" data-testid="automation-wakes">{tr(WAKES)}</p>;
}
