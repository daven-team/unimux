/** What the gallery writes, only through the calls the editors use. Nothing that is there already is ever written over. */
import type { AgentDefinition, AgentEntry, CatalogErrorCode } from '../../../shared/catalog';
import type { SkillEntry } from '../../../shared/skills';
import { openDraft, useAgentUi } from '../agent/agentUi';
import { contentOf, draftKey } from '../agent/composerContent';
import { openAgentSettings } from '../agent/openAgentSettings';
import { request } from '../catalog/agentActions';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { withSkillName } from '../catalog/skillsView';
import { tr } from '../i18n';
import { setAppMode } from '../shell/appModeActions';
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

export function startConversation(agentRef: string, projectId: string): void {
  setAppMode('agent');
  openDraft(agentRef, projectId);
}

/** Beside a chat with it, where all of it can be changed; without a project there is no chat. */
export function editAgent(agentRef: string, projectId: string | null): void {
  if (projectId === null) return openAgentEditor({ agentRef, projectId: '' });
  setAppMode('agent');
  openAgentSettings(agentRef, projectId);
}

/** By composer: the request that was put there last. */
const asked = new Map<string, string>();

/**
 * Prepares the request for a new agent in an empty conversation; the user reads and sends it. What was begun in that composer
 * stays above it, and a request from before that nobody changed gives way to the new one.
 */
export function askForAgent(wish: string, agentRef: string, projectId: string): void {
  const key = draftKey({ agentRef, projectId });
  const { text, starting } = contentOf(key);
  const before = asked.get(key);
  const now = text.trimEnd();
  const begun = starting ? '' : (before !== undefined && now.endsWith(before) ? now.slice(0, -before.length) : now).trimEnd();
  const wanted = tr('Utwórz nowego agenta w unimux: {wish}\n\nNajpierw sprawdź, jacy agenci i jakie umiejętności już są, żeby niczego nie powtarzać. Potem pokaż mi nazwę, opis w jednym zdaniu i pełne instrukcje: co agent robi krok po kroku, co sprawdza, co zgłasza i kiedy pyta. Jeśli brakuje Ci czegoś ważnego, zapytaj. Gdy się zgodzę, zapisz go narzędziem agents (action: create) z uprawnieniem „Pytaj”.', { wish: wish.trim() });
  asked.set(key, wanted.trimEnd());
  setAppMode('agent');
  openDraft(agentRef, projectId);
  useAgentUi.setState({ composerSeed: { key, text: begun ? `${begun}\n\n${wanted}` : wanted } });
}
