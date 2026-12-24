/** Everything the gallery offers, in the order it is shown. Loaded with the page only. */
import type { MessageKey } from '../../../../shared/i18n';
import type { StarterAgent, StarterFlow, StarterPrompt, StarterSkill } from '../types';
import bugHunter from './agents/bug-hunter.md?raw';
import codeReviewer from './agents/code-reviewer.md?raw';
import dashboardBuilder from './agents/dashboard-builder.md?raw';
import docsWriter from './agents/docs-writer.md?raw';
import refactoringPlanner from './agents/refactoring-planner.md?raw';
import releaseAssistant from './agents/release-assistant.md?raw';
import securityReader from './agents/security-reader.md?raw';
import testWriter from './agents/test-writer.md?raw';
import { PROMPT_TEXTS, type PromptId } from './prompts';
import bugReport from './skills/bug-report.md?raw';
import codeReviewMethod from './skills/code-review-method.md?raw';
import commitMessage from './skills/commit-message.md?raw';
import releaseChecklist from './skills/release-checklist.md?raw';
import skillWriting from './skills/skill-writing.md?raw';
import testDesign from './skills/test-design.md?raw';
import { readStarterFile } from './starterFile';
import { WORKFLOWS, type WorkflowId } from './workflows';

function agent(raw: string, title: MessageKey, about: MessageKey): StarterAgent {
  const { name, description, skills, body } = readStarterFile(raw);
  return { kind: 'agent', id: name, title, about, description, instructions: body, skills };
}

function skill(raw: string, title: MessageKey, about: MessageKey): StarterSkill {
  const { name, description } = readStarterFile(raw);
  return { kind: 'skill', id: name, title, about, description, text: raw.replaceAll('\r\n', '\n') };
}

const prompt = (id: PromptId, title: MessageKey, about: MessageKey): StarterPrompt => ({ kind: 'prompt', id, title, about, texts: PROMPT_TEXTS[id] });
const workflow = (id: WorkflowId, title: MessageKey, about: MessageKey): StarterFlow => ({ kind: 'workflow', id, title, about, flow: WORKFLOWS[id] });

export const STARTER_AGENTS: readonly StarterAgent[] = [
  agent(codeReviewer, 'Recenzent kodu', 'Sprawdza zmiany przed commitem albo scaleniem i zgłasza tylko prawdziwe problemy, z propozycją poprawki.'),
  agent(bugHunter, 'Tropiciel błędów', 'Odtwarza błąd, znajduje jego przyczynę i naprawia go najmniejszą zmianą, z testem.'),
  agent(testWriter, 'Autor testów', 'Wybiera, co warto chronić testem, i pisze testy w stylu Twojego projektu.'),
  agent(refactoringPlanner, 'Planista refaktoryzacji', 'Zamienia bałagan w kodzie na plan małych, bezpiecznych kroków.'),
  agent(docsWriter, 'Autor dokumentacji', 'Pisze i naprawia dokumentację, która zgadza się z kodem.'),
  agent(releaseAssistant, 'Asystent wydania', 'Przygotowuje wydanie według zasad projektu i pyta przed każdym krokiem, którego nie da się cofnąć.'),
  agent(securityReader, 'Czytelnik bezpieczeństwa', 'Czyta kod oczami napastnika i pokazuje luki, które naprawdę da się wykorzystać. Niczego nie zmienia.'),
  agent(dashboardBuilder, 'Autor dashboardów', 'Buduje w unimux czytelne dashboardy z prawdziwych liczb projektu.'),
];

export const STARTER_SKILLS: readonly StarterSkill[] = [
  skill(codeReviewMethod, 'Metoda przeglądu kodu', 'Kolejne przejścia przeglądu i sposób na odróżnienie problemu od szumu.'),
  skill(testDesign, 'Dobór testów', 'Które przypadki warto sprawdzić testem, a które nie.'),
  skill(bugReport, 'Zgłoszenie błędu', 'Opis błędu, z którym ktoś inny może od razu zacząć pracę.'),
  skill(commitMessage, 'Commity i ich opisy', 'Podział pracy na commity i wiadomości, które mówią, po co jest zmiana.'),
  skill(releaseChecklist, 'Lista kontrolna wydania', 'Co sprawdzić przed wydaniem wersji, w trakcie i po publikacji.'),
  skill(skillWriting, 'Pisanie umiejętności', 'Jak zamienić powtarzaną instrukcję w umiejętność, którą agent wczyta we właściwej chwili.'),
];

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

/** Of a skill that an agent of the gallery names. */
export const starterSkill = (name: string): StarterSkill | undefined => STARTER_SKILLS.find((skill) => skill.id === name);
