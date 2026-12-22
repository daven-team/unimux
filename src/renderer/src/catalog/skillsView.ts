/** What the skills page shows of the skills, and how the text of one is made. */
import type { ProviderId } from '../../../shared/providers';
import { settingsSearchMatches } from '../../../shared/settingsSearch';
import { parseSkillRef, type MirrorState, type SkillEntry, type SkillScope } from '../../../shared/skills';

const SCOPES: readonly SkillScope[] = ['project', 'user'];

/** The skills of the project, then those of the user; a scope without a match is left out. */
export function groupSkills(entries: SkillEntry[], query: string): { scope: SkillScope; items: SkillEntry[] }[] {
  const found = entries.filter((entry) => settingsSearchMatches(`${entry.name} ${entry.description}`, query));
  return SCOPES.map((scope) => ({ scope, items: found.filter((entry) => entry.scope === scope) })).filter((group) => group.items.length > 0);
}

export interface SkillBadge { provider: ProviderId; state: 'reads' | 'modified' | 'kept' | 'missing' }

/** The providers that load the skill, then those that should but do not. An unchanged old copy still counts as read. */
export function badgesOf(entry: SkillEntry): SkillBadge[] {
  const stateOf = (provider: ProviderId, isRead: boolean): SkillBadge['state'] => {
    const status = entry.mirrors.find((mirror) => mirror.provider === provider)?.status;
    if (status === 'modifiedLocally') return 'modified';
    if (status === 'kept') return 'kept';
    return isRead ? 'reads' : 'missing';
  };
  const others = entry.mirrors.map((mirror) => mirror.provider).filter((provider) => !entry.readBy.includes(provider));
  return [...entry.readBy.map((provider) => ({ provider, state: stateOf(provider, true) })), ...others.map((provider) => ({ provider, state: stateOf(provider, false) }))];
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

/** Whether a ref leads to the skill; one in a folder with a wrong name can only be shown. */
export const isReachable = (entry: SkillEntry): boolean => parseSkillRef(entry.skillRef) !== null;

/** Whether unimux can save the skill. One with a broken frontmatter can be repaired in the editor. */
export const editableSkill = (entry: SkillEntry): boolean => isReachable(entry) && entry.hash !== '' && !entry.problems.some((p) => p.code === 'nameMismatch');

/** Whether `name` may be the name of a skill. */
export const isSkillName = (name: string): boolean => parseSkillRef(`user:${name}`) !== null;

/** A whole `SKILL.md`. A text in JSON quotes is YAML too, whatever is in it. */
export const newSkillText = (name: string, description: string, body: string): string =>
  `---\nname: ${name}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.replace(/^\n+|\s+$/g, '')}\n`;

/** The same file under another name; a text without a frontmatter stays as it is. */
export function withSkillName(text: string, name: string): string {
  const end = text.startsWith('---\n') ? text.indexOf('\n---', 3) : -1;
  if (end < 0) return text;
  const keys = text.slice(4, end + 1);
  const renamed = /^name:.*$/m.test(keys) ? keys.replace(/^name:.*$/m, `name: ${name}`) : `name: ${name}\n${keys}`;
  return `---\n${renamed}${text.slice(end + 1)}`;
}
