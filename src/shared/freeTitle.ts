/** A title that nothing has yet: itself, or the first free one with a number behind it, `Review (2)`. The number is no word, so it reads the same in every language. */
export function freeTitle(title: string, taken: readonly string[], max = Infinity): string {
  if (!taken.includes(title)) return title;
  const stem = title.replace(/ \(\d+\)$/, '');
  for (let n = 2; ; n++) {
    const number = ` (${n})`;
    const free = `${stem.slice(0, max - number.length)}${number}`;
    if (!taken.includes(free)) return free;
  }
}
