// "12 wierszy", "3 zmiany": a count with its word in the right form. The words are the database's own: '{count} wierszy' of the
// terminal means lines.
import type { MessageKey } from './i18n';
import { polishPlural } from './teamPanel';

const WORDS: Record<'rows' | 'changes', Record<ReturnType<typeof polishPlural>, MessageKey>> = {
  rows: { one: '1 wiersz', few: '{n} wiersze', many: '{n} wierszy' },
  changes: { one: '1 zmiana', few: '{n} zmiany', many: '{n} zmian' },
};

interface Words { tr: (key: MessageKey, params?: Record<string, string | number>) => string; language: string }

export const countOf = ({ tr, language }: Words, what: keyof typeof WORDS, n: number): string => tr(WORDS[what][polishPlural(n)], { n: new Intl.NumberFormat(language).format(n) });
