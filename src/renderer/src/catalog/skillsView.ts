/** What the skills page shows of the skills, and how the text of one is made. */
import type { CatalogProblem } from '../../../shared/catalog';
import type { ProviderId } from '../../../shared/providers';
import { settingsSearchMatches } from '../../../shared/settingsSearch';
import { parseSkillRef, type MirrorState, type SkillEntry, type SkillScope } from '../../../shared/skills';

const SCOPES: readonly SkillScope[] = ['project', 'user'];

/** What the page calls a skill, and what it says about it. */
export interface SkillWords { title: string; about: string }

/** The skills of the project, then those of the user. `wordsOf`: what the user reads there, so that is found too. */
export function shownSkills(entries: readonly SkillEntry[], query: string, wordsOf: (entry: SkillEntry) => SkillWords): SkillEntry[] {
  const isFound = (entry: SkillEntry) => settingsSearchMatches(Object.values(wordsOf(entry)).concat(entry.name, entry.description).join(' '), query);
  return SCOPES.flatMap((scope) => entries.filter((entry) => entry.scope === scope && isFound(entry)));
}

/** A copy that differs from the skill, with every provider that reads it. */
export interface SkillCopy extends Pick<MirrorState, 'dir' | 'status'> { providers: ProviderId[] }

/** The copies there is something to decide about, one per folder. */
export function copiesOf(entry: SkillEntry): SkillCopy[] {
  const copies: SkillCopy[] = [];
  for (const { provider, dir, status } of entry.mirrors) {
    if (status === 'inSync') continue;
    const same = copies.find((copy) => copy.dir === dir);
    if (same) same.providers.push(provider);
    else copies.push({ providers: [provider], dir, status });
  }
  return copies;
}

/** The copies somebody changed: only a person can say which version counts. */
export const changedCopies = (entry: SkillEntry): SkillCopy[] => copiesOf(entry).filter((copy) => copy.status === 'modifiedLocally');

/** The copies the user let stay as somebody changed them. */
export const keptCopies = (entry: SkillEntry): SkillCopy[] => copiesOf(entry).filter((copy) => copy.status === 'kept');

/** The copies that are not there or are of an older version; a disabled skill has none. */
export const missingCopies = (entry: SkillEntry): SkillCopy[] => (entry.enabled ? copiesOf(entry).filter((copy) => copy.status === 'missing') : []);

/** What keeps a skill from working. That a provider gets a path to it instead is only a fact. */
export const realProblems = (entry: SkillEntry): CatalogProblem[] => entry.problems.filter(({ code }) => code !== 'notReadByProvider');

/** Whether a ref leads to the skill; one in a folder with a wrong name can only be shown. */
export const isReachable = (entry: SkillEntry): boolean => parseSkillRef(entry.skillRef) !== null;

/** Whether unimux can save the skill. One with a broken frontmatter can be repaired in the editor. */
export const editableSkill = (entry: SkillEntry): boolean => isReachable(entry) && entry.hash !== '' && !entry.problems.some((p) => p.code === 'nameMismatch');

const MAX_DESCRIPTION = 1024;

/** By what an agent tells when it needs the skill: the first paragraph of the instructions, a heading only when there is nothing else. */
export function descriptionFrom(body: string): string {
  const plain = body.split(/\n\s*\n/).flatMap((part) => {
    const lines = part.split('\n').map((line) => line.trim()).filter(Boolean);
    const words = lines.filter((line) => !line.startsWith('#'));
    return (words.length > 0 ? [{ isHeading: false, lines: words }] : lines.length > 0 ? [{ isHeading: true, lines }] : []);
  });
  const first = plain.find(({ isHeading }) => !isHeading) ?? plain[0];
  const text = (first?.lines ?? []).map((line) => line.replace(/^(?:#+|[-*]|\d+[.)])\s+/, '')).join(' ');
  return [...text].slice(0, MAX_DESCRIPTION).join('').trim();
}

/** A whole `SKILL.md`. A text in JSON quotes is YAML too, whatever is in it. */
export const newSkillText = (name: string, description: string, body: string): string =>
  `---\nname: ${name}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.replace(/^\n+|\s+$/g, '')}\n`;

/** A file as its head and its text; `front` is `null` without one. */
function parts(text: string): { front: string | null; body: string } {
  const plain = text.replace(/\r\n?/g, '\n').trim();
  const [, front = null, body = ''] = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(plain) ?? [];
  // Lines between two rules are no head.
  return front !== null && /^(?:name|description):/m.test(front) ? { front, body: body.trim() } : { front: null, body: plain };
}

/** The instructions of a skill, without the head of its file. */
export const bodyOf = (text: string): string => parts(text).body;

/** The file of what the user wrote, or of a whole `SKILL.md` they pasted: that one keeps its description and its other keys. `null` when nothing in it says what the skill is for. */
export function skillFileOf(name: string, written: string): string | null {
  const { front, body } = parts(written);
  const description = descriptionFrom(body);
  if (front !== null && /^description:[ \t]*(?:\n[ \t]+)?\S/m.test(front)) return withSkillName(`---\n${front}\n---\n\n${body}\n`, name);
  if (description === '') return null;
  const keys = front?.split('\n').filter((line) => !/^(?:name|description):/.test(line)) ?? [];
  return newSkillText(name, description, body).replace('\n---\n', () => ['', ...keys, '---', ''].join('\n'));
}

/** What the user wrote, when the head of the file says nothing that is not in the text itself; else `null`. */
export function writtenIn(text: string): string | null {
  const [, quoted, body] = /^---\nname: .+\ndescription: (.+)\n---\n([\s\S]*)$/.exec(text) ?? [];
  if (quoted === undefined) return null;
  let description: unknown = quoted;
  try { description = JSON.parse(quoted); } catch { /* not in quotes */ }
  const written = body.trim();
  return written !== '' && description === descriptionFrom(written) ? written : null;
}

const MAX_NAME = 64;

/** The name unimux gives the version of a skill for the project in `root` (`project_skill_name` in unimux-catalog). */
export function projectVersionName(skill: string, root: string): string {
  const folder = root.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const cut = (text: string, length: number): string => text.slice(0, length).replace(/-+$/, '');
  const slug = cut(folder.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-') || 'project', MAX_NAME / 2);
  const own = cut(skill, MAX_NAME - 1 - slug.length);
  const name = `${own}-${slug}`;
  return name === skill ? `${cut(skill, own.length - 1)}-${slug}` : name;
}

/** The same file under another name; a text without a frontmatter stays as it is. */
export function withSkillName(text: string, name: string): string {
  const end = text.startsWith('---\n') ? text.indexOf('\n---', 3) : -1;
  if (end < 0) return text;
  const keys = text.slice(4, end + 1);
  const renamed = /^name:.*$/m.test(keys) ? keys.replace(/^name:.*$/m, `name: ${name}`) : `name: ${name}\n${keys}`;
  return `---\n${renamed}${text.slice(end + 1)}`;
}
