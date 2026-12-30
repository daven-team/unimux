/** What the user chose for one agent or one group (`settings.agentMode.agents`): it is not in the file of the agent, so it works for built-in ones and for those of a project too. Whatever removes the agent removes it (Rust). */
import { agentModeSettingsOf, type AgentPrefs } from '../../../../shared/chat';
import { updateSettings } from '../../../../shared/state';
import { update, useStore } from '../../store';

export const groupKey = (channelId: string): string => `channel:${channelId}`;

const NOTHING: AgentPrefs = {};

/** `key`: the `agentRef` of an agent, or `groupKey` of a group. */
export function useAgentPrefs(key: string): AgentPrefs {
  const agentMode = useStore((st) => st.s.settings.agentMode);
  return agentModeSettingsOf({ agentMode }).agents?.[key] ?? NOTHING;
}

/** Changes what is given; `undefined` takes the choice back. */
export function setAgentPrefs(key: string, part: Partial<AgentPrefs>): void {
  update((st) => {
    const mode = agentModeSettingsOf(st.settings);
    const { [key]: old, ...others } = mode.agents ?? {};
    const next = Object.fromEntries(Object.entries({ ...old, ...part }).filter(([, value]) => value !== undefined)) as AgentPrefs;
    const agents = Object.keys(next).length > 0 ? { ...others, [key]: next } : others;
    return updateSettings(st, { agentMode: { ...mode, agents: Object.keys(agents).length > 0 ? agents : undefined } });
  });
}
