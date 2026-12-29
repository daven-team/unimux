// What "Co nowego" makes of release notes: a title, a lead and groups of short points. What new
// notes have to look like is in scripts/release-lib.mjs (`notesProblems`); older ones are longer and are read as they are.
import { compareVersions, parseInline, type ChangelogEntry, type Inline } from './changelog';

export interface NewsPoint {
  /** Its name; empty for a point that is one plain sentence. */
  head: string;
  text: Inline[];
  /** The rest of a long one: behind "więcej". */
  more: Inline[];
}
export type NewsPart = { kind: 'group'; title: Inline[] } | { kind: 'text'; text: Inline[] } | { kind: 'points'; points: NewsPoint[] };
export interface News { title: string; lead: Inline[][]; parts: NewsPart[] }

/** Notes written before the points had a limit: about three lines stay, the rest is one click away. */
const SHORT = 130;
const WORTH_HIDING = 110;

const count = (text: string, sign: RegExp): number => text.match(sign)?.length ?? 0;

/** The first whole sentences of a long text and what follows them. */
export function splitLong(text: string): [string, string] {
  if (text.length < SHORT + WORTH_HIDING) return [text, ''];
  for (const match of text.matchAll(/[.!?](?=\s+["“(`*]?\p{Lu})/gu)) {
    const at = match.index + 1;
    const before = text.slice(0, at);
    // Never inside `code`, a bracket, a quotation or bold words.
    const isOpen = count(before, /`/g) % 2 > 0 || count(before, /\(/g) > count(before, /\)/g) || count(before, /"/g) % 2 > 0 || count(before, /\*\*/g) % 2 > 0;
    if (isOpen || at < SHORT / 2) continue;
    return text.length - at >= WORTH_HIDING / 2 ? [before, text.slice(at).trim()] : [text, ''];
  }
  return [text, ''];
}

function pointOf(raw: string): NewsPoint {
  const name = /^\*\*([^*]+)\*\*\s*/.exec(raw);
  const [text, more] = splitLong(name ? raw.slice(name[0].length) : raw);
  // It stands on a line of its own: no full stop, and no colon that led into the sentence.
  return { head: name ? name[1].trim().replace(/[.:]$/, '') : '', text: parseInline(text), more: parseInline(more) };
}

const TITLE = /^(?:#\s+)?unimux\s+\d+\.\d+\.\d+(?:\s+-\s+(.*))?$/i;
/** What `# unimux X.Y.Z - Title` calls the version, also as the name of its release on GitHub; empty without a title. */
export const newsTitle = (line: string): string => TITLE.exec(line.trim())?.[1]?.trim() ?? '';

export function parseNews(markdown: string): News {
  const news: News = { title: '', lead: [], parts: [] };
  let points: string[] | null = null;
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length) {
      const text = parseInline(paragraph.join(' '));
      if (news.parts.length) news.parts.push({ kind: 'text', text }); else news.lead.push(text);
    }
    if (points) news.parts.push({ kind: 'points', points: points.map(pointOf) });
    paragraph = [];
    points = null;
  };
  for (const raw of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (line.startsWith('# ') && TITLE.test(line)) { news.title = newsTitle(line); continue; }
    // A line that is only a picture: a later release may have one, and this version draws none.
    if (/^Validated with\b/i.test(line) || /^!\[[^\]]*\]\([^)]*\)$/.test(line.trim())) continue;
    // A blank line ends a paragraph; between two points it means nothing.
    if (!line.trim()) { if (paragraph.length) flush(); continue; }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) { flush(); news.parts.push({ kind: 'group', title: parseInline(heading[1]) }); continue; }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) { if (paragraph.length) flush(); (points ??= []).push(bullet[1]); continue; }
    if (points && /^\s{2,}\S/.test(line)) { points[points.length - 1] += ` ${line.trim()}`; continue; }
    if (points) flush();
    paragraph.push(line.trim());
  }
  flush();
  return news;
}

export interface NewsRow {
  version: string;
  /** ISO; empty when GitHub has not told it. */
  date: string;
  state: 'new' | 'installed' | null;
  /** It came with an update since the user last looked. */
  isUnread: boolean;
}

/**
 * Every version, the newest first: those of GitHub, the one that runs (`current`) and the one the updater offers. `seen`: the version
 * that ran when the user looked last; `null`: never, and then only the running one counts as unread.
 */
export function newsRows(entries: readonly ChangelogEntry[], { current, seen, offered }: { current: string; seen: string | null; offered?: string }): NewsRow[] {
  const dates = new Map(entries.map((entry) => [entry.version, entry.date]));
  for (const version of [current, offered]) if (version && !dates.has(version)) dates.set(version, '');
  return [...dates].map(([version, date]): NewsRow => {
    const order = current ? compareVersions(version, current) : -1;
    const isUnread = seen === null ? order === 0 : order <= 0 && compareVersions(version, seen) > 0;
    return { version, date, state: order > 0 ? 'new' : order === 0 ? 'installed' : null, isUnread };
  }).sort((a, b) => compareVersions(b.version, a.version));
}
