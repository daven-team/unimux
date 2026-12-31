// The web addresses written out in the text of a terminal. Programs that mark their links themselves (OSC 8) need none of this.

export interface WebLink { url: string; from: number; to: number }

// Up to a space, a quote or bracket that cannot be in an address, or the line of a box drawn around the text.
const ADDRESS = /https?:\/\/[^\s"'<>`{}|\\^\u2500-\u259f]+/gi;
const PAIRS: Readonly<Record<string, string>> = { ')': '(', ']': '[' };

/** Every address in `text` with its place; the full stop, comma or bracket that belongs to the sentence stays out. */
export function webLinks(text: string): WebLink[] {
  const found: WebLink[] = [];
  for (const { 0: match, index } of text.matchAll(ADDRESS)) {
    let url = match;
    for (;;) {
      const last = url[url.length - 1];
      const opens = PAIRS[last];
      if (/[.,;:!?*]/.test(last) || (opens && url.split(last).length > url.split(opens).length)) url = url.slice(0, -1);
      else break;
    }
    if (URL.canParse(url) && new URL(url).host) found.push({ url, from: index, to: index + url.length });
  }
  return found;
}
