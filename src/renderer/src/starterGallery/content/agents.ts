/** The ready agents, in the order they are shown. Loaded with the page of a new agent only. */
import { FACE_COLORS, type FaceId } from '../../../../shared/agentFaces';
import type { MessageKey } from '../../../../shared/i18n';
import type { ReadyCategory, StarterAgent } from '../types';
import bugHunter from './agents/bug-hunter.md?raw';
import codeGuide from './agents/code-guide.md?raw';
import codeReviewer from './agents/code-reviewer.md?raw';
import dashboardBuilder from './agents/dashboard-builder.md?raw';
import dataAnalyst from './agents/data-analyst.md?raw';
import dependencyKeeper from './agents/dependency-keeper.md?raw';
import docsWriter from './agents/docs-writer.md?raw';
import lookCritic from './agents/look-critic.md?raw';
import morningBrief from './agents/morning-brief.md?raw';
import organizer from './agents/organizer.md?raw';
import pageBuilder from './agents/page-builder.md?raw';
import releaseAssistant from './agents/release-assistant.md?raw';
import researcher from './agents/researcher.md?raw';
import securityChecker from './agents/security-checker.md?raw';
import spendingChecker from './agents/spending-checker.md?raw';
import teacher from './agents/teacher.md?raw';
import teamLead from './agents/team-lead.md?raw';
import testWriter from './agents/test-writer.md?raw';
import translator from './agents/translator.md?raw';
import writingHelper from './agents/writing-helper.md?raw';
import { readStarterFile } from './starterFile';

interface Look { category: ReadyCategory; face: FaceId; tint: number; job: MessageKey; starters: readonly MessageKey[] }

function agent(raw: string, title: MessageKey, about: MessageKey, { category, face, tint, job, starters }: Look): StarterAgent {
  const { name, description, skills, body } = readStarterFile(raw);
  return { kind: 'agent', category, id: name, title, about, description, instructions: body, skills, face, color: FACE_COLORS[tint - 1], job, starters };
}

export const STARTER_AGENTS: readonly StarterAgent[] = [
  agent(codeReviewer, 'Recenzent kodu', 'Sprawdza zmiany przed commitem albo scaleniem i zgłasza tylko prawdziwe problemy, z propozycją poprawki.', {
    category: 'code', face: 'owl', tint: 1, job: 'Znajduje prawdziwe problemy w zmianach',
    starters: ['Sprawdź moje zmiany, zanim zrobię commit.', 'Porównaj tę gałąź z główną i wskaż ryzykowne miejsca.', 'Sprawdź ostatni commit: czy mógł coś zepsuć?'],
  }),
  agent(bugHunter, 'Tropiciel błędów', 'Odtwarza błąd, znajduje jego przyczynę i naprawia go najmniejszą zmianą, z testem.', {
    category: 'code', face: 'cat', tint: 9, job: 'Znajduje przyczynę błędu i ją naprawia',
    starters: ['Uruchom testy i wyjaśnij, dlaczego nie przechodzą.', 'Coś przestało działać po ostatnich zmianach. Znajdź przyczynę.', 'Zapytaj mnie o błąd, a potem znajdź jego przyczynę.'],
  }),
  agent(testWriter, 'Autor testów', 'Wybiera, co warto chronić testem, i pisze testy w stylu Twojego projektu.', {
    category: 'code', face: 'bear', tint: 6, job: 'Pisze testy, które naprawdę coś chronią',
    starters: ['Znajdź najważniejszy kod bez testów i dopisz je.', 'Napisz testy do moich ostatnich zmian.', 'Wskaż testy, które niczego nie sprawdzają.'],
  }),
  agent(docsWriter, 'Autor dokumentacji', 'Pisze i naprawia dokumentację, która zgadza się z kodem.', {
    category: 'code', face: 'rabbit', tint: 8, job: 'Pisze dokumentację zgodną z kodem',
    starters: ['Sprawdź, czy README zgadza się z kodem, i popraw je.', 'Opisz, jak uruchomić projekt od zera.', 'Opisz dla nowej osoby, z czego składa się ten projekt.'],
  }),
  agent(releaseAssistant, 'Asystent wydania', 'Przygotowuje wydanie według zasad projektu i pyta przed każdym krokiem, którego nie da się cofnąć.', {
    category: 'code', face: 'frog', tint: 5, job: 'Prowadzi wydanie krok po kroku',
    starters: ['Sprawdź, czy projekt jest gotowy do wydania.', 'Napisz notatki wydania od ostatniego tagu.', 'Powiedz, jaki numer powinna mieć następna wersja i dlaczego.'],
  }),
  agent(securityChecker, 'Strażnik bezpieczeństwa', 'Szuka w kodzie miejsc, którymi ktoś obcy mógłby się dostać, i mówi, jak je zamknąć. Niczego nie zmienia.', {
    category: 'code', face: 'hedgehog', tint: 2, job: 'Szuka dziur w zabezpieczeniach, zanim zrobi to ktoś inny',
    starters: ['Sprawdź, czy w kodzie albo w historii nie ma haseł i kluczy.', 'Przejrzyj moje ostatnie zmiany pod kątem bezpieczeństwa.', 'Pokaż, gdzie ten projekt przyjmuje dane z zewnątrz i co z nimi robi.'],
  }),
  agent(dependencyKeeper, 'Opiekun zależności', 'Odświeża biblioteki projektu małymi krokami, po każdym uruchamia testy i cofa to, co psuje.', {
    category: 'code', face: 'robot', tint: 7, job: 'Aktualizuje biblioteki po jednej i sprawdza, czy nic nie pękło',
    starters: ['Pokaż, które biblioteki są nieaktualne, i powiedz, od czego zacząć.', 'Zrób teraz tylko małe i bezpieczne aktualizacje.', 'Znajdź biblioteki, których ten projekt już nie używa.'],
  }),
  agent(codeGuide, 'Przewodnik po kodzie', 'Oprowadza po projekcie prostymi słowami i pokazuje dokładne miejsca w plikach. Niczego nie zmienia.', {
    category: 'code', face: 'sprout', tint: 4, job: 'Wyjaśnia, jak działa projekt i gdzie co leży',
    starters: ['Oprowadź mnie po tym projekcie w pięć minut.', 'Pokaż krok po kroku, co się dzieje po uruchomieniu programu.', 'Zapytaj mnie, co chcę zmienić, i pokaż, gdzie to jest w kodzie.'],
  }),
  agent(pageBuilder, 'Twórca stron', 'Buduje strony i ekrany z prawdziwymi słowami, sprawdza je w wąskim i szerokim oknie i mówi, jak je otworzyć.', {
    category: 'pages', face: 'frog', tint: 9, job: 'Buduje strony i ekrany, które da się od razu obejrzeć',
    starters: ['Zapytaj mnie o trzy rzeczy i zbuduj prostą stronę mojej firmy.', 'Popraw stronę główną tego projektu, żeby dobrze działała na telefonie.', 'Dodaj do tego projektu nowy ekran w tym samym stylu.'],
  }),
  agent(lookCritic, 'Krytyk wyglądu', 'Ogląda stronę, ekran albo zdjęcie ekranu i podaje najwyżej siedem poprawek, od najważniejszej.', {
    category: 'pages', face: 'owl', tint: 9, job: 'Ogląda ekran i mówi, co przeszkadza i jak to poprawić',
    starters: ['Wkleję zdjęcie ekranu. Powiedz, co w nim przeszkadza.', 'Obejrzyj ten projekt i wskaż trzy najważniejsze poprawki wyglądu.', 'Sprawdź, czy wszystkie ekrany tego projektu są w jednym stylu.'],
  }),
  agent(writingHelper, 'Pomocnik pisania', 'Pisze i poprawia maile, wiadomości i inne teksty. Zachowuje Twój styl i niczego nie wysyła.', {
    category: 'texts', face: 'sprout', tint: 7, job: 'Pisze i poprawia maile i teksty',
    starters: ['Popraw tekst, który wkleję, ale zachowaj mój styl.', 'Napisz maila z kilku moich punktów.', 'Wkleję wiadomość. Zaproponuj krótką odpowiedź.'],
  }),
  agent(translator, 'Tłumacz', 'Tłumaczy tak, jakby tekst od razu powstał w tym języku. W aplikacjach pilnuje zmiennych i długości.', {
    category: 'texts', face: 'rabbit', tint: 3, job: 'Tłumaczy teksty i napisy w aplikacji, z zachowaniem stylu',
    starters: ['Wkleję tekst. Zapytaj mnie, na jaki język go przetłumaczyć.', 'Znajdź w tym projekcie napisy, którym brakuje tłumaczenia.', 'Sprawdź tłumaczenia w tym projekcie i wskaż błędy.'],
  }),
  agent(dashboardBuilder, 'Twórca kart', 'Buduje w unimux czytelny pulpit z prawdziwych liczb projektu.', {
    category: 'data', face: 'robot', tint: 2, job: 'Zamienia dane w karty na pulpicie',
    starters: ['Zrób pulpit z najważniejszymi liczbami tego projektu.', 'Pokaż na wykresie commity z ostatnich 30 dni.', 'Zaproponuj, co warto śledzić w tym projekcie.'],
  }),
  agent(dataAnalyst, 'Analityk danych', 'Najpierw sprawdza, czy danym można ufać, potem liczy i pokazuje, skąd ma każdą liczbę. Źródła tylko czyta.', {
    category: 'data', face: 'bear', tint: 10, job: 'Czyta pliki CSV i bazy i odpowiada na pytania o liczby',
    starters: ['Znajdź w tym projekcie pliki z danymi i powiedz, co z nich wynika.', 'Podam Ci plik CSV. Sprawdź, czy tym danym można ufać.', 'Zapytaj mnie, co chcę wiedzieć, i policz to z moich danych.'],
  }),
  agent(spendingChecker, 'Strażnik wydatków', 'Szuka w wyciągu subskrypcji, opłat i podwójnych płatności. Czyta tylko pliki, które dostanie, i nie doradza w finansach.', {
    category: 'data', face: 'cat', tint: 6, job: 'Znajduje w wyciągu opłaty, o których się zapomina',
    starters: ['Dodam wyciąg z konta. Znajdź subskrypcje i opłaty.', 'Policz, ile rocznie kosztują moje stałe opłaty.', 'Sprawdź, czy coś nie zostało opłacone dwa razy.'],
  }),
  agent(teamLead, 'Kierownik', 'Planuje pracę, proponuje zespół agentów, rozdaje im zadania, sprawdza odpowiedzi i mówi Ci, co wyszło.', {
    category: 'everyday', face: 'bear', tint: 3, job: 'Prowadzi zespół agentów i odpowiada za wynik',
    starters: ['Zbuduj mi zespół, który zajmie się tym:', 'Zaplanuj tę pracę i rozdziel ją między agentów:', 'Zobacz, jakich mam agentów, i powiedz, kogo brakuje w tym projekcie.'],
  }),
  agent(organizer, 'Organizator', 'Zamienia luźne notatki i zadania w krótki plan w dobrej kolejności.', {
    category: 'everyday', face: 'hedgehog', tint: 10, job: 'Układa notatki i zadania w krótki plan',
    starters: ['Wkleję Ci notatki. Zrób z nich krótki plan.', 'Zapytaj mnie, co mam do zrobienia, i ułóż to po kolei.', 'Znajdź w tym projekcie notatki i listy zadań i zbierz z nich plan.'],
  }),
  agent(researcher, 'Badacz', 'Szuka w oryginałach, nie w streszczeniach, i przy każdej odpowiedzi mówi, jak bardzo jest pewna.', {
    category: 'everyday', face: 'cat', tint: 8, job: 'Szuka odpowiedzi w źródłach i podaje, skąd je ma',
    starters: ['Zapytaj mnie, czego chcę się dowiedzieć, i znajdź odpowiedź ze źródłami.', 'Porównaj trzy rozwiązania, które podam, i powiedz, czym się różnią.', 'Podam Ci jedno zdanie. Sprawdź, czy to prawda.'],
  }),
  agent(teacher, 'Nauczyciel', 'Zaczyna od tego, co już umiesz, tłumaczy po jednej rzeczy i daje podpowiedzi, zanim pokaże rozwiązanie.', {
    category: 'everyday', face: 'owl', tint: 5, job: 'Uczy krok po kroku i sprawdza, czy już umiesz',
    starters: ['Chcę się czegoś nauczyć. Zapytaj mnie czego i ułóż krótki plan.', 'Naucz mnie podstaw Gita na małych przykładach.', 'Wybierz fragment tego projektu i naucz mnie, jak działa.'],
  }),
  agent(morningBrief, 'Poranny przegląd', 'Czyta historię, otwartą pracę i wyniki testów i streszcza je w kilku wierszach. Niczego nie zmienia.', {
    category: 'everyday', face: 'robot', tint: 5, job: 'Mówi, co się zmieniło w projekcie i co zrobić najpierw',
    starters: ['Co się zmieniło od wczoraj i od czego dziś zacząć?', 'Pokaż pracę, która jest zaczęta i niedokończona.', 'Streść mi ostatni tydzień w tym projekcie.'],
  }),
];

/** Those a person begins with, one for each kind of work; the others follow in their order. The empty app offers the first four. */
const FIRST: readonly string[] = ['team-lead', 'code-reviewer', 'page-builder', 'writing-helper', 'bug-hunter', 'organizer', 'researcher'];
const rank = ({ id }: StarterAgent): number => (FIRST.includes(id) ? FIRST.indexOf(id) : FIRST.length);
export const AGENTS_TO_BEGIN_WITH: readonly StarterAgent[] = [...STARTER_AGENTS].sort((a, b) => rank(a) - rank(b));
