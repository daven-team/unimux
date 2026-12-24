// test/messages-unique.test.ts
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '../src/shared');
const tables = readdirSync(dir).filter((f) => /Messages\.ts$/.test(f));

// Keys 1.2.8 already defines in two tables with the same row (turnTimerMessages is spread into statusMessages).
// They render the same text whichever spread wins. Every other key must be unique.
const ALLOWED_1_2_8_DUPLICATES = new Set([
  'Sprawdź ponownie',
  'Uruchom',
  'Wykonywanie…',
  'Baza danych',
  'Wiadomości: {count}',
  'Kopiuj nazwę',
  'Kopiuj wartość',
  'Nie udało się połączyć',
  'Serwer',
  'Ogólne',
  'skończył po {time}',
  '{name} skończył pracę po {time}',
  '{n} s',
  '{h} godz. {m} min',
  'Później',
]);

describe('message tables', () => {
  it('include the 1.3.0 tables', () => {
    for (const name of ['shellMessages.ts', 'designMessages.ts', 'providerMessages.ts', 'agentModeChatMessages.ts', 'chatMediaMessages.ts', 'handoverMessages.ts', 'chatToolPictureMessages.ts', 'agentDefMessages.ts', 'skillsMessages.ts', 'mcpServersMessages.ts', 'orchestrationMessages.ts', 'usageLedgerMessages.ts', 'libraryMessages.ts', 'dashboardMessages.ts', 'settingsSearchMessages.ts']) {
      expect(tables).toContain(name);
      expect(readFileSync(join(dir, 'messages.ts'), 'utf8')).toContain(`./${name.replace('.ts', '')}'`);
    }
  });
  it('never define the same Polish key twice', async () => {
    const seen = new Map<string, string>();
    for (const file of tables) {
      const mod = await import(join(dir, file));
      for (const table of Object.values(mod)) {
        if (!table || typeof table !== 'object') continue;
        for (const key of Object.keys(table as object)) {
          if (ALLOWED_1_2_8_DUPLICATES.has(key)) continue;
          expect(seen.get(key), `"${key}" in ${file} and ${seen.get(key)}`).toBeUndefined();
          seen.set(key, file);
        }
      }
    }
  });
});
