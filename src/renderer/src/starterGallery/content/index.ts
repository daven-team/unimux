/** Everything the gallery offers, in the order it is shown. Loaded with the page only. */
import type { MessageKey } from '../../../../shared/i18n';
import type { StarterFlow, StarterPrompt } from '../types';
import { PROMPT_TEXTS, type PromptId } from './prompts';
import { WORKFLOWS, type WorkflowId } from './workflows';

export { STARTER_SKILLS } from './skills';

const prompt = (id: PromptId, title: MessageKey, about: MessageKey): StarterPrompt => ({ kind: 'prompt', id, title, about, texts: PROMPT_TEXTS[id] });
const workflow = (id: WorkflowId, title: MessageKey, about: MessageKey): StarterFlow => ({ kind: 'workflow', id, title, about, flow: WORKFLOWS[id] });

export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  prompt('project-tour', 'Poznaj ten projekt', 'Co robi projekt, jak go uruchomić i gdzie łatwo coś zepsuć.'),
  prompt('review-changes', 'Sprawdź moje zmiany', 'Przegląd zmian, których nie ma jeszcze w commicie.'),
  prompt('find-cause', 'Znajdź przyczynę błędu', 'Od opisu błędu do przyczyny z dowodem i najmniejszej poprawki.'),
  prompt('plan-first', 'Najpierw plan', 'Plan zadania z ryzykami i pytaniami, zanim agent zmieni kod.'),
  prompt('split-commits', 'Podziel zmiany na commity', 'Propozycja commitów z wiadomościami, wykonana dopiero po Twojej zgodzie.'),
  prompt('handover', 'Notatka do przekazania pracy', 'Stan pracy, decyzje i następny krok dla kogoś, kto nie widział rozmowy.'),
];

export const STARTER_WORKFLOWS: readonly StarterFlow[] = [
  workflow('review-before-commit', 'Przegląd przed commitem', 'Agent sprawdza zmiany, pokazuje Ci problemy i poprawia je po Twojej zgodzie.'),
  workflow('plan-approve-build', 'Plan, zgoda, wykonanie', 'Agent pisze plan, czeka na Twoją zgodę, wykonuje go i sprawdza wynik.'),
  workflow('release-notes', 'Notatki wydania z historii git', 'Agent zbiera zmiany od ostatniego wydania i pisze notatki, a Ty je zatwierdzasz.'),
];
