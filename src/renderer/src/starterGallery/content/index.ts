/** Everything the gallery offers, in the order it is shown. Loaded with the page only. */
import type { MessageKey } from '../../../../shared/i18n';
import type { FaceIcon } from '../../agent/agentFace';
import { FACE_COLORS } from '../../theme/tokens';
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

interface Face { icon: FaceIcon; tint: number; job: MessageKey; starters: readonly MessageKey[] }

function agent(raw: string, title: MessageKey, about: MessageKey, { icon, tint, job, starters }: Face): StarterAgent {
  const { name, description, skills, body } = readStarterFile(raw);
  return { kind: 'agent', id: name, title, about, description, instructions: body, skills, icon, color: FACE_COLORS[tint - 1], job, starters };
}

function skill(raw: string, title: MessageKey, about: MessageKey): StarterSkill {
  const { name, description } = readStarterFile(raw);
  return { kind: 'skill', id: name, title, about, description, text: raw.replaceAll('\r\n', '\n') };
}

const prompt = (id: PromptId, title: MessageKey, about: MessageKey): StarterPrompt => ({ kind: 'prompt', id, title, about, texts: PROMPT_TEXTS[id] });
const workflow = (id: WorkflowId, title: MessageKey, about: MessageKey): StarterFlow => ({ kind: 'workflow', id, title, about, flow: WORKFLOWS[id] });

export const STARTER_AGENTS: readonly StarterAgent[] = [
  agent(codeReviewer, 'Recenzent kodu', 'Sprawdza zmiany przed commitem albo scaleniem i zgłasza tylko prawdziwe problemy, z propozycją poprawki.', {
    icon: 'eye', tint: 1, job: 'Znajduje prawdziwe problemy w zmianach',
    starters: ['Sprawdź moje zmiany, zanim zrobię commit.', 'Porównaj tę gałąź z główną i wskaż ryzykowne miejsca.', 'Sprawdź ostatni commit: czy mógł coś zepsuć?'],
  }),
  agent(bugHunter, 'Tropiciel błędów', 'Odtwarza błąd, znajduje jego przyczynę i naprawia go najmniejszą zmianą, z testem.', {
    icon: 'search', tint: 4, job: 'Znajduje przyczynę błędu i ją naprawia',
    starters: ['Uruchom testy i wyjaśnij, dlaczego nie przechodzą.', 'Coś przestało działać po ostatnich zmianach. Znajdź przyczynę.', 'Zapytaj mnie o błąd, a potem znajdź jego przyczynę.'],
  }),
  agent(testWriter, 'Autor testów', 'Wybiera, co warto chronić testem, i pisze testy w stylu Twojego projektu.', {
    icon: 'checklist', tint: 6, job: 'Pisze testy, które naprawdę coś chronią',
    starters: ['Znajdź najważniejszy kod bez testów i dopisz je.', 'Napisz testy do moich ostatnich zmian.', 'Wskaż testy, które niczego nie sprawdzają.'],
  }),
  agent(refactoringPlanner, 'Planista refaktoryzacji', 'Zamienia bałagan w kodzie na plan małych, bezpiecznych kroków.', {
    icon: 'branch', tint: 7, job: 'Dzieli porządki w kodzie na małe kroki',
    starters: ['Wskaż miejsce w kodzie, które najbardziej utrudnia zmiany.', 'Zaplanuj podział największego pliku na mniejsze.', 'Znajdź powtórzony kod i zaproponuj, jak go połączyć.'],
  }),
  agent(docsWriter, 'Autor dokumentacji', 'Pisze i naprawia dokumentację, która zgadza się z kodem.', {
    icon: 'note', tint: 5, job: 'Pisze dokumentację zgodną z kodem',
    starters: ['Sprawdź, czy README zgadza się z kodem, i popraw je.', 'Opisz, jak uruchomić projekt od zera.', 'Opisz dla nowej osoby, z czego składa się ten projekt.'],
  }),
  agent(releaseAssistant, 'Asystent wydania', 'Przygotowuje wydanie według zasad projektu i pyta przed każdym krokiem, którego nie da się cofnąć.', {
    icon: 'tag', tint: 3, job: 'Przygotowuje wydanie krok po kroku',
    starters: ['Sprawdź, czy projekt jest gotowy do wydania.', 'Napisz notatki wydania od ostatniego tagu.', 'Powiedz, jaki numer powinna mieć następna wersja i dlaczego.'],
  }),
  agent(securityReader, 'Czytelnik bezpieczeństwa', 'Czyta kod oczami napastnika i pokazuje luki, które naprawdę da się wykorzystać. Niczego nie zmienia.', {
    icon: 'shield', tint: 8, job: 'Szuka luk, które da się wykorzystać',
    starters: ['Znajdź najgroźniejszą lukę w tym projekcie.', 'Sprawdź, czy w repozytorium nie ma haseł ani kluczy.', 'Sprawdź, co może zrobić ktoś, kto się nie zalogował.'],
  }),
  agent(dashboardBuilder, 'Autor dashboardów', 'Buduje w unimux czytelne dashboardy z prawdziwych liczb projektu.', {
    icon: 'dashboard', tint: 2, job: 'Pokazuje liczby projektu na dashboardzie',
    starters: ['Zrób dashboard z najważniejszymi liczbami tego projektu.', 'Pokaż na wykresie commity z ostatnich 30 dni.', 'Zaproponuj, co warto śledzić w tym projekcie.'],
  }),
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
