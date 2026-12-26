/** What the gallery and the page of a new agent write, only through the calls the editors use. Nothing that is there already is ever written over. */
import type { AgentDefinition, AgentEntry, CatalogErrorCode } from '../../../shared/catalog';
import type { SkillEntry } from '../../../shared/skills';
import { request } from '../catalog/agentActions';
import { withSkillName } from '../catalog/skillsView';
import type { StarterSkill } from './types';

/** What an agent came to: its skills are written first, so that it never names one that is not there. */
export interface AddedAgent {
  entry?: AgentEntry;
  /** The skills this call wrote. */
  skills: string[];
  failure?: { part: 'agent' | 'skill'; name: string; code: CatalogErrorCode };
}

export async function addAgent(def: AgentDefinition, skills: readonly StarterSkill[]): Promise<AddedAgent> {
  const { name } = def;
  const written: string[] = [];
  for (const { id, text } of skills) {
    const result = await request(() => window.mc.skills.save(`user:${id}`, text, null));
    if (result.ok) written.push(id);
    // The one the user has under this name stays, and the agent uses it.
    else if (result.code !== 'exists') return { skills: written, failure: { part: 'skill', name: id, code: result.code } };
  }
  const result = await request(() => window.mc.catalog.save(`unimux:${name}`, def, null));
  return result.ok ? { entry: result.entry, skills: written } : { skills: written, failure: { part: 'agent', name, code: result.code } };
}

/** `projectId`: only for this project. */
export const addSkill = (item: StarterSkill, name: string, projectId: string | null) => request<{ entry: SkillEntry }>(
  () => window.mc.skills.save(projectId === null ? `user:${name}` : `project:${projectId}:${name}`, withSkillName(item.text, name), null),
);
