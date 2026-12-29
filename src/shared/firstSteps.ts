// The first steps an empty chat offers: prepared sentences, free until one is picked, each with what is known about the project.
import type { MessageKey, MessageParams } from './i18n';

/** What the first steps of an empty chat know of its project. The texts are ready to be shown: one line, cut, nothing invisible. */
export interface ProjectFacts {
  /** The names of the files that Git says have changed; null while nobody asked it. */
  changed: readonly string[] | null;
  lastCommit: string | null;
  /** A file that tells about the project. */
  readme: string | null;
  /** Nothing is in the folder yet. */
  isEmpty: boolean;
}

/** A sentence that an agent offers. */
export interface Example {
  text: string;
  /** What stands on its row, where the sentence is too long for one. */
  label?: string;
  about?: string;
}

export interface FirstStep {
  id: string;
  label: string;
  /** What is sent. It never holds a word of the project: a file name could be an instruction to the agent. */
  text: string;
  about?: string;
  /** Something of the project belongs under it, which may come later or never. */
  hasFact?: boolean;
}

type Tr = (key: MessageKey, params?: MessageParams) => string;
type Fact = 'changes' | 'lastCommit' | 'readme';

/** The prepared sentences that a fact belongs to. Files hold them in the language of their day, so in another one a row only loses its fact. */
const FACT_OF: Partial<Record<MessageKey, Fact>> = {
  'Sprawdź moje zmiany i wskaż błędy': 'changes',
  'Sprawdź moje zmiany, zanim zrobię commit.': 'changes',
  'Coś przestało działać po ostatnich zmianach. Znajdź przyczynę.': 'changes',
  'Napisz testy do moich ostatnich zmian.': 'changes',
  'Sprawdź ostatni commit: czy mógł coś zepsuć?': 'lastCommit',
  'Napisz notatki wydania od ostatniego tagu.': 'lastCommit',
  'Pokaż na wykresie commity z ostatnich 30 dni.': 'lastCommit',
  'Oprowadź mnie po tym projekcie': 'readme',
  'Sprawdź, czy README zgadza się z kodem, i popraw je.': 'readme',
  'Opisz, jak uruchomić projekt od zera.': 'readme',
  'Opisz dla nowej osoby, z czego składa się ten projekt.': 'readme',
};

/**
 * What an agent without examples of its own offers, as far as it fits the project: nothing is there to check where nothing changed,
 * and nothing to show in an empty folder.
 */
export function preparedSteps(order: ProjectFacts | null): MessageKey[] {
  if (order?.isEmpty) return [];
  const tour: MessageKey = 'Oprowadź mnie po tym projekcie';
  if (order?.changed?.length !== 0) return ['Sprawdź moje zmiany i wskaż błędy', tour];
  return order.lastCommit === null ? [tour] : ['Sprawdź ostatni commit: czy mógł coś zepsuć?', tour];
}

const factOf = (text: string, tr: Tr): Fact | undefined =>
  (Object.keys(FACT_OF) as MessageKey[]).filter((key) => tr(key) === text).map((key) => FACT_OF[key])[0];

/** So many names say which files are meant. */
const NAMES = 2;

function wordsOf(fact: Fact, { changed, lastCommit, readme }: ProjectFacts, tr: Tr): string | undefined {
  if (fact === 'changes') {
    if (!changed?.length) return undefined;
    const names = changed.slice(0, NAMES).join(', ');
    return changed.length <= NAMES ? tr('Zmienione: {names}', { names }) : tr('Zmienione pliki: {count}, np. {names}', { count: changed.length, names });
  }
  if (fact === 'lastCommit') return lastCommit === null ? undefined : tr('Ostatni commit: {title}', { title: lastCommit });
  return readme === null ? undefined : tr('W projekcie jest {file}', { file: readme });
}

/** What fits the project stands first, a step that the project has nothing for stands last. */
const RANK: Record<Fact, number> = { changes: 0, lastCommit: 1, readme: 2 };
const ANY = 3;
const NOTHING_FOR_IT = 4;

/** The agent itself looks for a first task; in an empty folder it asks what the user wants to begin there. */
const lastStep = (isEmpty: boolean, tr: Tr): FirstStep => isEmpty
  ? {
    id: 'begin',
    label: tr('Pomóż mi zacząć nowy projekt'),
    text: tr('Ten folder jest jeszcze pusty. Zapytaj mnie, co chcę w nim zrobić, i zaproponuj krótki plan. Niczego jeszcze nie twórz.'),
    about: tr('Zapytam, co chcesz zrobić, i ułożę krótki plan.'),
  }
  : {
    id: 'look',
    label: tr('Rozejrzyj się i zaproponuj pierwsze zadania'),
    text: tr('Rozejrzyj się po projekcie, niczego nie zmieniaj, i zaproponuj trzy pierwsze zadania. Zapytaj mnie, które wybrać, i podaj je jako opcje do wyboru.'),
    about: tr('Przeczytam projekt, zużyje to trochę limitu.'),
  };

/**
 * The rows for `examples`, the sentences an agent offers, and after them the one that lets the agent itself begin. Not after
 * those the agent brought itself (`isOwn`): they are in the language of whoever wrote them, and a row of the app beside them
 * would make a list of two languages.
 * `order`: the facts that were there when the rows came up. What comes later fills a row and moves none.
 */
export function firstSteps(examples: readonly Example[], facts: ProjectFacts | null, order: ProjectFacts | null, tr: Tr, { isOwn = false } = {}): FirstStep[] {
  const steps = examples.map(({ text, label = text, about }, i) => {
    const fact = factOf(text, tr);
    const hasWords = fact !== undefined && order !== null && wordsOf(fact, order, tr) !== undefined;
    const rank = fact === undefined || order === null ? ANY : hasWords ? RANK[fact] : NOTHING_FOR_IT;
    // Once Git has answered, a row without a word gets none later: it needs no room for it.
    const hasFact = hasWords || fact !== undefined && !order?.changed;
    const step: FirstStep = { id: String(i), label, text, about, ...(hasFact && { hasFact, about: facts ? wordsOf(fact, facts, tr) : undefined }) };
    return { rank, step };
  });
  return [...steps.sort((a, b) => a.rank - b.rank).map(({ step }) => step), ...(isOwn ? [] : [lastStep(order?.isEmpty === true, tr)])];
}
