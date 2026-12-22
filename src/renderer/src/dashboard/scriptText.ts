// How the scripts of the cards (1.3.0, plan 11) are written out: the command an agent wants to run and why a refresh failed.
import { OUTPUT_TOO_LARGE, type LastRefresh } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';

/** An emoji with its colour selector, and the ones a joiner makes one of: what is invisible in them draws them. */
const EMOJI = '\\p{Extended_Pictographic}[\\uFE0F\\u{1F3FB}-\\u{1F3FF}]?';
const HIDDEN = new RegExp(`(${EMOJI}(?:\\u200D${EMOJI})*|[0-9#*]\\uFE0F\\u20E3)|[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]`, 'gu');

/**
 * Characters that show nothing or reorder the text around them, as their code: a script must not look different from what
 * runs. The ignorable ones are not only format characters: U+3164 is a valid name in JavaScript, and the Braille blank
 * (U+2800) is in no such class. Line ends and tabs stay (a carriage return alone ends a line for JavaScript, but not on the
 * screen), and so do the ones inside an emoji.
 */
export function visibleText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(HIDDEN, (c, emoji?: string) => (emoji || c === '\n' || c === '\t' ? c : `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`));
}

/** The command on one line; an argument with a space, a quote or nothing in it is quoted, so each one can be told apart. */
export const commandText = (argv: readonly string[]): string =>
  argv.map((arg) => visibleText(arg === '' || /[\s"]/.test(arg) ? JSON.stringify(arg) : arg)).join(' ');

/** Why a refresh failed; it stands after the colon of 'Ostatnie odświeżenie nie powiodło się: {reason}'. */
export function failReason(last: LastRefresh): MessageKey {
  switch (last.kind) {
    case 'timeout': return 'limit czasu';
    case 'output': return last.message === OUTPUT_TOO_LARGE ? 'za dużo danych' : 'nieprawidłowy wynik skryptu';
    case 'start': return 'nie udało się uruchomić';
    default: return 'skrypt zakończył się błędem';
  }
}
