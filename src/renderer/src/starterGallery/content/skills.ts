/** The ready skills: the gallery offers them, and some ready agents need one. */
import type { MessageKey } from '../../../../shared/i18n';
import type { IconName } from '../../ui/icons/registry';
import type { ReadyCategory, StarterSkill } from '../types';
import accessibilityCheck from './skills/accessibility-check.md?raw';
import agentWriting from './skills/agent-writing.md?raw';
import apiDesign from './skills/api-design.md?raw';
import bugReport from './skills/bug-report.md?raw';
import chartChoice from './skills/chart-choice.md?raw';
import codeReviewMethod from './skills/code-review-method.md?raw';
import commitMessage from './skills/commit-message.md?raw';
import dataCheck from './skills/data-check.md?raw';
import databaseChange from './skills/database-change.md?raw';
import findTheCause from './skills/find-the-cause.md?raw';
import interfaceReview from './skills/interface-review.md?raw';
import meetingNotes from './skills/meeting-notes.md?raw';
import pageCopy from './skills/page-copy.md?raw';
import plainWriting from './skills/plain-writing.md?raw';
import projectPlan from './skills/project-plan.md?raw';
import releaseChecklist from './skills/release-checklist.md?raw';
import releaseNotes from './skills/release-notes.md?raw';
import researchSources from './skills/research-sources.md?raw';
import safeRefactor from './skills/safe-refactor.md?raw';
import securityPass from './skills/security-pass.md?raw';
import sheetCleanup from './skills/sheet-cleanup.md?raw';
import skillWriting from './skills/skill-writing.md?raw';
import testDesign from './skills/test-design.md?raw';
import translationCheck from './skills/translation-check.md?raw';
import { readStarterFile } from './starterFile';

function skill(raw: string, category: ReadyCategory, icon: IconName, title: MessageKey, about: MessageKey): StarterSkill {
  const { name, description } = readStarterFile(raw);
  return { kind: 'skill', category, icon, id: name, title, about, description, text: raw.replaceAll('\r\n', '\n') };
}

export const STARTER_SKILLS: readonly StarterSkill[] = [
  skill(codeReviewMethod, 'code', 'eye', 'Metoda przeglądu kodu', 'Przegląd w kilku przejściach i tylko prawdziwe problemy.'),
  skill(testDesign, 'code', 'checklist', 'Dobór testów', 'Które przypadki warto sprawdzić testem, a które nie.'),
  skill(bugReport, 'code', 'warning', 'Zgłoszenie błędu', 'Opis błędu, z którym ktoś inny może od razu zacząć pracę.'),
  skill(commitMessage, 'code', 'commit', 'Commity i ich opisy', 'Podział na commity i opisy, które mówią, po co jest zmiana.'),
  skill(releaseChecklist, 'code', 'tag', 'Lista kontrolna wydania', 'Co sprawdzić przed wydaniem wersji, w trakcie i po publikacji.'),
  skill(findTheCause, 'code', 'search', 'Szukanie przyczyny', 'Od objawu do przyczyny, bez zgadywania.'),
  skill(safeRefactor, 'code', 'refresh', 'Bezpieczna przebudowa', 'Porządki w kodzie małymi krokami, bez zmiany działania.'),
  skill(databaseChange, 'code', 'database', 'Zmiany w bazie', 'Migracje, które da się cofnąć i które nie zatrzymują aplikacji.'),
  skill(apiDesign, 'code', 'plug', 'Projekt API', 'Nazwy, błędy i zmiany, które nikomu niczego nie psują.'),
  skill(securityPass, 'code', 'shield', 'Przegląd zabezpieczeń', 'Dane z zewnątrz, uprawnienia, sekrety i zachowanie przy błędach.'),
  skill(interfaceReview, 'pages', 'palette', 'Ocena ekranu', 'Cel, porządek, odstępy, kontrast i stany ekranu.'),
  skill(accessibilityCheck, 'pages', 'people', 'Dostępność', 'Obsługa samą klawiaturą, z czytnikiem ekranu i dużym tekstem.'),
  skill(pageCopy, 'pages', 'layout', 'Tekst na stronę', 'Co mówi nagłówek, co przycisk, a co można skreślić.'),
  skill(plainWriting, 'texts', 'edit', 'Proste pisanie', 'Krótkie zdania, zwykłe słowa, najważniejsze na początku.'),
  skill(meetingNotes, 'texts', 'note', 'Notatki ze spotkania', 'Ustalenia, zadania i otwarte pytania z luźnych notatek.'),
  skill(translationCheck, 'texts', 'chat', 'Sprawdzenie tłumaczenia', 'Sens, ton, stałe słowa i miejsce na ekranie.'),
  skill(releaseNotes, 'texts', 'changelog', 'Notatki wydania', 'Co zyska użytkownik, co się zmieni i co musi zrobić.'),
  skill(chartChoice, 'data', 'chart', 'Dobór wykresu', 'Który wykres pokaże to, o co pytasz, i jak go opisać.'),
  skill(sheetCleanup, 'data', 'table', 'Porządki w arkuszu', 'Braki, powtórzenia i mieszane formaty, bez utraty danych.'),
  skill(dataCheck, 'data', 'ok', 'Sprawdzenie danych', 'Czy tym danym można ufać i jak duży może być błąd.'),
  skill(researchSources, 'work', 'link', 'Szukanie w źródłach', 'Co jest pewne, co prawdopodobne, a czego nie wiadomo.'),
  skill(projectPlan, 'work', 'calendar', 'Plan projektu', 'Kroki liczone od celu, ryzyka i pierwszy tydzień.'),
  skill(skillWriting, 'work', 'skills', 'Pisanie umiejętności', 'Jak zamienić powtarzaną instrukcję w umiejętność.'),
  skill(agentWriting, 'work', 'agent', 'Instrukcje dla agenta', 'Jedno zadanie, jasny wynik i granice.'),
];

/** Of a skill that an agent of the gallery names. */
export const starterSkill = (name: string): StarterSkill | undefined => STARTER_SKILLS.find((skill) => skill.id === name);
