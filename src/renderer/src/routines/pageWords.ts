/**
 * One name for one thing on the page of the automations. The routine engine and the saved runs tell their errors with the names
 * of the parts it is made of (a schedule, a workflow, a turn); here they get the words of the page.
 */
import type { MessageKey } from '../../../shared/i18n';

const NOT_SAVED: MessageKey = 'Nie udało się zapisać automatyzacji.';
const GONE: MessageKey = 'Tej automatyzacji już nie ma.';
const READ_ONLY: MessageKey = 'Automatyzacje są tylko do odczytu: plik jest nieczytelny albo zapisała go nowsza wersja unimux.';
const NO_PROJECT: MessageKey = 'Projekt tej automatyzacji już nie istnieje.';

export const PAGE_WORDS: Readonly<Record<string, MessageKey>> = {
  'Polecenie jest wymagane.': 'Napisz, co ma zrobić.',
  'Wybierz agenta albo profil CLI.': 'Wybierz, kto ma to zrobić.',
  'Nie udało się zapisać harmonogramu.': NOT_SAVED,
  'Nie udało się zapisać przepływu pracy.': NOT_SAVED,
  'Nie udało się zapisać stanu przepływu pracy.': 'Nie udało się zapisać stanu automatyzacji.',
  'Nie ma tego zadania w harmonogramie.': GONE,
  'Nie ma tego przepływu pracy.': GONE,
  'To zadanie zmieniło się w międzyczasie. Otwórz je ponownie i wprowadź zmiany jeszcze raz.': 'Ta automatyzacja zmieniła się w międzyczasie. Otwórz ją ponownie i wprowadź zmiany jeszcze raz.',
  'Harmonogram jest tylko do odczytu: plik jest nieczytelny albo zapisała go nowsza wersja unimux.': READ_ONLY,
  'Przepływy pracy są tylko do odczytu: plik jest nieczytelny albo zapisała go nowsza wersja unimux.': READ_ONLY,
  'Przepływ pracy może mieć najwyżej 100 kroków.': 'Automatyzacja może mieć najwyżej 100 kroków.',
  'Ten przepływ pracy już działa.': 'Ta automatyzacja już działa.',
  'Automatyzacja jest wstrzymana.': 'Automatyzacje są wstrzymane.',
  'Agent tego zadania już nie istnieje.': 'Agent tej automatyzacji już nie istnieje.',
  'Profil tego zadania już nie istnieje.': 'Profil tej automatyzacji już nie istnieje.',
  'Projekt tego zadania już nie istnieje.': NO_PROJECT,
  'Projekt tego przepływu pracy już nie istnieje.': NO_PROJECT,
  // Of runs saved while the scripts had a pause of their own.
  'Skrypty są wstrzymane w ustawieniach.': 'Automatyzacje były wstrzymane.',
  'Skrypty są wstrzymane. Wznów je na stronie Pulpit.': 'Automatyzacje były wstrzymane.',
  'Tura agenta nie powiodła się.': 'Agent nie dokończył pracy.',
};

/** An error or a reason in the words of the page, for `errorText`; what the system said stays as it is. */
export const pageWords = (error: string): string => (Object.hasOwn(PAGE_WORDS, error) ? PAGE_WORDS[error] : error);
