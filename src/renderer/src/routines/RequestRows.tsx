/** The field that asks an agent for an automation, and the rows of what was asked. */
import type { MessageKey } from '../../../shared/i18n';
import { AskForm as PageAskForm } from '../agent/AskForm';
import { PageRequestRows } from '../agent/PageRequestRows';
import { automationRequests } from './automationRequests';

const EXAMPLES: readonly MessageKey[] = [
  'Codziennie rano streść wczorajsze zmiany',
  'W piątek przygotuj podsumowanie tygodnia',
  'Co godzinę sprawdź, czy testy przechodzą, i napisz, gdy coś nie działa',
];

const TEST_IDS = { field: 'automation-ask', send: 'automation-ask-send', examples: 'automation-examples', example: (i: number) => `automation-example-${i}` };
const TEXTS = { working: '{name} układa automatyzację...', nothing: 'Automatyzacja nie powstała.' } as const;

/** One field, its button and three examples. */
export function AskForm({ projectId, onSent }: { projectId: string; onSent?: () => void }) {
  return <PageAskForm requests={automationRequests} projectId={projectId} label="Napisz, co i kiedy" examples={EXAMPLES} testIds={TEST_IDS} onSent={onSent} />;
}

/** `onWords` hears what a request does, each time that changes. */
export function RequestRows({ onWords }: { onWords: (words: string) => void }) {
  return <PageRequestRows requests={automationRequests} name="automation" texts={TEXTS} onWords={onWords} />;
}
