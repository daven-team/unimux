/** Words so long that drawing them needs help (`longWords.css`): a file in base64, a minified script, a key pressed for a minute. */
import './longWords.css';

export const LONG_WORD = 'long-word';
/** The letters of a word that counts as long. */
export const LONG = 200;

/** What ends a word: a space, or a script that writes without them and whose lines end between its words. */
const isEnd = (code: number): boolean =>
  code <= 0x20 || code === 0xa0 || code >= 0x0e00 && code <= 0x0eff || code >= 0x1000 && code <= 0x109f || code >= 0x1780 && code <= 0x17ff
  || code >= 0x2000 && code <= 0x200b || code >= 0x2e80 && code <= 0x9fff || code >= 0xac00 && code <= 0xd7af || code >= 0xf900 && code <= 0xfaff;

/** Where the long words of a text start and end. One of them covers every place a multiple of `LONG` in it, so only those are looked at. */
export function longWords(text: string): [from: number, to: number][] {
  const found: [number, number][] = [];
  for (let at = LONG - 1; at < text.length; at += LONG) {
    if (isEnd(text.charCodeAt(at))) continue;
    let from = at;
    let to = at + 1;
    while (from > 0 && !isEnd(text.charCodeAt(from - 1))) from--;
    while (to < text.length && !isEnd(text.charCodeAt(to))) to++;
    if (to - from >= LONG) found.push([from, to]);
    while (at + LONG < to) at += LONG;
  }
  return found;
}

export const hasLongWord = (text: string): boolean => longWords(text).length > 0;

/** The text in parts: a long word, or what is between two. */
export function wordParts(text: string): { text: string; isLong: boolean }[] {
  const parts: { text: string; isLong: boolean }[] = [];
  let done = 0;
  for (const [from, to] of longWords(text)) {
    if (from > done) parts.push({ text: text.slice(done, from), isLong: false });
    parts.push({ text: text.slice(from, to), isLong: true });
    done = to;
  }
  if (done < text.length || parts.length === 0) parts.push({ text: text.slice(done), isLong: false });
  return parts;
}

/** Marks the long words in the html of a Markdown text. */
export function markLongWords(root: DocumentFragment): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (hasLongWord(node.nodeValue!)) texts.push(node as Text);
  for (const text of texts) {
    text.replaceWith(...wordParts(text.nodeValue!).map((part) => {
      if (!part.isLong) return part.text;
      const word = document.createElement('span');
      word.className = LONG_WORD;
      word.textContent = part.text;
      return word;
    }));
  }
}
