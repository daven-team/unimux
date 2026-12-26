/** The field that asks an agent for an automation, and the rows of what was asked. */
import type { MessageKey } from '../../../shared/i18n';
import { AskForm as PageAskForm } from '../agent/AskForm';
import { PageRequestRows } from '../agent/PageRequestRows';
import type { PageRequest } from '../agent/pageRequests';
import { automationRequests } from './automationRequests';

const EXAMPLES: readonly MessageKey[] = [
  'Codziennie rano streść wczorajsze zmiany',
  'W piątek przygotuj podsumowanie tygodnia',
  'Co godzinę sprawdź, czy testy przechodzą, i napisz, gdy coś nie działa',
];

const TEXTS = { working: '{name} układa automatyzację...', nothing: 'Automatyzacja nie powstała.' } as const;

/** The automation in the list, for the keyboard. */
const placeOf = ({ madeId }: PageRequest): string | null => (madeId === undefined ? null : `[data-testid="routine-open-${madeId}"], [data-testid="workflow-open-${madeId}"]`);

/** One field, its button and three examples. */
export function AskForm({ projectId, onSent }: { projectId: string; onSent?: () => void }) {
  return (
    <PageAskForm
      requests={automationRequests}
      projectId={projectId}
      label="Napisz, co i kiedy"
      examples={EXAMPLES}
      testId="automation-ask"
      sendTestId="automation-ask-send"
      examplesTestId="automation-examples"
      exampleTestId={(i) => `automation-example-${i}`}
      onSent={onSent}
    />
  );
}

/** `onWords` hears what a request does, each time that changes. */
export function RequestRows({ onWords }: { onWords: (words: string) => void }) {
  return <PageRequestRows requests={automationRequests} name="automation" texts={TEXTS} placeOf={placeOf} onWords={onWords} />;
}
