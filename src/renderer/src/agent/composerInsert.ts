/** Puts a text into the field of a composer. */
import { flushSync } from 'react-dom';
import { addForLater, changeContent, contentOf } from './composerContent';
import { composerFieldOf } from './composerField';
import { pasteText } from './composerLogic';
import { writing } from './questionAnswer';

/** Writes `inserted` over the text from `start` to `end`; the caret goes behind it. */
export function writeText(key: string, start: number, end: number, inserted: string): void {
  const { text, caret } = pasteText(contentOf(key).text, start, end, inserted);
  flushSync(() => changeContent(key, { text }));
  const field = composerFieldOf(key);
  field?.focus();
  field?.setSelectionRange(caret, caret);
}

/** Puts a text where the caret is; at the end when another chat is on the screen by now. */
export function insertAtCaret(key: string, inserted: string): void {
  const { length } = contentOf(key).text;
  const field = composerFieldOf(key);
  writeText(key, field?.selectionStart ?? length, field?.selectionEnd ?? length, inserted);
}

/** Like `insertAtCaret`, but a message that is on its way stays as it is: the text waits for what becomes of it. */
export function insertText(key: string, text: string): void {
  const { starting, due } = contentOf(key);
  if (starting || due) addForLater(key, text);
  else insertAtCaret(key, text);
}

/** What the text before the caret ends with, so that something put there can keep its distance. */
export function isBehindWord(key: string): boolean {
  const { text } = contentOf(key);
  return /\S$/.test(text.slice(0, composerFieldOf(key)?.selectionStart ?? text.length));
}

/** Words of the user that they did not type: at the caret, with a space before them where one is missing. `card`: what they were
 *  writing for when they began (`writesFor`). */
export function insertInto(key: string, text: string, card: string | null): void {
  writing(card, () => insertText(key, isBehindWord(key) ? ` ${text}` : text));
}
