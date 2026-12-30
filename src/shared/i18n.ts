import { messages } from './messages';
import { LANGUAGES, type Language } from './languages';

export type MessageKey = keyof typeof messages;
/** A text of the app; as a parameter of another one it is put in the same language. */
export interface AppText { key: MessageKey; params?: MessageParams }
export type MessageParams = { [name: string]: string | number | AppText };
/** Position of each language in a message row (Polish is the key itself). */
export const MESSAGE_COLUMN = { en: 0, de: 1, es: 2, fr: 3, pt: 4 } as const;

/** Polish source messages keep the original interface easy to find in the code. */
export function translate(language: Language, key: MessageKey, params: MessageParams = {}): string {
  // The renderer fills its tables per language (vite.messages.ts); a row it has not loaded yet shows the key, never throws.
  const message = language === 'pl' ? key : (messages[key] as readonly string[] | undefined)?.[MESSAGE_COLUMN[language]] ?? key;
  return message.replace(/\{(\w+)\}/g, (token, name: string) => {
    const value = params[name] ?? token;
    return typeof value === 'object' ? translate(language, value.key, value.params) : String(value);
  });
}

/** Whether a saved text is `key` in any language of the app: it may have spoken another one when the text was saved. A page knows only the languages it has loaded. */
export const isTextOf = (key: MessageKey, text: string): boolean => LANGUAGES.some(({ code }) => translate(code, key) === text);

/**
 * Whether a key from the backend can be shown. The app build fills its tables per language (vite.messages.ts), so they are
 * empty while only Polish was used: no row is missed then, as the key itself is the Polish text.
 */
export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(messages, key) || Object.keys(messages).length === 0;
}

export function translateError(language: Language, message: string): string {
  return Object.hasOwn(messages, message) ? translate(language, message as MessageKey) : message;
}

export function formatAgo(language: Language, timestamp: number, now = Date.now(), style: 'long' | 'short' = 'long'): string {
  const seconds = Math.max(0, (now - timestamp) / 1000);
  if (seconds < 60) return translate(language, 'przed chwilą');
  const formatter = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style });
  if (seconds < 3600) return formatter.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86400) return formatter.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 86400 * 7) return formatter.format(-Math.floor(seconds / 86400), 'day');
  return new Date(timestamp).toLocaleDateString(language);
}
