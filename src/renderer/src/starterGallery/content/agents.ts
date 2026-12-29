/** The ready agents, in the order they are shown. Loaded with the page of a new agent only. */
import { FACE_COLORS, type FaceId } from '../../../../shared/agentFaces';
import type { MessageKey } from '../../../../shared/i18n';
import type { ReadyCategory, StarterAgent } from '../types';
import bugHunter from './agents/bug-hunter.md?raw';
import codeReviewer from './agents/code-reviewer.md?raw';
import dashboardBuilder from './agents/dashboard-builder.md?raw';
import docsWriter from './agents/docs-writer.md?raw';
import organizer from './agents/organizer.md?raw';
import releaseAssistant from './agents/release-assistant.md?raw';
import testWriter from './agents/test-writer.md?raw';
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
  agent(organizer, 'Organizator', 'Zamienia luźne notatki i zadania w krótki plan w dobrej kolejności.', {
    category: 'everyday', face: 'hedgehog', tint: 10, job: 'Układa notatki i zadania w krótki plan',
    starters: ['Wkleję Ci notatki. Zrób z nich krótki plan.', 'Zapytaj mnie, co mam do zrobienia, i ułóż to po kolei.', 'Znajdź w tym projekcie notatki i listy zadań i zbierz z nich plan.'],
  }),
  agent(bugHunter, 'Tropiciel błędów', 'Odtwarza błąd, znajduje jego przyczynę i naprawia go najmniejszą zmianą, z testem.', {
    category: 'code', face: 'cat', tint: 9, job: 'Znajduje przyczynę błędu i ją naprawia',
    starters: ['Uruchom testy i wyjaśnij, dlaczego nie przechodzą.', 'Coś przestało działać po ostatnich zmianach. Znajdź przyczynę.', 'Zapytaj mnie o błąd, a potem znajdź jego przyczynę.'],
  }),
  agent(writingHelper, 'Pomocnik pisania', 'Pisze i poprawia maile, wiadomości i inne teksty. Zachowuje Twój styl i niczego nie wysyła.', {
    category: 'texts', face: 'sprout', tint: 7, job: 'Pisze i poprawia maile i teksty',
    starters: ['Popraw tekst, który wkleję, ale zachowaj mój styl.', 'Napisz maila z kilku moich punktów.', 'Wkleję wiadomość. Zaproponuj krótką odpowiedź.'],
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
    category: 'code', face: 'frog', tint: 5, job: 'Przygotowuje wydanie krok po kroku',
    starters: ['Sprawdź, czy projekt jest gotowy do wydania.', 'Napisz notatki wydania od ostatniego tagu.', 'Powiedz, jaki numer powinna mieć następna wersja i dlaczego.'],
  }),
  agent(dashboardBuilder, 'Autor pulpitu', 'Buduje w unimux czytelny pulpit z prawdziwych liczb projektu.', {
    category: 'data', face: 'robot', tint: 2, job: 'Pokazuje liczby projektu na pulpicie',
    starters: ['Zrób pulpit z najważniejszymi liczbami tego projektu.', 'Pokaż na wykresie commity z ostatnich 30 dni.', 'Zaproponuj, co warto śledzić w tym projekcie.'],
  }),
];
