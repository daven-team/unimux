/** What people call a skill, the same wherever one is named. An agent knows it by the name of its folder. */
import type { SkillEntry } from '../../../shared/skills';
import { tr } from '../i18n';
import { STARTER_SKILLS } from '../starterGallery/content/skills';
import type { StarterSkill } from '../starterGallery/types';
import { projectVersionName } from './skillsView';

/** The number at the end of a duplicate: `bug-report-2`. */
const copyNumber = (name: string, id: string): string | undefined => (name.startsWith(id) ? /^-(\d+)$/.exec(name.slice(id.length))?.[1] : undefined);

/** The version `unimux` made of the skill `id` for the project the file is in. */
function isVersionOf(id: string, { scope, name, path }: SkillEntry): boolean {
  // <project>/.claude/<skills>/<name>/SKILL.md
  return scope === 'project' && name === projectVersionName(id, path.split(/[\\/]/).slice(0, -4).join('/'));
}

/** The ready skill this one still is by its description, itself, a duplicate or its version for a project. One the user gave a name of their own goes by that. */
export const starterOf = (entry: SkillEntry): StarterSkill | undefined => STARTER_SKILLS.find(({ id, description }) => (
  description === entry.description && (entry.name === id || copyNumber(entry.name, id) !== undefined || isVersionOf(id, entry))
));

/** A ready skill keeps the words the user chose it by: its own are for the agent, and in English. */
export function skillTitle(entry: SkillEntry): string {
  const ready = starterOf(entry);
  if (!ready) return entry.name;
  const number = copyNumber(entry.name, ready.id);
  return number ? `${tr(ready.title)} ${number}` : tr(ready.title);
}

/** The title where nothing beside it says that the skill is of the project: a ready one of the user may have the same. */
export const skillLabel = (entry: SkillEntry): string => (
  entry.scope === 'project' && starterOf(entry) ? `${skillTitle(entry)} (${tr('Ten projekt')})` : skillTitle(entry)
);

/** The labels for the names an agent has its skills by: of the one it gets, where there are two. */
export function skillLabels(skills: readonly SkillEntry[]): (name: string) => string {
  return (name) => {
    const here = skills.filter((skill) => skill.name === name);
    const used = here.find(({ enabled, scope }) => enabled && scope === 'user') ?? here.find(({ enabled }) => enabled) ?? here[0];
    return used ? skillLabel(used) : name;
  };
}
