// In the app build every message table is one object that is filled per language (vite.messages.ts) and stays empty while the
// language is Polish. The reason the chat service gives has to be shown then too, not only the general text of its code.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failureText } from '../src/renderer/src/agent/chatErrors';
import { translate, translateError } from '../src/shared/i18n';
import { messages } from '../src/shared/messages';

vi.mock('../src/shared/messages', () => ({ messages: {} }));
const table = messages as unknown as Record<string, string[]>;

const key = 'Ten agent ma już 50 otwartych wątków. Zarchiwizuj nieużywany, aby otworzyć następny.';
const text = 'This agent already has 50 open threads. Archive an unused one to open another.';

beforeEach(() => { for (const known of Object.keys(table)) delete table[known]; });

describe('the reason of a failed chat request in the app build', () => {
  it('is shown in Polish, where no table was ever loaded', () => {
    expect(translate('pl', failureText({ code: 'capReached', key }))).toBe(key);
    expect(translate('pl', failureText({ code: 'refused' }))).toBe('Odmówiono');
    expect(translateError('pl', key)).toBe(key);
  });
  it('is shown once a language was loaded, also in Polish again', () => {
    table[key] = [text];
    expect(translate('en', failureText({ code: 'capReached', key }))).toBe(text);
    expect(translate('pl', failureText({ code: 'capReached', key }))).toBe(key);
    // A key of a newer service has no translation: the text of the code says more.
    expect(failureText({ code: 'capReached', key: 'nowy klucz' })).toBe('Osiągnięto limit aktywnych sesji');
  });
});
