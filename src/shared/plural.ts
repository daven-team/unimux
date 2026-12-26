// Apart from the views that count, so the start of the app never loads them for it.
/** The Polish plural form of a count (1 zadanie, 2-4 zadania, 5 zadań, 12 zadań, 22 zadania); it picks the message key. */
export function polishPlural(n: number): 'one' | 'few' | 'many' {
  if (n === 1) return 'one';
  const tens = n % 100, ones = n % 10;
  return ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? 'few' : 'many';
}
