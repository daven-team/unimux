// The files that the text of a terminal names: `src/a.ts:42`, `a.rs(42,7)`, `"C:\my app\x.py", line 3`. This only finds what
// looks like one; whether there is such a file, and whether it may be opened, the backend says (`fs:cellFiles`).

export interface PathMention { /** What the backend is asked: the path, with its line after a colon. */ text: string; from: number; to: number }

/** More in one line is a listing, and nobody points at all of it. */
const MOST = 20;
const LONGEST = 1000;

// Up to a space, a quote, a character no file name has, or the line of a box drawn around the text.
const TOKEN = /"([^"\r\n]{1,300})"(?:, line (\d{1,7}))?|[^\s"'`<>|*?\u2500-\u259f]+/g;
const PLACE = /^(.*?[^:(])(?::(\d{1,7})(?::\d{1,7})?|\((\d{1,7})(?:[,:]\s?\d{1,7})?\))(?=$|[:,;.)\]])/;
const OPENS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** Has a folder in it or the ending of a file; an address or a computer of the network is none. */
const isPath = (text: string): boolean => text.length <= LONGEST && !text.includes('://') && !/^[\\/]{2}/.test(text)
  && /[\p{L}\p{N}]/u.test(text) && (/[\\/]/.test(text) || /[^.]?\.[A-Za-z][A-Za-z0-9_-]{0,11}$/.test(text));

/** Without the full stop, comma or bracket that belongs to the sentence. */
function withoutEnd(text: string): string {
  for (;;) {
    const last = text[text.length - 1];
    const opens = OPENS[last];
    if (/[.,;:!]/.test(last ?? '') || (opens && text.split(last).length > text.split(opens).length)) text = text.slice(0, -1);
    else return text;
  }
}

export function pathMentions(text: string): PathMention[] {
  const found: PathMention[] = [];
  for (const match of text.matchAll(TOKEN)) {
    if (found.length === MOST) break;
    const { 0: whole, 1: quoted, 2: quotedLine, index } = match;
    let from = index;
    let token = whole;
    if (quoted !== undefined) {
      from++;
      token = quoted;
    } else {
      // `(a.ts`, `@src/a.ts`, `Update(src/a.ts)`, `--config=a.json`.
      const start = Math.max(/^[([{@,;]*(?:\w+\(@?)?/.exec(token)![0].length, token.lastIndexOf('=') + 1);
      from += start;
      token = token.slice(start);
    }
    const place = PLACE.exec(token);
    const path = place ? place[1] : withoutEnd(token);
    if (!isPath(path)) continue;
    const line = place ? place[2] ?? place[3] : quotedLine;
    found.push({ text: line ? `${path}:${line}` : path, from, to: from + (place ? place[0].length : path.length) });
  }
  return found;
}
