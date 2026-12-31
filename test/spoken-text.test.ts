import { describe, expect, it } from 'vitest';
import { messages } from '../src/shared/messages';
import { firstWords, fitsPart, guessLanguage, isEcho, mostBehind, MAX_PIECE, MAX_READ, saysSomething, spokenPieces } from '../src/shared/spokenText';

const read = (markdown: string, isWhole = true): string[] => spokenPieces(markdown, isWhole).map((piece) => ('text' in piece ? piece.text : `<${piece.note}>`));

/** The pieces at every length of a text that streams: what was there stays, in its place. */
function streamed(markdown: string): void {
  let before: string[] = [];
  for (let end = 0; end <= markdown.length; end++) {
    const now = read(markdown.slice(0, end), false);
    expect(now.slice(0, before.length), `after ${JSON.stringify(markdown.slice(0, end))}`).toEqual(before);
    before = now;
  }
  const whole = read(markdown);
  expect(whole.slice(0, before.length)).toEqual(before);
}

const ANSWER = [
  '## Co zrobiłem', '', 'Poprawiłem **trzy** testy, np. `src/shared/voice.ts`, w wersji 1.2.8. Reszta przechodzi! Czy mam iść dalej?', '',
  '1. Zmiana w [App.tsx](src/App.tsx)', '2. Nowy plik *spokenText.ts*. Jest mały.', '   - [x] testy', '', '```ts', 'const a = 1;', '', '// Koniec. Tak.', '```', '',
  'Tabela:', '', '| Plik | Zmiana |', '|---|---|', '| a.ts | nowy |', '', 'Zobacz https://example.com/a.b?c. Potem <b>dalej</b> :) 🎉', '', '---', '', '> Uwaga: to _ważne_.',
].join('\n');

describe('what is read of an answer', () => {
  it('has sentences, headings and lists, and one sentence for code and for a table', () => {
    expect(read(ANSWER)).toEqual([
      'Co zrobiłem.', 'Poprawiłem trzy testy, np. voice.ts, w wersji 1.2.8.', 'Reszta przechodzi!', 'Czy mam iść dalej?', '1. Zmiana w App.tsx.', '2. Nowy plik spokenText.ts.',
      'Jest mały.', 'testy.', '<code>', 'Tabela:', '<table>', 'Zobacz.', 'Potem dalej.', 'Uwaga: to ważne.',
    ]);
  });

  it('never changes what was read while the text grows', () => {
    streamed(ANSWER);
    streamed('Jeden | dwa\nzwykły tekst. Koniec\n\na | b\n--|--\n1 | 2\n\nDalej. I [link](https://a.b/c_(d)). Oraz `kod. Tu` i **tak. Nie** ![x](y.png) <!-- nic. Nic --> Już.');
    streamed('Wstęp\n~~~\nkod\n~~~\n* punkt * z gwiazdką. Drugi\n+ snake_case_name i ~5 min. A `` ` `` B.\nTytuł\n===\nKoniec.');
  });

  it('leaves out the words of another script with the quotes around them, which no voice of ours can say', () => {
    const STRANGE = 'Nie rozumiem tej wiadomości: „Ха купса клей\" nie układa mi się w żadne polecenie. Napisałeś „Ха, 2 клей!”. Słowo Привет znaczy cześć.';
    expect(read(STRANGE)).toEqual(['Nie rozumiem tej wiadomości: nie układa mi się w żadne polecenie.', 'Napisałeś.', 'Słowo znaczy cześć.']);
    streamed(`${STRANGE} Dalej. „Ха купса". Koniec`);
    expect(read('Привет, как дела?\n\nDalej.')).toEqual(['Dalej.']);
    // The letters of our languages stay, and so do signs and numbers.
    expect(read('Zażółć „gęślą” jaźń, Größe, ñandú, œuvre, 5 µm.')).toEqual(['Zażółć „gęślą” jaźń, Größe, ñandú, œuvre, 5 µm.']);
  });

  it('holds a sentence back until the next one has begun', () => {
    expect(read('Gotowe', false)).toEqual([]);
    expect(read('Gotowe. ', false)).toEqual([]);
    expect(read('Gotowe. T', false)).toEqual(['Gotowe.']);
    expect(read('Gotowe.\n\n', false)).toEqual(['Gotowe.']);
    expect(read('Gotowe')).toEqual(['Gotowe.']);
  });

  it('waits at a code block that is still open', () => {
    expect(read('Oto kod.\n\n```ts\nconst a = 1;\n\nNie. Czytaj. Tego.\n', false)).toEqual(['Oto kod.']);
    expect(read('Oto kod.\n\n``', false)).toEqual(['Oto kod.']);
    expect(read('Oto kod.\n\n```ts\nconst a = 1;')).toEqual(['Oto kod.', '<code>']);
    // A longer fence holds a shorter one.
    expect(read('````md\n```\nx\n```\n````\nPo.')).toEqual(['<code>', 'Po.']);
  });

  it('does not take the head of a table for a sentence', () => {
    expect(read('Lista. Plik | Zmiana', false)).toEqual([]);
    expect(read('Plik | Zmiana\n', false)).toEqual([]);
    expect(read('Plik | Zmiana\n--- | ---\na | b\n\nDalej.')).toEqual(['<table>', 'Dalej.']);
    expect(read('To a | b w zdaniu.\nDalej.')).toEqual(['To a | b w zdaniu.', 'Dalej.']);
  });

  it('cuts no sentence at a short word, a number or the start of a name', () => {
    expect(read('Np. Projekt, m.in. Testy i dr. Kowalski, tzn. Jan. Wersja 1.2.8 działa. See e.g. React or J. Smith. Z.B. Hier.')).toEqual([
      'Np. Projekt, m.in. Testy i dr. Kowalski, tzn. Jan.', 'Wersja 1.2.8 działa.', 'See e.g. React or J. Smith.', 'Z.B. Hier.',
    ]);
    expect(read('Zrobione... i dalej. "Tak." Koniec.')).toEqual(['Zrobione... i dalej.', '"Tak."', 'Koniec.']);
  });

  it('reads of a path only the name of the file, and leaves words with a slash alone', () => {
    expect(read('Plik src/main.rs. Dalej C:\\a\\b\\plik.txt i ./start oraz `D:/x/y.ts:12`, 30 km/h, i/lub, `npm run build`.')).toEqual([
      'Plik main.rs.', 'Dalej plik.txt i start oraz y.ts, 30 km/h, i/lub, npm run build.',
    ]);
  });

  it('leaves out addresses, pictures and signs', () => {
    expect(read('Otwórz (https://a.b/c) lub <https://x.y>. ![obraz](a.png) A -> B. ✅')).toEqual(['Otwórz lub.', 'A, B.']);
    expect(read('🎉\n\n***\n\n![x](y.png)')).toEqual([]);
    expect(read('**Uwaga:** 2 * 3 to snake_case, `a_b` i \\*nic\\*.')).toEqual(['Uwaga: 2 * 3 to snake_case, a_b i *nic*.']);
  });

  it('stops after a while at the end of a sentence and says where the rest is', () => {
    const long = 'To jest zdanie, które ma mniej więcej pięćdziesiąt znaków. '.repeat(60);
    const pieces = read(long);
    expect(pieces.at(-1)).toBe('<rest>');
    const { length } = pieces.slice(0, -1).join('');
    expect(length).toBeGreaterThanOrEqual(MAX_READ);
    expect(length).toBeLessThan(MAX_READ + 80);
    streamed(long.slice(0, 1600));
    // What ends there has no rest.
    expect(read(`${'A'.repeat(MAX_PIECE - 1)}. `.repeat(4)).at(-1)).not.toBe('<rest>');
  });

  it('cuts a sentence without an end', () => {
    const pieces = read(`${'słowo '.repeat(150)}koniec`);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(MAX_PIECE + 1);
    expect(pieces.join(' ')).toBe(`${'słowo '.repeat(150)}koniec.`);
  });
});

describe('the parts of the voice', () => {
  it('begin with a few words', () => {
    expect(firstWords('Gotowe.')).toEqual(['Gotowe.']);
    const long = `Przejrzałem wszystkie zmienione pliki w projekcie, a potem ${'jeszcze raz '.repeat(8)}testy.`;
    const [head, tail] = firstWords(long);
    expect(head).toBe('Przejrzałem wszystkie zmienione pliki w projekcie,');
    expect(`${head} ${tail}`).toBe(long);
    // One that is not long, too, unless the voice would have to wait for the rest.
    expect(firstWords('Zmieniłem trzy pliki w tym projekcie, a wszystkie testy przechodzą tak samo jak przedtem.')).toEqual(['Zmieniłem trzy pliki w tym projekcie,', 'a wszystkie testy przechodzą tak samo jak przedtem.']);
    for (const whole of ['Zmieniłem trzy pliki w tym projekcie, a testy przechodzą.', `Zmieniłem trzy małe pliki, ${'a potem jeszcze raz '.repeat(4)}testy.`]) expect(firstWords(whole)).toEqual([whole]);
    expect([fitsPart(20, 30, true), fitsPart(45, 10, true), fitsPart(200, 50, false), fitsPart(200, 150, false)]).toEqual([true, false, true, false]);
    // What is made while a short part plays is short too.
    expect([10, 52, 100, 236].map(mostBehind)).toEqual([80, 130, 250, 300]);
    expect([fitsPart(59, 40, false, 104), fitsPart(59, 50, false, 104)]).toEqual([true, false]);
  });

  it('are in the language of the text', () => {
    expect([
      'Poprawiłem błąd w teście i wszystko przechodzi.', 'I fixed the bug and all of the tests pass now.', 'Ich habe den Fehler behoben und die Tests laufen.',
      'He corregido el error y ya está todo en el proyecto.', 'J’ai corrigé le bug et les tests sont verts dans le projet.', 'Corrigi o erro e já não há falhas em uma das telas, está tudo certo.',
    ].map(guessLanguage)).toEqual(['pl', 'en', 'de', 'es', 'fr', 'pt']);
    expect(['OK', 'App.tsx', ''].map(guessLanguage)).toEqual([null, null, null]);
    // The small words of one language are often those of another one, too.
    expect(['Chodzi o to, a nie o tamto.', 'To zmiana o 3 linie, a nie o 30.', 'Pytam o port, a nie o adres.', 'Zapytaj o nazwę, a potem o hasło.'].map(guessLanguage)).toEqual(['pl', 'pl', 'pl', 'pl']);
    expect(guessLanguage('Which database should I use?')).toBe('en');
    expect(guessLanguage('Wersja 1.2 idzie do sklepu, a 1.3 do testu.')).not.toBe('pt');
  });

  it('are seldom in another language than our own sentences', () => {
    const rows = Object.entries(messages).filter(([key]) => key.length > 12);
    (['pl', 'en', 'de', 'es', 'fr', 'pt'] as const).forEach((language, i) => {
      const guesses = rows.map(([key, others]) => guessLanguage(i === 0 ? key : others[i - 1]));
      const wrong = guesses.filter((guess) => guess !== null && guess !== language).length;
      expect(wrong / rows.length, language).toBeLessThan(0.01);
      expect(guesses.filter((guess) => guess === language).length / rows.length, language).toBeGreaterThan(0.4);
    });
  });
});

describe('our own voice in the microphone', () => {
  it('is what was read just now', () => {
    const said = ['Poprawiłem trzy testy w pliku voice.', 'Czy mam iść dalej?'];
    expect(isEcho('poprawilem trzy testy, w pliku', said)).toBe(true);
    expect(isEcho('czy mam iść spać', said)).toBe(true);
    expect(isEcho('stop, najpierw popraw wygląd', said)).toBe(false);
    expect([isEcho('', said), isEcho('tak', [])]).toEqual([false, false]);
    expect([saysSomething(' ... '), saysSomething('tak')]).toEqual([false, true]);
  });
});
