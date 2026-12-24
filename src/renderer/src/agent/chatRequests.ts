/** What the menu of a chat asks its agent for: the words come into the composer, and the user reads and sends them. */
import type { MessageKey } from '../../../shared/i18n';
import type { IconName } from '../ui/icons/registry';
import { useAgentUi } from './agentUi';

export const REQUESTS: readonly { id: string; label: MessageKey; icon: IconName; text: MessageKey }[] = [
  {
    id: 'save-skill', label: 'Zapisz jako umiejętność', icon: 'skills',
    text: 'Zapisz to, co zrobiliśmy w tej rozmowie, jako umiejętność.\n\nNajpierw sprawdź narzędziem skills serwera unimux (action: list), czy nie ma już podobnej. Jeśli jest, uzupełnij ją zamiast tworzyć drugą. Opisz ogólne kroki, które przydadzą się następnym razem: kiedy ich użyć, co zrobić po kolei i jak sprawdzić wynik. Bez dat, kluczy, haseł i prywatnych danych. Zapisz ją tym samym narzędziem (action: create) w tym projekcie i napisz mi, gdzie jest. Jeśli pasuje do wszystkich projektów, najpierw mnie zapytaj.',
  },
  {
    id: 'make-agent', label: 'Zrób z tego agenta', icon: 'agent',
    text: 'Zrób z tej rozmowy agenta w unimux, który następnym razem wykona taką pracę sam.\n\nNajpierw sprawdź narzędziem agents serwera unimux (action: list), czy nie ma już podobnego. Potem pokaż mi nazwę, opis w jednym zdaniu i pełne instrukcje: co agent robi krok po kroku, co sprawdza, co zgłasza i kiedy pyta. Bez dat, kluczy, haseł i prywatnych danych. Gdy się zgodzę, zapisz go tym samym narzędziem (action: create) z uprawnieniem „Pytaj”.',
  },
];

export const seedRequest = (threadId: string, text: string): void => useAgentUi.setState({ composerSeed: { key: threadId, text } });
