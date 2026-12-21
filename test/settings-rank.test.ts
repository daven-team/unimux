// test/settings-rank.test.ts
import { describe, expect, it } from 'vitest';
import { rankSettingsRows, type SearchableRow } from '../src/shared/settingsSearch';

const T: Record<string, string> = {
  s1: 'Powiadomienia i dźwięki', s2: 'SSH', r1: 'Dźwięk zakończenia', r2: 'Głośność', d2: 'Jak głośne są dźwięki', k3: 'paleta',
  r3: 'Otwórz paletę poleceń', r4: 'Przywracaj sesje SSH',
};
const tr = (k: string) => T[k] ?? k;
const rows: SearchableRow[] = [
  { sectionId: 'alerts', sectionTitleKey: 's1', rowId: 'sound', titleKey: 'r1' },
  { sectionId: 'alerts', sectionTitleKey: 's1', rowId: 'volume', titleKey: 'r2', descriptionKey: 'd2' },
  { sectionId: 'shortcuts', sectionTitleKey: 'Skróty', rowId: 'palette.open', titleKey: 'r3', keywords: ['k3'] },
  { sectionId: 'ssh', sectionTitleKey: 's2', rowId: 'restore', titleKey: 'r4' },
] as never;
const ids = (q: string) => rankSettingsRows(rows, q, tr as never).map((h) => `${h.sectionId}.${h.rowId}`);

describe('settings row ranking', () => {
  it('title before description, diacritics and word forms folded', () => {
    expect(ids('dzwiek')).toEqual(['alerts.sound', 'alerts.volume']);
    expect(rankSettingsRows(rows, 'dzwiek', tr as never).map((h) => h.matched)).toEqual(['title', 'description']);
  });
  it('a section title finds its rows after a direct hit', () => {
    expect(ids('ssh')).toEqual(['ssh.restore']);
    expect(ids('powiadomienia')).toEqual(['alerts.sound', 'alerts.volume']);
  });
  it('keywords and fuzzy fallback', () => {
    expect(ids('paleta')).toEqual(['shortcuts.palette.open']);
    expect(rankSettingsRows(rows, 'glosn', tr as never)[0]).toMatchObject({ rowId: 'volume', matched: 'title' });
    expect(ids('xyzzy')).toEqual([]);
    expect(ids('   ')).toEqual([]);
  });
});
