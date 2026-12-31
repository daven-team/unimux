/** What the question says before an agent or a chat goes for good: only what is true, all of it, and where the rest is. */
import { describe, expect, it, vi } from 'vitest';
import type { RemovalFacts } from '../src/shared/agentRemoval';
import { translate } from '../src/shared/i18n';
import { providerDisplayName, type ProviderId } from '../src/shared/providers';

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({}) }));
const src = '../src/renderer/src/';
const { removalText } = await import(/* @vite-ignore */ `${src}catalog/RemovalQuestion`);

const NOTHING: RemovalFacts = {
  plan: 'p', chats: 0, archived: 0, working: 0, asking: 0, queued: 0, files: 0, bytes: 0, projects: [], routines: [], workflows: [], paused: [], waits: 0, cards: 0, groups: [], providers: [], worktrees: [],
};
const ask = (facts: Partial<RemovalFacts>, about: object = {}) => removalText(
  { ...NOTHING, ...facts },
  { isChat: false, keepsChats: false, hasTyped: false, typed: [], providerName: (id: ProviderId) => providerDisplayName(id, {}), elsewhere: () => [], language: 'pl', ...about },
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate('pl', key, params),
);
const row = (name: string) => ({ id: name, name });

describe('the question before a removal', () => {
  it('says little of an agent that did nothing yet', () => {
    expect(ask({ file: 'C:\\a.md' })).toEqual({
      now: [], file: 'Plik agenta trafi do kosza: C:\\a.md', goes: ['Ustawienia agenta w unimux: głos, model i miejsce na liście'],
      stays: ['Pliki w Twoich projektach i statystyki użycia'], end: null,
    });
  });

  it('names everything of one that has everything, and none of it twice', () => {
    const text = ask({
      file: 'C:\\a.md', chats: 12, archived: 3, working: 1, asking: 2, queued: 4, files: 7, bytes: 3_250_586, waits: 1, cards: 2, groups: ['Sklep'],
      routines: ['Poranek', 'Raport', 'Kopia', 'Testy', 'Ceny'].map(row), workflows: [row('Wydanie')], paused: [row('Co noc')],
      worktrees: [{ path: 'D:\\wt-a', hasWork: false }, { path: 'D:\\wt-b', hasWork: true }],
    });
    expect(text.now).toEqual(['Czaty, w których agent teraz pracuje: 1. Najpierw zostaną zatrzymane.', 'Czaty czekające na Twoją odpowiedź: 2. Ich pytania zostaną zamknięte.']);
    expect(text.goes).toEqual([
      'Czaty z tym agentem: 12, w tym w archiwum: 3', 'Pliki zapisane w czatach: 7 (3,1 MB)', 'Wiadomości w kolejce: 4. Nie zostaną wysłane.',
      'Zdarzenia, na które czekają czaty: 1', 'Osobne kopie plików, w których nic nie przepadnie: D:\\wt-a', 'Automatyzacje z ich historią: Poranek, Raport, Kopia, Testy, Ceny',
      'Ustawienia agenta w unimux: głos, model i miejsce na liście',
    ]);
    expect(text.stays).toEqual([
      'Osobne kopie plików z pracą, której nie ma nigdzie indziej: D:\\wt-b', 'Przepływy pracy z krokiem tego agenta: Wydanie. Wybierz w nich innego agenta.',
      'Automatyzacje, które uruchamiają te przepływy: Co noc. Zostaną wyłączone.', 'Grupy, już bez tego agenta: Sklep', 'Karty i strony tego agenta na pulpicie: 2. Nikt ich już nie odświeży.',
      'Pliki w Twoich projektach i statystyki użycia',
    ]);
    expect(text.end).toBe('Czatów i automatyzacji nie da się przywrócić.');
  });

  it('says of each provider what becomes of its own history, in every mix', () => {
    const claude = { provider: 'claude' as ProviderId, sessions: 2, history: 'stays' as const, place: '~/.claude/projects' };
    const codex = { provider: 'codex' as ProviderId, sessions: 1, history: 'archived' as const };
    const pi = { provider: 'pi' as ProviderId, sessions: 1, history: 'stays' as const };
    const said = (...providers: RemovalFacts['providers']) => {
      const { goes, stays } = ask({ chats: 1, providers });
      return [goes, stays].map((lines: string[]) => lines.filter((line) => line.startsWith('Historia')));
    };
    const ofClaude = 'Historia rozmów w Claude Code, sesje: 2. Nie ma pewności, że nikt inny z niej nie korzysta: ~/.claude/projects';
    const ofCodex = 'Historia rozmów w Codex, sesje: 1. Trafi do jego archiwum i zostanie na dysku.';
    expect(said()).toEqual([[], []]);
    expect(said(claude)).toEqual([[], [ofClaude]]);
    expect(said(codex)).toEqual([[], [ofCodex]]);
    expect(said(claude, codex, pi)).toEqual([[], [ofClaude, ofCodex, `Historia rozmów w ${providerDisplayName('pi' as ProviderId, {})}, sesje: 1. unimux jej nie rusza.`]]);
    expect(said({ ...claude, history: 'missing' })).toEqual([[], ['Historia rozmów w Claude Code, sesje: 2. unimux nie znalazł jej w ~/.claude/projects i niczego tam nie usunie.']]);
    // Some go and one stays: each with its own number.
    const own = { ...claude, sessions: 7, history: 'deleted' as const };
    expect(said(own, claude)).toEqual([['Historia rozmów w Claude Code, sesje: 7'], [ofClaude]]);
    const { stays } = ask({ chats: 1, providers: [own, claude, codex] });
    expect(stays.filter((line: string) => /Inne|serwerach/.test(line))).toEqual([
      'Inne pliki, które Claude Code trzyma na dysku, na przykład kopie do cofania zmian', 'Dane na serwerach dostawców AI. unimux nie ma do nich dostępu.',
    ]);
  });

  it('leaves with the chats all that is theirs when they stay in the archive', () => {
    const facts = { chats: 2, queued: 1, files: 3, bytes: 10, waits: 1, routines: [row('Raport')], worktrees: [{ path: 'D:\\wt', hasWork: false }], providers: [{ provider: 'codex' as ProviderId, sessions: 1, history: 'archived' as const }] };
    const { now, goes, stays, end } = ask(facts, { keepsChats: true, hasTyped: true });
    expect(goes).toEqual(['Automatyzacje z ich historią: Raport', 'Ustawienia agenta w unimux: głos, model i miejsce na liście']);
    expect(stays).toEqual(['Czaty w archiwum, gdzie nadal możesz je czytać: 2', 'Pliki w Twoich projektach i statystyki użycia']);
    expect(now).toEqual(['Wiadomości w kolejce: 1. Nie zostaną wysłane.']);
    expect(end).toBe('Automatyzacji nie da się przywrócić.');
  });

  it('says of one chat only what is of that chat', () => {
    const { now, goes, end } = ask({ chats: 1, working: 1, files: 1, bytes: 12, projects: ['q'] }, { isChat: true, hasTyped: true, elsewhere: () => ['Sklep'] });
    expect([now, goes, end]).toEqual([['Agent pracuje teraz. Najpierw zostanie zatrzymany.'], ['Cała rozmowa w tym czacie', 'Pliki zapisane w tym czacie: 1 (12 B)', 'Niewysłany tekst w tym czacie'], 'Czatu nie da się przywrócić.']);
  });
});
