import { describe, expect, it } from 'vitest';
import { translate, type MessageKey } from '../src/shared/i18n';
import { LANGUAGES } from '../src/shared/languages';
import { messages } from '../src/shared/messages';
import { updateMessages } from '../src/shared/updateMessages';

/** The title bar texts of the update states, in every language: a clear action and no talk of restarting. */
const STATES: Array<[MessageKey, Record<string, string | number>]> = [
  ['Aktualizuj', {}],
  ['Pobieram {percent}%', { percent: 40 }],
  ['Zainstaluj', {}],
  ['Instalowanie {version}…', { version: '0.6.6' }],
  ['Błąd aktualizacji', {}],
  ['Zainstaluję, gdy agenci skończą', {}],
];
const RESTART = /restart|neu start|reinici|redémarr|reinício|ponown|uruchom\s+ponownie|wymagany/i;

describe('update status texts', () => {
  it('exist in all six languages with the version filled in', () => {
    for (const [key, params] of STATES) {
      for (const { code } of LANGUAGES) {
        const text = translate(code, key, params);
        expect(text.trim().length, `${code}: ${key}`).toBeGreaterThan(0);
        if ('version' in params) expect(text, `${code}: ${key}`).toContain('0.6.6');
      }
    }
  });

  it('never talk about a restart', () => {
    for (const [key, params] of STATES) {
      for (const { code } of LANGUAGES) {
        const text = translate(code, key, params);
        expect(text, `${code}: ${key}`).not.toMatch(RESTART);
      }
    }
    for (const key of Object.keys(updateMessages)) {
      expect(key.toLowerCase()).not.toContain('uruchom ponownie');
    }
    expect(Object.keys(messages).some((key) => /\{version\}.*uruchom ponownie/.test(key))).toBe(false);
  });

  it('name the action: Update when available, Install when ready', () => {
    expect([translate('en', 'Aktualizuj'), translate('en', 'Pobieram {percent}%', { percent: 42 }), translate('en', 'Zainstaluj')]).toEqual(['Update', 'Downloading 42%', 'Install']);
  });
});
