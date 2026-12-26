import { useI18n } from '../i18n';
import { WAKES } from './automations';

/** Beside the button that lets unimux start agents by itself. */
export function WakesNote({ testId }: { testId?: string }) {
  const { tr } = useI18n();
  return <p className="automation-wakes" data-testid={testId ?? 'automation-wakes'}>{tr(WAKES)}</p>;
}
