/** What the user already has of what the gallery offers, in step with the app. */
import { useEffect, useState } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import type { SkillEntry, SkillScope } from '../../../shared/skills';
import type { Workflow } from '../../../shared/workflows';
import { agentName } from '../catalog/agentForm';
import { withSkillName } from '../catalog/skillsView';
import { STARTER_SKILLS } from './content';
import type { StarterSkill } from './types';

export interface OwnSkill { entry: SkillEntry; text: string }

export interface OwnItems {
  agents: readonly AgentEntry[];
  skills: readonly SkillEntry[];
  /** Those that may be a skill of the gallery, with their text. */
  skillTexts: readonly OwnSkill[];
  workflows: readonly Workflow[];
}

const maybeOurs = (entry: SkillEntry): boolean => STARTER_SKILLS.some((item) => item.id === entry.name || item.description === entry.description);

async function readSkills(projectId: string | null): Promise<Pick<OwnItems, 'skills' | 'skillTexts'>> {
  const skills = await window.mc.skills.list(projectId ?? undefined);
  const read = await Promise.all(skills.filter(maybeOurs).map(async (entry): Promise<OwnSkill[]> => {
    const file = await window.mc.skills.read(entry.skillRef).catch(() => null);
    return file?.ok ? [{ entry, text: file.text }] : [];
  }));
  return { skills, skillTexts: read.flat() };
}

/** `null` until everything was read once; a part that cannot be read counts as empty, because the app checks every name again when it writes. */
export function useOwnItems(projectId: string | null): OwnItems | null {
  const [state, setState] = useState<{ projectId: string | null; own: Partial<OwnItems> }>({ projectId, own: {} });
  useEffect(() => {
    let isLive = true;
    /** The later of two reads wins. */
    const reader = <T extends Partial<OwnItems>>(read: () => Promise<T>, none: T) => {
      let last = 0;
      return () => {
        const id = ++last;
        const note = (part: T) => { if (isLive && id === last) setState((now) => ({ projectId, own: { ...(now.projectId === projectId ? now.own : {}), ...part } })); };
        read().then(note, () => note(none));
      };
    };
    const agents = reader(async () => ({ agents: await window.mc.catalog.list(projectId ?? undefined) }), { agents: [] });
    const skills = reader(() => readSkills(projectId), { skills: [], skillTexts: [] });
    const workflows = reader(async () => ({ workflows: projectId ? await window.mc.workflows.list(projectId) : [] }), { workflows: [] });
    for (const read of [agents, skills, workflows]) read();
    const offs = [window.mc.on('catalog:changed', agents), window.mc.on('skills:changed', skills), window.mc.on('routines:changed', workflows)];
    return () => {
      isLive = false;
      for (const off of offs) off();
    };
  }, [projectId]);
  const { agents, skills, skillTexts, workflows } = state.projectId === projectId ? state.own : {};
  return agents && skills && skillTexts && workflows ? { agents, skills, skillTexts, workflows } : null;
}

const isSkillOf = (item: StarterSkill) => ({ entry, text }: OwnSkill): boolean => text.trim() === withSkillName(item.text, entry.name).trim();

/** The agents are told about it: it is turned on, and no link leads it out of its project. */
const isUsable = ({ enabled, problems }: SkillEntry): boolean => enabled && problems.every(({ code }) => code !== 'leadsOutside');

/** The skill with the same text that the agents can use, whatever its name; `scope`: only one of that place. */
export const addedSkill = (item: StarterSkill, own: OwnItems, scope?: SkillScope): SkillEntry | undefined =>
  own.skillTexts.filter(isSkillOf(item)).find(({ entry }) => isUsable(entry) && (scope === undefined || entry.scope === scope))?.entry;

/** The same skill in that place, turned off. */
export const disabledSkill = (item: StarterSkill, own: OwnItems, scope: SkillScope): SkillEntry | undefined =>
  own.skillTexts.filter(isSkillOf(item)).find(({ entry }) => !entry.enabled && entry.scope === scope)?.entry;

/** What an agent of the gallery finds under the name of a skill it needs. */
export type NeededSkill = 'new' | 'same' | 'own' | 'disabled';
export function neededSkill(item: StarterSkill, own: OwnItems): NeededSkill {
  const entry = own.skills.find(({ scope, name }) => scope === 'user' && name === item.id);
  if (!entry) return 'new';
  if (!entry.enabled) return 'disabled';
  return own.skillTexts.some((skill) => skill.entry === entry && skill.text.trim() === item.text.trim()) ? 'same' : 'own';
}

/** The providers an agent may run on: those the user turned on that have an Agent mode. */
export const agentProviders = (agents: readonly AgentEntry[]): string[] => agents
  .filter(({ scope }) => scope === 'builtin').map(agentName)
  .filter((id) => PROVIDER_REGISTRY.every((p) => p.id !== id || p.agentTransport));

/** Whether the agents of a provider get the unimux tools, with which they can create an agent. */
export const hasUnimuxTools = (provider: string): boolean => PROVIDER_REGISTRY.every((p) => p.id !== provider || p.mcpInjection !== 'none');

/** Those of `providers` for which unimux copies the skills, because they do not read the Claude folder. */
export const copyProviders = (providers: readonly string[]): string[] => providers.filter((id) => PROVIDER_REGISTRY.some((p) => p.id === id && p.copiesSkills));
