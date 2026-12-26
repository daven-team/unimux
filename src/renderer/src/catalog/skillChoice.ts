/** Which skills an agent can be given, and what the user should know about the chosen ones. */
import type { AgentEntry } from '../../../shared/catalog';
import { parseSkillRef, type SkillEntry } from '../../../shared/skills';
import { tr } from '../i18n';
import { skillNotes, type AgentForm } from './agentForm';

/** `source`: the entry of the file as it was read. */
export function skillChoice({ skills: chosen, scope }: Pick<AgentForm, 'skills' | 'scope'>, source: AgentEntry | null, skills: readonly SkillEntry[]): { options: string[]; notes: string[] } {
  // A disabled skill is not offered, but one the agent already names is not missing.
  const names = new Set(skills.filter((s) => parseSkillRef(s.skillRef) && (s.enabled || chosen.includes(s.name))).map((s) => s.name));
  // An agent outside the projects may name a skill of any of them, and the list has only this project's: the catalog knows them all.
  const unknown = source?.problems.filter((p) => p.code === 'unknownSkill').map((p) => p.detail) ?? [];
  for (const name of source?.def.unimux?.skills ?? []) if (!unknown.includes(name)) names.add(name);
  const { off, elsewhere, onlyHere, outside } = skillNotes(chosen.filter((name) => names.has(name)), skills, scope === 'project');
  return {
    options: [...names],
    notes: [
      ...(off.length > 0 ? [tr('Wyłączone, więc agent ich nie dostaje: {names}.', { names: off.join(', ') })] : []),
      ...(outside.length > 0 ? [tr('Link prowadzi poza projekt, więc agent ich nie dostaje: {names}.', { names: outside.join(', ') })] : []),
      ...(onlyHere.length > 0 ? [tr('Z plików tego projektu: {names}. W innym projekcie agent dostaje umiejętność o tej samej nazwie, jeśli projekt ją ma.', { names: onlyHere.join(', ') })] : []),
      ...(elsewhere.length > 0 ? [tr('Tu ich nie ma: {names}. Agent dostaje je w projektach, które mają umiejętności o tych nazwach.', { names: elsewhere.join(', ') })] : []),
    ],
  };
}
