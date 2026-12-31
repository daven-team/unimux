/** The words of a dictation in the field while they are said: each time the ones of before go, and in the end the text that counts
 *  takes their place. What the user has typed stays, the caret stays where it is, and one Ctrl+Z takes all of it back. */
import { flushSync } from 'react-dom';
import { addForLater, changeContent, contentOf } from '../composerContent';
import { composerFieldOf } from '../composerField';
import { writing } from '../questionAnswer';

export interface LiveText {
  /** All words so far. */
  show(words: string): void;
  /** The text that counts takes their place. */
  finish(text: string): void;
  /** Takes the words back. */
  drop(): void;
  /** Whether some of the words are in the field. */
  isThere(): boolean;
}

/** Where a text was changed, as places of the text before: from `from` to `to` it is another one now. */
export function changeOf(before: string, now: string): { from: number; to: number; by: number } {
  const most = Math.min(before.length, now.length);
  let from = 0;
  while (from < most && before[from] === now[from]) from++;
  let end = 0;
  while (end < most - from && before[before.length - 1 - end] === now[now.length - 1 - end]) end++;
  return { from, to: before.length - end, by: now.length - before.length };
}

const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean);

interface Snapshot { text: string; start: number; end: number }
/** What Ctrl+Z takes back, by the key of the composer. The field forgets its own steps when a program writes into it. */
const steps = new Map<string, { before: Snapshot; after: Snapshot }>();

function put(key: string, { text, start, end }: Snapshot): void {
  flushSync(() => changeContent(key, { text }));
  composerFieldOf(key)?.setSelectionRange(start, end);
}

/** Takes the last dictation back, or brings it again. False: the text was changed since, and the field does it itself. */
export function stepDictation(key: string, isAgain: boolean): boolean {
  const step = steps.get(key);
  if (!step) return false;
  const [is, to] = isAgain ? [step.before, step.after] : [step.after, step.before];
  if (contentOf(key).text !== is.text) return false;
  put(key, to);
  return true;
}

/** `key` may become another one: a draft becomes a thread. `card`: what the user writes for (`writesFor`). */
export function liveText(key: () => string, card: string | null): LiveText {
  let first: (Snapshot & { key: string }) | null = null;
  /** The words are between these two places. */
  let from = 0;
  let to = 0;
  /** The text of the field as we left it. */
  let left = '';
  /** So many words belong to the user by now: they changed something among them. */
  let taken = 0;
  let shown = 0;

  function begin(now: string): void {
    const field = composerFieldOf(key());
    [from, to] = [field?.selectionStart ?? now.length, field?.selectionEnd ?? now.length];
    left = now;
    first ??= { key: key(), text: now, start: from, end: to };
  }

  /** The user typed meanwhile. */
  function follow(now: string): void {
    const change = changeOf(left, now);
    if (change.to <= from) {
      from += change.by;
      to += change.by;
    } else if (change.from < to) {
      taken += shown;
      begin(now);
    }
    left = now;
  }

  function write(text: string): void {
    const id = key();
    const content = contentOf(id);
    // Its first message is on its way: nothing more comes into it.
    if (content.starting || content.due) return;
    if (first?.key !== id) {
      [first, taken] = [null, 0];
      begin(content.text);
    } else if (content.text !== left) follow(content.text);
    const words = taken > 0 ? wordsOf(text).slice(taken).join(' ') : text;
    const [head, tail] = [left.slice(0, from), left.slice(to)];
    const all = words && `${/\S$/.test(head) ? ' ' : ''}${words}${/^[\p{L}\p{N}]/u.test(tail) ? ' ' : ''}`;
    const field = composerFieldOf(id);
    const by = all.length - (to - from);
    /** Behind the words it goes with them, before them it stays. */
    const moved = (at: number): number => (at >= to ? at + by : Math.min(at, from + all.length));
    const caret = field && { start: from === to && field.selectionStart === from ? from + all.length : moved(field.selectionStart), end: moved(field.selectionEnd) };
    shown = wordsOf(words).length;
    to = from + all.length;
    left = head + all + tail;
    if (left === content.text) return;
    writing(card, () => flushSync(() => changeContent(id, { text: left })));
    if (field && caret) field.setSelectionRange(Math.min(caret.start, caret.end), caret.end);
  }

  const isThere = (): boolean => first !== null && first.key === key() && to > from;
  return {
    show(words) {
      if (words || isThere()) write(words);
    },
    finish(text) {
      const { starting, due } = contentOf(key());
      if (starting || due) return addForLater(key(), text);
      write(text);
      if (!first || contentOf(first.key).text !== left) return;
      steps.set(first.key, { before: first, after: { text: left, start: to, end: to } });
    },
    drop() {
      if (!isThere()) return;
      const before = first!;
      // Nobody typed: also what was selected, and went with the first word, is there again.
      if (contentOf(before.key).text === left && taken === 0 && before.text.slice(0, from) === left.slice(0, from) && before.text.slice(before.end) === left.slice(to)) {
        to = from;
        return writing(card, () => put(before.key, before));
      }
      write('');
    },
    isThere,
  };
}
