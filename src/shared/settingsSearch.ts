// The search box of Settings (1.0.7): a row matches when every word of the query appears in its text, ignoring case and
// diacritics ("dzwiek" finds "dźwięk", "ł" counts as "l"). Polish (and other) word forms meet at their stem: a word of five
// letters or more also matches a word of the text starting with it minus its ending ("paleta" finds "paletę", "skrótów"
// finds "skróty").

import { strictFuzzyScore } from './fuzzy';
import type { MessageKey } from './i18n';

/** Lower case, without diacritics and with single spaces: the form both sides are compared in. */
export function searchText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Endings of inflected words (in the folded form, longest first): Polish cases and plurals, and the common English ones. */
const ENDINGS = ['ami', 'ach', 'owi', 'iem', 'ow', 'om', 'em', 'ie', 'ia', 'ii', 'es', 'a', 'e', 'i', 'o', 'u', 'y', 's'];
/** The stem keeps at least this many letters, so short words ("ssh", "git", "tab") only match as they are. */
const STEM_MIN = 4;

/** The folded word without its inflection ending; the word itself when it is too short to have one. */
export function searchStem(word: string): string {
  for (const ending of ENDINGS) {
    if (word.endsWith(ending) && word.length - ending.length >= STEM_MIN) return word.slice(0, -ending.length);
  }
  return word;
}

const startsWord = (haystack: string, at: number) => at === 0 || !/[\p{L}\p{N}]/u.test(haystack[at - 1]);

/** One folded query word in the folded text: anywhere as typed, or its stem at the start of a word. */
function wordMatches(haystack: string, word: string): boolean {
  if (haystack.includes(word)) return true;
  const stem = searchStem(word);
  if (stem === word) return false;
  for (let at = haystack.indexOf(stem); at >= 0; at = haystack.indexOf(stem, at + 1)) if (startsWord(haystack, at)) return true;
  return false;
}

/** Every word of the query is somewhere in the text; an empty query matches everything. */
export function settingsSearchMatches(text: string, query: string): boolean {
  const words = searchText(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const haystack = searchText(text);
  return words.every((word) => wordMatches(haystack, word));
}

// Ranking of the Settings rows (1.3.0): every row of the section registry is searchable without rendering its section.

/** One row of the Settings registry as the search sees it: its section and the message keys it is found by. */
export interface SearchableRow {
  sectionId: string;
  sectionTitleKey: MessageKey;
  rowId: string;
  titleKey: MessageKey;
  descriptionKey?: MessageKey;
  keywords?: readonly MessageKey[];
}

/** A row the query found: where it is, how well it matched and by which field. */
export interface SettingsHit {
  sectionId: string;
  rowId: string;
  score: number;
  matched: 'title' | 'keyword' | 'description' | 'section' | 'fuzzy';
}

const FIELD_SCORE = { title: 400, keyword: 300, description: 200, section: 100 } as const;
/** Bonus for a title that starts with the query. */
const PREFIX_BONUS = 50;
const MAX_HITS = 50;

/**
 * The rows matching the query, best first: a match in the title beats one in a keyword, then the description, then the
 * section title (the best field counts, plus 50 when the title starts with the query); a row with no such match may still
 * be found by strict fuzzy matching of its title, below every direct hit. Ties keep the order of `rows`; an empty query
 * finds nothing; at most 50 hits.
 */
export function rankSettingsRows(rows: readonly SearchableRow[], query: string, translate: (key: MessageKey) => string): SettingsHit[] {
  const folded = searchText(query);
  if (!folded) return [];
  const hits: Array<SettingsHit & { index: number }> = [];
  rows.forEach((row, index) => {
    const title = translate(row.titleKey);
    let matched: SettingsHit['matched'] | null = null;
    if (settingsSearchMatches(title, query)) matched = 'title';
    else if (row.keywords?.some((key) => settingsSearchMatches(translate(key), query))) matched = 'keyword';
    else if (row.descriptionKey && settingsSearchMatches(translate(row.descriptionKey), query)) matched = 'description';
    else if (settingsSearchMatches(translate(row.sectionTitleKey), query)) matched = 'section';
    if (matched) {
      const score = FIELD_SCORE[matched] + (searchText(title).startsWith(folded) ? PREFIX_BONUS : 0);
      hits.push({ sectionId: row.sectionId, rowId: row.rowId, score, matched, index });
      return;
    }
    const fuzzy = strictFuzzyScore(folded, searchText(title));
    if (fuzzy !== null) hits.push({ sectionId: row.sectionId, rowId: row.rowId, score: Math.min(99, 50 + fuzzy), matched: 'fuzzy', index });
  });
  hits.sort((a, b) => b.score - a.score || a.index - b.index);
  return hits.slice(0, MAX_HITS).map(({ sectionId, rowId, score, matched }) => ({ sectionId, rowId, score, matched }));
}
