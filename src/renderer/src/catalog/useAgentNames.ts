/** The names of agents where only their refs are known, also of projects that are not open and while Agent mode never was. */
import { useCallback, useEffect, useState } from 'react';
import { agentLabel, namedAgent } from '../../../shared/agentNames';
import { parseAgentRef, type AgentEntry } from '../../../shared/catalog';
import { providerDisplayName, type ProviderNameSource } from '../../../shared/providers';
import { BUILTIN, nameOfAgent } from '../agent/agentDirectory';
import { useI18n } from '../i18n';
import { useStore } from '../store';

const NONE: readonly (readonly AgentEntry[])[] = [];

/** What to call each of `refs`, as the choices of agents do; the name of the file until the files were read and for one that is gone. */
export function useAgentNames(refs: readonly string[]): (agentRef: string) => string {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings) as ProviderNameSource;
  const [lists, setLists] = useState(NONE);
  const own = refs.map(parseAgentRef).filter((parts) => parts !== null && parts.scope !== 'builtin');
  const projects = [...new Set(own.flatMap((parts) => parts?.projectId ?? []))].sort();
  // Every list has the agents outside the projects.
  const wanted = own.length === 0 ? '' : JSON.stringify(projects.length > 0 ? projects : [null]);

  useEffect(() => {
    if (!wanted) return;
    /** An older answer that comes late is dropped. */
    let lastRead = 0;
    const refresh = () => {
      const read = ++lastRead;
      const lists = (JSON.parse(wanted) as (string | null)[]).map((id) => window.mc.catalog.list(id ?? undefined).catch(() => []));
      void Promise.all(lists).then((all) => { if (read === lastRead) setLists(all); });
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => {
      lastRead = -1;
      off();
    };
  }, [wanted]);

  return useCallback((agentRef) => {
    if (agentRef.startsWith(BUILTIN)) return providerDisplayName(agentRef.slice(BUILTIN.length), settings);
    for (const list of lists) {
      const agents = list.map((entry) => namedAgent(entry, settings));
      const agent = agents.find((a) => a.agentRef === agentRef);
      if (agent) return agentLabel(agent, agents, tr);
    }
    return nameOfAgent(agentRef);
  }, [lists, settings, tr]);
}
