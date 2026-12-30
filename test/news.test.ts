// What "Co nowego" makes of release notes, which versions it lists, and when an update shows it (src/shared/news.ts, components/news).
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanReleaseNotes, type ChangelogEntry, type Inline } from '../src/shared/changelog';
import { newsRows, newsTitle, parseNews, splitLong, type News } from '../src/shared/news';

const plain = (items: Inline[]) => items.map((item) => item.text).join('');
const pointsOf = (news: News) => news.parts.flatMap((part) => (part.kind === 'points' ? part.points : []));
const notes = (version: string) => readFileSync(`docs/releases/${version}.md`, 'utf8');

describe('the notes of a version', () => {
  const text = `# unimux 1.3.0 - A chat with your agents

Two lines
of a lead.

## Better

- **Chats open at once.** Also with \`code\`
  on a second line.

- One plain sentence.

![a picture](x.png)

### Fixed
- **Colon:** gone.

Validated with tests.
`;
  it('are a title, a lead and groups of points, named or plain', () => {
    const news = parseNews(text);
    expect([news.title, news.lead.map(plain)]).toEqual(['A chat with your agents', ['Two lines of a lead.']]);
    expect(news.parts.map((part) => (part.kind === 'group' ? plain(part.title) : part.kind))).toEqual(['Better', 'points', 'Fixed', 'points']);
    expect(pointsOf(news).map((point) => [point.head, plain(point.text)])).toEqual([['Chats open at once', 'Also with code on a second line.'], ['', 'One plain sentence.'], ['Colon', 'gone.']]);
    expect(pointsOf(news)[0].text[1]).toEqual({ type: 'code', text: 'code' });
  });

  it('have a title only when the line has one', () => {
    expect([newsTitle('# unimux 1.3.0 - Title - two'), newsTitle('unimux 1.3.1 - Name of a release'), newsTitle('unimux 1.2.8'), newsTitle('Some - thing')]).toEqual(['Title - two', 'Name of a release', '', '']);
    expect(parseNews(text.replaceAll('\n', '\r\n'))).toEqual(parseNews(text));
    expect(parseNews('')).toEqual({ title: '', lead: [], parts: [] });
  });

  it('that are long show whole sentences first and never cut inside code, a bracket or a quotation', () => {
    const rest = `Then ${'more words '.repeat(20)}end.`;
    const cases: Array<[string, string]> = [
      [`A first sentence that is long enough to stand here all alone, without the rest. ${rest}`, 'A first sentence that is long enough to stand here all alone, without the rest.'],
      [`The question ("Is this one here still open? Yes it is, and it goes on for a while") stays whole. ${rest}`, 'The question ("Is this one here still open? Yes it is, and it goes on for a while") stays whole.'],
      [`The command \`one that is quite long. Two and also three. Four\` and what follows it stay together. ${rest}`, 'The command `one that is quite long. Two and also three. Four` and what follows it stay together.'],
    ];
    for (const [whole, first] of cases) expect(splitLong(whole)).toEqual([first, rest]);
    expect(splitLong('Short. Two sentences.')).toEqual(['Short. Two sentences.', '']);
  });

  it('of the last versions are never a wall of text, and nothing of them is lost', () => {
    for (const version of ['1.2.4', '1.2.5', '1.2.6', '1.2.7', '1.2.8']) {
      const news = parseNews(cleanReleaseNotes(notes(version)));
      expect(pointsOf(news).length, version).toBeGreaterThan(3);
      for (const point of pointsOf(news)) expect(plain(point.text).length, `${version}: ${point.head}`).toBeLessThanOrEqual(420);
      const shown = pointsOf(news).map((point) => plain([...point.text, ...point.more])).join('').replace(/\s/g, '').length;
      const written = [...notes(version).matchAll(/^- (?:\*\*[^*]+\*\*)?(.*(?:\n {2,}\S.*)*)/gm)].map((m) => m[1]).join('').replace(/\*\*|`|\s/g, '').length;
      expect(shown, version).toBe(written);
    }
  });

  it('of this version are whole in every language, and an older version of the app shows them without the title line', () => {
    for (const language of ['', '.pl', '.de', '.es', '.fr', '.pt']) {
      const file = `docs/releases/1.3.0${language}.md`;
      expect(existsSync(file), file).toBe(true);
      const news = parseNews(readFileSync(file, 'utf8'));
      expect([news.title === '', news.lead.length], file).toEqual([false, 1]);
      expect(pointsOf(news).filter((point) => point.more.length > 0), file).toEqual([]);
      // The switches that are on only in Windows (`voice`, `desk`, `screenPicture`): the voice, the island and dock, the picture of the screen.
      expect(pointsOf(news).filter((point) => point.head.endsWith('(Windows)')).length, file).toBe(3);
      // With them: the voice of an agent, the start with automatic updates, the circle of a new theme, the first alert sound.
      expect(pointsOf(news).filter((point) => /Windows/.test(point.head + plain(point.text))).length, file).toBe(7);
    }
    expect(cleanReleaseNotes(notes('1.3.0'))).toMatch(/^Beside the terminal grid/);
  });
});

describe('the versions', () => {
  const entry = (version: string): ChangelogEntry => ({ version, name: `unimux ${version}`, date: `${version}-day`, url: '', notes: '', prerelease: false });
  const rows = (entries: string[], what: { current: string; seen: string | null; offered?: string }) =>
    newsRows(entries.map(entry), what).map((row) => `${row.version}${row.state ? ` ${row.state}` : ''}${row.isUnread ? ' unread' : ''}${row.date ? '' : ' undated'}`);

  it('are listed with the one that runs, also when GitHub does not know it or cannot be reached', () => {
    expect(rows(['1.2.8', '1.2.7'], { current: '1.3.0', seen: '1.3.0' })).toEqual(['1.3.0 installed undated', '1.2.8', '1.2.7']);
    expect(rows([], { current: '1.3.0', seen: '1.3.0' })).toEqual(['1.3.0 installed undated']);
  });

  it('say what is new, also when only the updater has told it, by number and not by letter', () => {
    expect(rows(['1.3.0'], { current: '1.3.0', seen: '1.3.0', offered: '1.3.10' })).toEqual(['1.3.10 new undated', '1.3.0 installed']);
    expect(rows(['1.3.2', '1.3.10', '1.3.0'], { current: '1.3.2', seen: '1.3.2' })).toEqual(['1.3.10 new', '1.3.2 installed', '1.3.0']);
  });

  it('are unread when they came with an update since the user looked last', () => {
    expect(rows(['1.3.2', '1.3.1', '1.3.0', '1.2.8'], { current: '1.3.1', seen: '1.2.8' })).toEqual(['1.3.2 new', '1.3.1 installed unread', '1.3.0 unread', '1.2.8']);
    // From a version that kept no mark only the running one counts.
    expect(rows(['1.3.0', '1.2.8'], { current: '1.3.0', seen: null })).toEqual(['1.3.0 installed unread', '1.2.8']);
  });
});
