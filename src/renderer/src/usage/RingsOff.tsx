// Said wherever the limits would be while their rings are off, with the way to turn them on.
import { updateSettings } from '../../../shared/state';
import { useI18n } from '../i18n';
import { update } from '../store';
import { Button } from '../ui/Button';

/** `onTurnedOn`: the button goes with the note, so the keyboard needs a place. */
export function RingsOff({ className, onTurnedOn }: { className: string; onTurnedOn: () => void }) {
  const { tr } = useI18n();
  return (
    <p className={className} data-testid="limits-rings-off">
      {tr('Bez pierścieni limitów unimux nie sprawdza limitów i nie przełącza kont.')}{' '}
      <Button variant="link" size="sm" testId="limits-rings-on" onClick={() => { update((st) => updateSettings(st, { showAiUsage: true })); onTurnedOn(); }}>{tr('Włącz pierścienie limitów')}</Button>
    </p>
  );
}
