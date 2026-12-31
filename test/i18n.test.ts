import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { agentFilesMessages } from '../src/shared/agentFilesMessages';
import { calendarMessages } from '../src/shared/calendarMessages';
import { flowMessages } from '../src/shared/flowMessages';
import { messageMenuMessages } from '../src/shared/messageMenuMessages';
import { removalMessages } from '../src/shared/removalMessages';
import { teamMessages } from '../src/shared/teamMessages';
import { threadsMessages } from '../src/shared/threadsMessages';
import { formatAgo, isTextOf, translate, translateError, type MessageKey } from '../src/shared/i18n';
import { detectLanguage, isLanguage, LANGUAGES } from '../src/shared/languages';
import { messages } from '../src/shared/messages';
import { defaultState, normalizeState, updateSettings } from '../src/shared/state';

describe('app languages', () => {
  it('suggests a supported system language and falls back to English', () => {
    expect(detectLanguage(['de-DE', 'en-US'])).toBe('de');
    expect(detectLanguage(['ja-JP', 'pl-PL'])).toBe('pl');
    expect(detectLanguage(['pt_BR'])).toBe('pt');
    expect(detectLanguage(['zh-CN'])).toBe('en');
    expect(detectLanguage()).toBe('en');
    expect(isLanguage('de')).toBe(true);
    expect(isLanguage('xx')).toBe(false);
  });

  it('shows onboarding until the language is explicitly chosen', () => {
    const fresh = defaultState();
    expect(fresh.settings.language).toBeNull();
    expect(normalizeState(JSON.parse(JSON.stringify(fresh)))!.settings.language).toBeNull();
    const chosen = updateSettings(fresh, { language: 'de' });
    expect(normalizeState(JSON.parse(JSON.stringify(chosen)))!.settings.language).toBe('de');
    expect(fresh.settings.language).toBeNull();
  });

  it('preserves Polish for existing installations without a language preference', () => {
    const { language: _language, ...oldSettings } = defaultState().settings;
    expect(normalizeState({ ...defaultState(), settings: oldSettings })!.settings.language).toBe('pl');
  });

  it('requests a new choice when a saved language is unsupported', () => {
    expect(normalizeState({ ...defaultState(), settings: { language: 'xx' } })!.settings.language).toBeNull();
  });

  it('has a nonempty translation and identical placeholders for every message and language', () => {
    const tokens = (message: string) => [...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const key of Object.keys(messages) as MessageKey[]) {
      for (const { code } of LANGUAGES) {
        const translated = translate(code, key);
        expect(translated.trim().length, `${code}: ${key}`).toBeGreaterThan(0);
        expect(tokens(translated), `${code}: ${key}`).toEqual(tokens(key));
      }
    }
  });

  it('names Agent mode the same way in every German text', () => {
    expect(translate('de', 'Tryb Agent')).toBe('Agentenmodus');
    const others = (Object.keys(messages) as MessageKey[]).map((key) => translate('de', key)).filter((text) => /Agent(?:en)?[- ]Modus|Agent- und/.test(text));
    expect(others).toEqual([]);
  });

  it('has one word for a grid and one for the dashboard in every language', () => {
    // Without the placeholder {grid} and the tool of the agents.
    const isOther = (text: string) => /grid|dashboard/i.test(text.replace(/\{grid\}|(narzędziem|herramienta|l’outil|ferramenta) dashboard/g, ''));
    for (const language of ['pl', 'es', 'fr', 'pt'] as const) {
      expect((Object.keys(messages) as MessageKey[]).filter((key) => isOther(translate(language, key))), language).toEqual([]);
    }
    expect((Object.keys(messages) as MessageKey[]).filter((key) => /\bgrid/i.test(translate('de', key).replace(/\{grid\}/g, '')))).toEqual([]);
  });

  it('has no Polish word in an English text', () => {
    // The words that English and Polish write the same way. A new one that is right in English is added here.
    const shared = new Set(('administrator agent folder grid host interpreter limit link list marimba minutes port profile prompt public reset restart '
      + 'robot same schema shell sort start status sticky symbolic system worktree').split(' '));
    const polish: string[] = [];
    for (const [key, row] of Object.entries(messages) as [string, readonly string[]][]) {
      const [en, ...others] = row;
      const words = (text: string) => new Set(text.replace(/\{\w+\}/g, '').toLowerCase().match(/\p{L}{4,}/gu) ?? []);
      const inKey = words(key);
      const elsewhere = others.join(' ').toLowerCase();
      // A word that another language has too is an international one (terminal, model, commit).
      const kept = [...words(en)].filter((word) => /[ąćęłńśźż]/.test(word) || (inKey.has(word) && !elsewhere.includes(word) && !shared.has(word)));
      if (kept.length) polish.push(`${kept.join(', ')}: ${key}`);
    }
    expect(polish).toEqual([]);
  });

  /** The texts that hold one of `words` in any language, without those of `allowed`: by their keys, or by the translation where only that one does. */
  const holding = (words: RegExp, allowed: readonly string[] = []) => (Object.keys(messages) as MessageKey[]).filter((key) => !allowed.includes(key))
    .flatMap((key) => (words.test(key) ? [key] : LANGUAGES.filter(({ code }) => words.test(translate(code, key))).map(({ code }) => `${code}: ${translate(code, key)}`)));

  it('keeps MCP and the words of a team with roles out of the texts of the window', () => {
    // MCP stands once, where the page of the user's own servers says what they are, and in what the search finds that page by.
    const allowed = ['Serwery MCP', 'Serwery MCP dodają agentom narzędzia. Zmiany działają od następnego uruchomienia agenta.'];
    expect(holding(/\bMCP\b/, allowed)).toEqual([]);
    // Since 1.3.1 an agent may propose several new agents at once, which the user calls a team.
    const team = ['utworzyć zespół {target}', ...Object.keys(teamMessages)];
    expect(holding(/koordynator|wykonawc|zesp[oó]ł|główn\w+ wątk?/i, team)).toEqual([]);
    expect(allowed.filter((key) => !/\bMCP\b/.test(key) || !(key in messages)), 'no longer needed').toEqual([]);
  });

  it('calls a chat a chat, and a worktree a separate copy of the files outside Git', () => {
    // Since 1.3.1 an agent has a main chat and threads beside it: the tables of 1.3.1 may say so, the older texts still mean a chat.
    const since131 = [threadsMessages, teamMessages, flowMessages, calendarMessages, agentFilesMessages, messageMenuMessages, removalMessages].flatMap((table) => Object.keys(table));
    expect(holding(/wąt(ek|k)|\bthreads?\b(?!\.json)/i, since131)).toEqual([]);
    expect(holding(/worktree/i, [
      'To nie jest worktree tego repozytorium.', 'Panel pokazuje worktree, więc gałąź {branch} zostanie domyślną gałęzią nowego repozytorium.',
    ])).toEqual([]);
  });

  it('never says that something lasts until unimux closes: with the background on, a closed window is no end', () => {
    expect(holding(/do zamknięcia|until (?:it|unimux|the app) closes|bis zum Schließen|hasta que se cierr/i)).toEqual([]);
  });

  it('names a place in the settings by the names it has there', () => {
    const own = (['Ustawienia', 'Zaawansowane', 'Własne narzędzia'] as const);
    const keys = (Object.keys(messages) as MessageKey[]).filter((key) => key.includes(own.join(' > ')));
    expect(keys.length).toBeGreaterThan(3);
    for (const { code } of LANGUAGES) for (const key of keys) expect(translate(code, key)).toContain(own.map((name) => translate(code, name)).join(' > '));
  });

  it('has the quotation marks of each language', () => {
    // What a user types to find a phrase, and requests written to an agent.
    const typed = /^(Szukaj słów lub "|Zmień proszę (kartę|stronę) pulpitu ")/;
    const own: Record<string, RegExp> = { pl: /["“«»]/, en: /["„«»]/, de: /["”«»]/, es: /["“”„]/, fr: /["“”„]/, pt: /["“”„]/ };
    const wrong = Object.entries(messages).filter(([key]) => !typed.test(key)).flatMap(([key]) =>
      Object.entries(own).flatMap(([language, marks]) => (marks.test(translate(language as 'pl', key as MessageKey)) ? [`${language}: ${translate(language as 'pl', key as MessageKey)}`] : [])));
    expect(wrong).toEqual([]);
  });

  it('translates UI messages and interpolates user content without changing it', () => {
    expect(translate('en', 'Ustawienia')).toBe('Settings');
    expect(translate('de', 'Wybierz język')).toBe('Sprache wählen');
    expect(translate('pl', 'Komórka {number}', { number: 2 })).toBe('Komórka 2');
    expect(translate('en', 'Usunąć projekt „{name}” z listy?', { name: 'Mój projekt <dev>' }))
      .toBe('Remove “Mój projekt <dev>” from the project list?');
    expect(translateError('en', 'Ścieżka jest poza projektem.')).toBe('The path is outside the project.');
    expect(translateError('en', 'EIO: raw system error')).toBe('EIO: raw system error');
  });

  it('formats history times in the selected language', () => {
    const now = Date.UTC(2026, 9, 9, 12);
    expect(formatAgo('en', now - 20000, now)).toBe('just now');
    expect(formatAgo('en', now - 120000, now)).toBe('2 minutes ago');
    expect(formatAgo('de', now - 86400000, now)).toBe('gestern');
    expect(formatAgo('pl', now + 1000, now)).toBe('przed chwilą');
  });

  it('never defines one Polish key in two message tables with different translations', async () => {
    // messages.ts spreads every table into one object, so a later table would silently override an earlier row.
    const dir = join(__dirname, '../src/shared');
    const files = readdirSync(dir).filter((f) => /Messages\.ts$/.test(f) && f !== 'messages.ts');
    expect(files.length).toBeGreaterThan(10);
    const conflicts: string[] = [];
    const final = messages as Record<string, readonly string[]>;
    for (const file of files) {
      const mod = (await import(/* @vite-ignore */ join(dir, file))) as Record<string, unknown>;
      for (const [name, table] of Object.entries(mod)) {
        if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
        for (const [key, row] of Object.entries(table as Record<string, unknown>)) {
          if (!Array.isArray(row)) continue;
          if (JSON.stringify(final[key]) !== JSON.stringify(row)) conflicts.push(`${file} ${name}: '${key}'`);
        }
      }
    }
    expect(conflicts).toEqual([]);
  });

  it('knows a saved text of the app in every language', () => {
    expect(['Organizator', 'Organizer', 'organizer', ''].map((text) => isTextOf('Organizator', text))).toEqual([true, true, false, false]);
  });

  it('has the texts that every part of the app shares in one table only', () => {
    const dir = join(__dirname, '../src/shared');
    const keysOf = (file: string) => [...readFileSync(join(dir, file), 'utf8').matchAll(/^ {2}'((?:[^'\\]|\\.)+)': \[/gm)].map((match) => match[1]);
    for (const own of ['calmCommonMessages.ts', 'stateMessages.ts']) {
      const shared = new Set(keysOf(own));
      expect(shared.size, own).toBeGreaterThan(10);
      const others = readdirSync(dir).filter((f) => /essages\.ts$/.test(f) && f !== own);
      expect(others.flatMap((file) => keysOf(file).filter((key) => shared.has(key)).map((key) => `${file}: ${key}`)), own).toEqual([]);
    }
  });
});
