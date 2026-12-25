/** Whom a routine or a step of a workflow gives its prompt: the agents of a project and the CLI profiles. */
import { useEffect, useMemo, useState } from 'react';
import { agentLabel, namedAgent } from '../../../shared/agentNames';
import type { AgentEntry } from '../../../shared/catalog';
import type { ProviderNameSource } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { useI18n } from '../i18n';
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

export function ProfileSelect({ value, onChange, testId }: ChoiceProps) {
  const { tr } = useI18n();
  const all = useStore((st) => st.s.profiles);
  const profiles = all.filter(isAgentProfile);
  return (
    <Select value={value} testId={testId} onChange={(e) => onChange(e.target.value)}>
      {!profiles.some((p) => p.id === value) && <option value={value}>{all.find((p) => p.id === value)?.name ?? tr(value ? 'Usunięty profil' : 'Wybierz profil')}</option>}
      {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
  );
}
