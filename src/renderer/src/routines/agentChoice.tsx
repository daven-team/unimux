/** Whom a routine or a step of a workflow gives its prompt: the agents of a project and the CLI profiles. */
import { useEffect, useMemo, useState } from 'react';
import { agentLabel, namedAgent } from '../../../shared/agentNames';
import type { AgentEntry } from '../../../shared/catalog';
import type { ProviderNameSource } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { useI18n } from '../i18n';
import { effortName, modelName } from '../models/modelNames';
import { getS, useStore } from '../store';
import { Select } from '../ui';
import { providerOf } from './routineForm';

/** The agents a thread can start with in the project; `null` until they were read. */
export function useAgents(projectId: string): readonly AgentEntry[] | null {
  const [read, setRead] = useState<{ projectId: string; entries: readonly AgentEntry[] } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let lastRead = 0;
    const refresh = () => {
      const id = ++lastRead;
      window.mc.catalog.list(projectId).then((entries) => { if (id === lastRead) setRead({ projectId, entries }); }, () => undefined);
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => { lastRead++; off(); };
  }, [projectId]);
  return useMemo(() => {
    if (read?.projectId !== projectId) return null;
    // Of the user's own providers the catalog has only those with an Agent mode.
    const canChat = (entry: AgentEntry) => PROVIDER_REGISTRY.every((p) => p.id !== providerOf(entry) || p.agentTransport);
    return read.entries.filter((entry) => (entry.scope === 'builtin' ? canChat(entry) : entry.editable));
  }, [read, projectId]);
}

/** Whom something new starts with: Claude. */
export const usualAgent = (agents: readonly AgentEntry[] | null): string =>
  (agents?.find((agent) => agent.agentRef === 'builtin:claude') ?? agents?.[0])?.agentRef ?? '';

const isAgentProfile = ({ cli }: { cli: string }): boolean => cli !== 'shell';

/** The profile the user took last. */
export function usualProfile(): string {
  const { profiles, settings: { lastProfileId } } = getS();
  const usable = profiles.filter(isAgentProfile);
  return (usable.find((profile) => profile.id === lastProfileId) ?? usable[0])?.id ?? '';
}

/** A profile where its group is not in sight: it often has the name of an agent of a chat. */
export const inTerminal = (name: string, tr: ReturnType<typeof useI18n>['tr']): string => tr('{name} (w terminalu)', { name });

interface ChoiceProps { value: string; onChange: (value: string) => void; testId: string }

export function AgentSelect({ agents, value, onChange, testId }: ChoiceProps & { agents: readonly AgentEntry[] | null }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const name = value.slice(value.lastIndexOf(':') + 1);
  const named = agents?.map((entry) => namedAgent(entry, settings as ProviderNameSource)) ?? [];
  return (
    <Select value={value} testId={testId} onChange={(e) => onChange(e.target.value)}>
      {/* Not read yet, or its file is gone: the choice stays until the user makes another one. */}
      {!agents?.some((entry) => entry.agentRef === value) && <option value={value}>{!value ? tr('Wybierz agenta') : agents ? tr('{name} (niedostępny)', { name }) : name}</option>}
      {named.map((agent) => <option key={agent.agentRef} value={agent.agentRef}>{agentLabel(agent, named, tr)}</option>)}
    </Select>
  );
}

/** Whom a task or a step gives its prompt. */
export type Who = { kind: 'agent'; agentRef: string } | { kind: 'cell'; profileId: string };

const CELL = 'cell:';
const FLOW = 'workflow:';

/** The flows a task with a clock can start instead of an agent; `chosen`: the one it starts now. */
export interface FlowChoice { flows: readonly { id: string; name: string }[]; chosen: string | null; onChoose: (workflowId: string) => void }

/** Agents of a chat and the programs of a terminal cell in one list, each group under its name; `flow` adds the flows. */
export function WhoSelect({ agents, value, flow, onChange, testId }: { agents: readonly AgentEntry[] | null; value: Who; flow?: FlowChoice; onChange: (who: Who) => void; testId: string }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const all = useStore((st) => st.s.profiles);
  const profiles = all.filter(isAgentProfile);
  const named = agents?.map((entry) => namedAgent(entry, settings as ProviderNameSource)) ?? [];
  const flowId = flow?.chosen ?? null;
  const chosen = flowId !== null ? FLOW + flowId : value.kind === 'agent' ? value.agentRef : CELL + value.profileId;
  const isKnown = flowId !== null ? flow?.flows.some(({ id }) => id === flowId) : value.kind === 'agent' ? agents?.some(({ agentRef }) => agentRef === value.agentRef) : profiles.some(({ id }) => id === value.profileId);
  // Not read yet, or gone: the choice stays until the user makes another one.
  let unknown: string;
  if (flowId !== null) unknown = tr('Usunięty przepływ');
  else if (value.kind === 'cell') unknown = all.find(({ id }) => id === value.profileId)?.name ?? tr(value.profileId ? 'Usunięty profil' : 'Wybierz agenta');
  else {
    const name = value.agentRef.slice(value.agentRef.lastIndexOf(':') + 1);
    unknown = !name ? tr('Wybierz agenta') : agents ? tr('{name} (niedostępny)', { name }) : name;
  }
  const profile = flowId === null && value.kind === 'cell' ? profiles.find(({ id }) => id === value.profileId) : undefined;
  return (
    <Select value={chosen} chosenLabel={profile && inTerminal(profile.name, tr)} testId={testId} onChange={({ target: { value: next } }) => {
      if (next.startsWith(FLOW)) flow?.onChoose(next.slice(FLOW.length));
      else onChange(next.startsWith(CELL) ? { kind: 'cell', profileId: next.slice(CELL.length) } : { kind: 'agent', agentRef: next });
    }}>
      {!isKnown && <option value={chosen}>{unknown}</option>}
      {named.length > 0 && <optgroup label={tr('Agenci')}>{named.map((agent) => <option key={agent.agentRef} value={agent.agentRef}>{agentLabel(agent, named, tr)}</option>)}</optgroup>}
      {profiles.length > 0 && <optgroup label={tr('W terminalu')}>{profiles.map(({ id, name }) => <option key={id} value={CELL + id}>{name}</option>)}</optgroup>}
      {flow && flow.flows.length > 0 && <optgroup label={tr('Przepływy')}>{flow.flows.map(({ id, name }) => <option key={id} value={FLOW + id}>{name}</option>)}</optgroup>}
    </Select>
  );
}

/** What the file of the agent says about its model and its effort, in one quiet line; nothing when it says nothing. */
export function ModelLine({ agent, testId }: { agent: AgentEntry | undefined; testId?: string }) {
  if (!agent) return null;
  const provider = providerOf(agent);
  const { model, unimux } = agent.def;
  // As a session of the agent takes them: Claude reads the key of the file itself first.
  const chosen = [provider === 'claude' ? model : null, unimux?.model].find((name) => name && name !== 'inherit');
  const text = [chosen && modelName(provider, chosen), unimux?.effort && effortName(unimux.effort)].filter(Boolean).join(' \u00b7 ');
  return text ? <p className="automation-quiet" data-testid={testId}>{text}</p> : null;
}
