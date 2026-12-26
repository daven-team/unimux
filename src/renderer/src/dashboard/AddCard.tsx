/** Asks an agent for a card or a page: the field with its examples, on the empty Dashboard and in a dialog. */
import type { MessageKey } from '../../../shared/i18n';
import { AskForm } from '../agent/AskForm';
import { useI18n } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { dashboardRequests } from './dashboardRequests';

/** Only the second one needs an account (GitHub). */
const EXAMPLES: readonly MessageKey[] = [
  'Pokaż na wykresie moje commity z ostatnich 14 dni',
  'Pokaż, ile jest otwartych PR-ów, i odświeżaj co godzinę',
  'Zapisz notatkę: co w tym projekcie zostało do zrobienia',
  'Zrób stronę z opisem, jak zbudowany jest ten projekt',
];

const TEST_IDS = { field: 'dashboard-add-text', send: 'dashboard-add-send', examples: 'dashboard-examples', example: (i: number) => `dashboard-example-${i + 1}` };

export function AddCard({ projectId, onSent }: { projectId: string; onSent?: () => void }) {
  return (
    <AskForm
      requests={dashboardRequests}
      projectId={projectId}
      label="Co chcesz mieć na oku?"
      placeholder="np. liczba otwartych zgłoszeń, co godzinę"
      examples={EXAMPLES}
      testIds={TEST_IDS}
      onSent={onSent}
    />
  );
}

export function AddCardDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { tr } = useI18n();
  return (
    <Dialog open title={tr('Co chcesz mieć na oku?')} testId="dialog-dashboard-add" onClose={onClose}>
      <AddCard projectId={projectId} onSent={onClose} />
    </Dialog>
  );
}
