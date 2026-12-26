// "12 wierszy", "3 zmiany": a count with its word in the right form. The words are the database's own: '{count} wierszy' of the
// terminal means lines.
import type { MessageKey } from './i18n';
import { polishPlural } from './teamPanel';

const WORDS: Record<'rows' | 'changes' | 'keys', Record<ReturnType<typeof polishPlural>, MessageKey>> = {
  rows: { one: '1 wiersz', few: '{n} wiersze', many: '{n} wierszy' },
  changes: { one: '1 zmiana', few: '{n} zmiany', many: '{n} zmian' },
  keys: { one: '1 klucz', few: '{n} klucze', many: '{n} kluczy' },
};

interface Words { tr: (key: MessageKey, params?: Record<string, string | number>) => string; language: string }

/** `isMore`: at least that many ("500+ wierszy"). */
export const countOf = ({ tr, language }: Words, what: keyof typeof WORDS, n: number, isMore = false): string =>
  tr(WORDS[what][isMore ? 'many' : polishPlural(n)], { n: `${new Intl.NumberFormat(language).format(n)}${isMore ? '+' : ''}` });
