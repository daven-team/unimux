// What is read aloud of an answer: its sentences, without the signs of Markdown, code and tables. Pure, no I/O.
//
// An answer is read while it streams, always from its whole text. So for a text that only grew, the pieces of before come first
// again, the same ones: whoever reads remembers how many were taken.
import type { Language } from './languages';

/** What is said once in the place of something that is not read, in the language of the answer. */
export type SpokenNote = 'code' | 'table' | 'rest';
export type SpokenPiece = { text: string } | { note: SpokenNote };

/** An answer is read up to the end of the sentence that passes this many characters. */
export const MAX_READ = 1200;
/** Longest piece: a sentence that is longer is cut at a comma or a space. */
export const MAX_PIECE = 300;
/** The first part is short, so that the voice begins soon. */
const FIRST_PART = { enough: 40, most: 80, cutFrom: 120 } as const;
/** A sentence that is not long is cut too, when what is left is made before its begin is over: the first words come 0.8 s sooner. */
const SHORT_PART = { enough: 25, cutFrom: 70, behind: 2.5 } as const;

/** Behind these a full stop ends no sentence. */
const SHORT = new Set([
  'np', 'm.in', 'tzn', 'tj', 'tzw', 'dr', 'inż', 'mgr', 'prof', 'ul', 'nr', 'str', 'godz', 'ok', 'pkt', 'poz', 'zob', 'por', 'wg', 'św', 'ww',
  'e.g', 'i.e', 'vs', 'mr', 'mrs', 'ms', 'st', 'no', 'fig', 'approx', 'cf', 'al',
  'z.b', 'd.h', 'u.a', 'bzw', 'ca', 'evtl', 'ggf', 'inkl', 'vgl', 'hr', 'fr',
  'p.ej', 'ej', 'sr', 'sra', 'pág', 'núm', 'ud', 'uds', 'p.ex', 'ex', 'env', 'm', 'mme',
]);

const isLower = (ch: string): boolean => ch !== ch.toUpperCase() && ch === ch.toLowerCase();
const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

/** The sentences of a text. While it `isOpen`, only those behind which another one has begun. */
function sentences(text: string, isOpen: boolean): string[] {
  const out: string[] = [];
  let from = 0;
  for (const end of text.matchAll(/([.!?…]+)["'”’»)\]]*\s+(?=(\S))/gu)) {
    const [whole, signs, next] = end;
    if (isLower(next)) continue;
    if (signs === '.') {
      const before = /[\p{L}.]+$/u.exec(text.slice(from, end.index))?.[0].toLowerCase() ?? '';
      if (SHORT.has(before) || /^\p{L}$/u.test(before) && !isOneLetterWord(before)) continue;
    }
    out.push(text.slice(from, end.index + whole.length).trim());
    from = end.index + whole.length;
  }
  if (!isOpen) out.push(text.slice(from).trim());
  return out.filter(hasWords).flatMap(shorter);
}

/** One letter with a full stop is the start of a name, unless words of one letter end sentences too. */
const isOneLetterWord = (letter: string): boolean => 'aiouwzyeé'.includes(letter);

/** A piece of at most `MAX_PIECE` characters, and the next one. */
function shorter(sentence: string): string[] {
  const out: string[] = [];
  let left = sentence;
  while (left.length > MAX_PIECE) {
    const head = left.slice(0, MAX_PIECE);
    const comma = Math.max(...[', ', '; ', ': '].map((sign) => head.lastIndexOf(sign)));
    const space = head.lastIndexOf(' ');
    const at = comma > MAX_PIECE / 3 ? comma + 1 : space > 0 ? space : MAX_PIECE;
    out.push(left.slice(0, at).trim());
    left = left.slice(at).trim();
  }
  return [...out, left];
}

/** Text without an end of its own gets one, so that the voice stops there. */
const ended = (text: string): string => (/[.!?…:;,]["'”’»)\]]*$/u.test(text) ? text : `${text}.`);

const ADDRESS = /^(?:https?:\/\/|www\.)\S+/i;
/** A path with an end like `.ts`, or one that begins like a path. */
const PATH = /(?<![\p{L}\p{N}_/\\.:-])((?:[A-Za-z]:|~|\.{1,2})?[\\/])?((?:[\p{L}\p{N}_.@-]+[\\/])+)?([\p{L}\p{N}_.@-]*[\p{L}\p{N}_])/gu;

const lastOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';

/** Of a path only the name of the file. */
const withoutPaths = (text: string): string => text.replace(PATH, (whole, root: string | undefined, folders: string | undefined, name: string) => {
  if (!folders && (!root || /^[\\/]$/.test(root))) return whole;
  return root || /\.[A-Za-z]\w{0,7}$/.test(name) ? name : whole;
});

/** What stands in `code`: a path is the name of its file, an address nothing. */
function codeName(code: string): string {
  const name = code.trim();
  if (ADDRESS.test(name)) return '';
  if (/\s/.test(name) || !/[\\/]/.test(name)) return name;
  return lastOf(name.replace(/(?::\d+)+$|#L\d+.*$/, ''));
}

/** Letters of another script than Latin; a sign like the one of micro belongs to none. */
const STRANGE = String.raw`(?!\p{Script=Latin}|\p{Script=Common}|\p{Script=Inherited})\p{L}[\p{L}\p{M}'’]*`;
const STRANGE_RUN = new RegExp(String.raw`["'„“”‚‘«»‹›]?${STRANGE}(?:[\s\p{N}.,:;!?…-]+${STRANGE})*(?:([.!?…]*)["'“”’«»‹›]([.!?…]?))?`, 'gu');
/** A sentence without the words in another script, which no voice of ours can say, and without the quotes around them; '' without any
 *  others. It is a whole one: in a text that grows, what goes would take the end of the sentence before with it. */
function withoutStrange(sentence: string): string {
  const text = sentence.replace(STRANGE_RUN, (_, inside = '', after = '') => ` ${after || inside}`);
  return text === sentence ? text : saysSomething(text) ? text.replace(/\s+/g, ' ').replace(/ ([.,;:!?…)\]])/g, '$1').trim() : '';
}

const NOT_READ = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1f3fb}-\u{1f3ff}\u{200d}\u{fe0f}\u{20e3}]/gu;
/** `:)` and the like. */
const SMILEY = /(?<=^|\s)[:;]-?[()DPp](?=\s|$)/g;
const tidy = (text: string): string => withoutPaths(text)
  .replace(NOT_READ, ' ')
  .replace(SMILEY, ' ')
  .replace(/\s*(?:<?[-=]+>|[←-⇿])\s*/gu, ', ')
  .replace(/\(\s*\)|\[\s*\]/g, ' ')
  .replace(/\s+/g, ' ')
  .replace(/ ([.,;:!?…)\]])/g, '$1')
  .trim();

/** The place of the bracket that closes the one at `at`; -1 without one. */
function closing(text: string, at: number, open: string, close: string): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

/** The words of a paragraph. While it `isOpen`, up to the first sign whose other half may still come. */
function plain(text: string, isOpen: boolean): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);
    if (ch === '\\') {
      if (i + 1 === text.length) return isOpen ? out : out + ch;
      const isEscape = /[!-/:-@[-`{-~]/.test(text[i + 1]);
      out += isEscape ? text[i + 1] : ch;
      i += isEscape ? 2 : 1;
    } else if (ch === '`') {
      const ticks = /^`+/.exec(rest)![0];
      const end = new RegExp(`(?<!\`)${ticks}(?!\`)`).exec(rest.slice(ticks.length));
      if (!end && isOpen) return out;
      if (end) out += codeName(rest.slice(ticks.length, ticks.length + end.index));
      i += end ? ticks.length * 2 + end.index : ticks.length;
    } else if (ch === '[' || rest.startsWith('![')) {
      const from = ch === '!' ? i + 1 : i;
      const end = closing(text, from, '[', ']');
      // What follows the bracket says whether it is a link.
      if (isOpen && (end < 0 || end + 1 === text.length)) return out;
      const isLink = end >= 0 && text[end + 1] === '(';
      const linkEnd = isLink ? closing(text, end + 1, '(', ')') : -1;
      if (isOpen && isLink && linkEnd < 0) return out;
      if (end < 0) {
        out += ch;
        i++;
        continue;
      }
      const inside = text.slice(from + 1, end);
      if (ch !== '!' && !inside.startsWith('^')) out += linkEnd >= 0 ? plain(inside, false) : `[${plain(inside, false)}]`;
      i = (linkEnd >= 0 ? linkEnd : end) + 1;
    } else if (ch === '<') {
      const tag = /^<(?:!--[\s\S]*?--|\/?[a-zA-Z][^>]*)>/.exec(rest);
      if (tag) {
        if (/^<br|^<\/(?:p|div|li|td|th|summary)/i.test(tag[0])) out += ' ';
        i += tag[0].length;
      } else if (isOpen && /^<(?:$|[a-zA-Z!/])/.test(rest)) return out;
      else {
        out += ch;
        i++;
      }
    } else if (ch === '*' || ch === '_' || ch === '~') {
      const run = new RegExp(`^\\${ch}+`).exec(rest)![0];
      const after = text[i + run.length];
      if (after === undefined && isOpen) return out;
      const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
      const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c);
      const isSign = ch === '~' ? run.length === 1 : ch === '_' ? isWord(text[i - 1]) && isWord(after) : isSpace(text[i - 1]) && isSpace(after);
      if (isSign) out += run;
      i += run.length;
    } else if (/[hw]/i.test(ch) && !/[\p{L}\p{N}]$/u.test(out) && ADDRESS.test(rest)) {
      const address = ADDRESS.exec(rest)![0];
      if (isOpen && address.length === rest.length) return out;
      i += address.length - (/[.,;:!?)\]*_'"]*$/.exec(address)?.[0].length ?? 0);
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|(\d{1,9}[.)]))\s+(?:\[[ xX]\]\s+)?(.*)$/;
const RULE = /^\s{0,3}(?:([-*_])(?:\s*\1){2,}|=+)\s*$/;
const TABLE_LINE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** The start of a line that may become anything yet. */
const UNSURE = /^\s*(?:[`~].*|[-*+_=]+\s*|#{1,6}\s*|\d{1,9}[.)]?\s*|[-*+]\s+\[.{0,2}\s*|<.*)?$/;

/** The pieces of an answer; `isWhole`: it is finished. `most`: up to the end of the sentence that passes so many characters. */
export function spokenPieces(markdown: string, isWhole: boolean, most = MAX_READ): SpokenPiece[] {
  const out: SpokenPiece[] = [];
  let length = 0;
  let paragraph: string[] = [];
  let lead = '';
  let fence: string | null = null;
  let isTable = false;
  let isComment = false;

  const add = (piece: SpokenPiece): void => {
    if (length >= most) return;
    out.push(piece);
    if ('text' in piece) length += piece.text.length;
  };
  /** Whether there is more than is read. */
  const isFull = (): boolean => {
    if (length < most) return false;
    if (out.at(-1) !== REST) out.push(REST);
    return true;
  };
  const say = (isOpen: boolean): void => {
    const found = sentences(tidy(plain(paragraph.join(' '), isOpen)), isOpen);
    found.forEach((sentence, i) => {
      const text = withoutStrange(sentence);
      if (text === '' || isFull()) return;
      add({ text: `${i === 0 ? lead : ''}${isOpen ? text : i === found.length - 1 ? ended(text) : text}` });
    });
  };
  const close = (): void => {
    if (paragraph.length > 0) say(false);
    paragraph = [];
    lead = '';
  };
  const note = (kind: SpokenNote): void => {
    if (!isFull()) add({ note: kind });
  };

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (out.at(-1) === REST) return out;
    const isOpenLine = !isWhole && i === lines.length - 1;
    let line = lines[i].replace(/^\s*(?:>\s?)+/, '');
    if (fence !== null) {
      if (!isOpenLine && line.trim().startsWith(fence) && line.trim().replaceAll(fence[0], '') === '') {
        fence = null;
        note('code');
      }
      continue;
    }
    if (isComment || line.trimStart().startsWith('<!--')) {
      isComment = !line.includes('-->');
      continue;
    }
    if (isOpenLine) {
      if (UNSURE.test(line) || line.includes('|')) {
        // The line above may be the head of a table.
        if (/^[\s|:-]*$/.test(line) && paragraph.at(-1)?.includes('|')) paragraph.pop();
        break;
      }
    } else if (line.trim() === '') {
      close();
      isTable = false;
      continue;
    }
    if (isTable && line.includes('|')) continue;
    isTable = false;
    if (TABLE_LINE.test(line) && paragraph.at(-1)?.includes('|')) {
      paragraph.pop();
      close();
      note('table');
      isTable = true;
      continue;
    }
    if (RULE.test(line)) {
      close();
      continue;
    }
    const heading = HEADING.exec(line);
    const item = heading ? null : LIST_ITEM.exec(line);
    if (heading || item) {
      close();
      if (item?.[1]) lead = `${item[1].slice(0, -1)}. `;
      line = heading ? heading[1] : item![2];
    }
    const opening = FENCE.exec(line);
    if (opening) {
      close();
      fence = opening[1];
      continue;
    }
    if (/^\s*\[!\w+\]\s*$/.test(line)) continue;
    paragraph.push(line.trim());
    if (heading && !isOpenLine) close();
  }
  if (fence !== null) {
    if (isWhole) note('code');
  } else if (isWhole) close();
  else if (paragraph.length > 0) say(true);
  return out;
}

const REST: SpokenPiece = { note: 'rest' };

/** Longest line of what is being read, as in the subtitles of a film. */
export const MAX_LINE = 42;

/** What is read, in lines to show while it is: a sentence each, a long one in parts that are about as long as each other. */
export function linesOf(text: string): string[] {
  return sentences(text, false).flatMap((sentence) => {
    const wanted = sentence.length / Math.ceil(sentence.length / MAX_LINE);
    const lines: string[] = [];
    for (const word of sentence.split(' ')) {
      const last = lines.at(-1);
      // The word goes where more of it lies.
      if (last === undefined || last.length + 1 + word.length / 2 > wanted || last.length + 1 + word.length > MAX_LINE) lines.push(word);
      else lines[lines.length - 1] = `${last} ${word}`;
    }
    return lines;
  });
}

/** The line that is said when this part of the sound (0 to 1) has been played. A character takes about as long as any other. */
export function lineAt(lines: readonly string[], part: number): string {
  let left = part * lines.reduce((sum, line) => sum + line.length, 0);
  return lines.find((line) => (left -= line.length) < 0) ?? lines.at(-1) ?? '';
}

/** The first words of an answer: its first sentence, or the part of it up to a comma. */
export function firstWords(text: string): readonly [string, string?] {
  if (text.length <= SHORT_PART.cutFrom) return [text];
  const isLong = text.length > FIRST_PART.cutFrom;
  const { enough } = isLong ? FIRST_PART : SHORT_PART;
  const comma = /[,;:] /.exec(text.slice(enough, FIRST_PART.cutFrom));
  if (!comma) return [text];
  const at = enough + comma.index + 1;
  return isLong || text.length - at <= at * SHORT_PART.behind ? [text.slice(0, at), text.slice(at).trim()] : [text];
}

/** The longest part behind one of `before` characters. It is made while that one plays: a longer one would not be ready in time, and
 *  the voice would stop between them. */
export const mostBehind = (before: number): number => Math.min(MAX_PIECE, Math.max(FIRST_PART.most, before * SHORT_PART.behind));

/** How much is said in one go: whether `next` still belongs to a part that has `length` characters. `most`: see `mostBehind`. */
export const fitsPart = (length: number, next: number, isFirst: boolean, most = MAX_PIECE): boolean =>
  (isFirst ? length < FIRST_PART.enough && length + next < FIRST_PART.most : length + next < most);

// ── the language ────────────────────────────────────────────────────────────

/** Letters and small words that tell a language from the other five. What several languages have stands with each of them: counted
 *  for one alone it would take short sentences of the others. */
const MARKS: Record<Language, { letters: RegExp; words: Set<string> }> = {
  pl: { letters: /[ąęłńśźż]/g, words: new Set('i a o w z na do nie się jest to że oraz lub dla po jak przez od czy już tylko te ten ta są tak przy pod bez co aby może mam gotowe zmiany'.split(' ')) },
  en: { letters: /(?!)/g, words: new Set('the a i do which what how should and is of to it you with this for that are was not have be in on from can will your all has now if'.split(' ')) },
  de: { letters: /[äöüß]/g, words: new Set('der die das und ist nicht ich ein eine mit für auf den dem zu von es im sind werden wird auch noch habe wurde'.split(' ')) },
  es: { letters: /[ñ¿¡]/g, words: new Set('el la los las que y a o no es en un una con para por del se no está son ya más pero como todo he'.split(' ')) },
  fr: { letters: /[çèêœûîùë]/g, words: new Set('le la les a à en et est des un une pour dans que vous je ce pas sur avec du au sont plus il nous tout'.split(' ')) },
  pt: { letters: /[ãõçê]/g, words: new Set('o a à os as que e é não um uma com para por do da em no na está são mais mas como já foi você ao seu sua'.split(' ')) },
};

/** The language of a text of an agent; `null` when it does not tell. */
export function guessLanguage(text: string): Language | null {
  const lower = text.toLowerCase();
  const words = lower.match(/\p{L}+/gu) ?? [];
  const scores = (Object.keys(MARKS) as Language[]).map((language) => {
    const { letters, words: small } = MARKS[language];
    return { language, score: (lower.match(letters)?.length ?? 0) * 1.5 + words.filter((word) => small.has(word)).length };
  }).sort((a, b) => b.score - a.score);
  return scores[0].score >= 2 && scores[0].score > scores[1].score ? scores[0].language : null;
}

// ── our own voice in the microphone ─────────────────────────────────────────

const wordsOf = (text: string): string[] => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ł', 'l').match(/[\p{L}\p{N}]+/gu) ?? [];

/** How much of what was heard has to be in what was read. */
const ECHO_SHARE = 0.7;

/** Whether somebody said anything at all. */
export const saysSomething = (heard: string): boolean => wordsOf(heard).length > 0;

/** Whether somebody said these words and no others, whatever the signs and capitals. */
export const saysOnly = (heard: string, words: string): boolean => saysSomething(words) && wordsOf(heard).join(' ') === wordsOf(words).join(' ');

/** Whether the microphone heard the loudspeaker: `read` is what was read just now. */
export function isEcho(heard: string, read: readonly string[]): boolean {
  const said = new Set(read.flatMap(wordsOf));
  const words = wordsOf(heard);
  return words.length > 0 && words.filter((word) => said.has(word)).length / words.length >= ECHO_SHARE;
}
