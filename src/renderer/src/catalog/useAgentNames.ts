/** The names of agents where only their refs are known, also of projects that are not open and while Agent mode never was. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { agentLabel, namedAgent, type NamedAgent } from '../../../shared/agentNames';
import { parseAgentRef, type AgentEntry } from '../../../shared/catalog';
import { providerDisplayName, type ProviderNameSource } from '../../../shared/providers';
import { BUILTIN, nameOfAgent } from '../agent/agentDirectory';
import { tr as trNow, useI18n } from '../i18n';
import { getS, useStore } from '../store';

type Lists = readonly (readonly AgentEntry[])[];
type Project = { id: string; name: string };
type Tr = ReturnType<typeof useI18n>['tr'];

const NONE: Lists = [];

/** The projects whose lists have the agents of `refs`, as a text; '' when no file has to be read. */
function listsFor(refs: readonly string[]): string {
  const own = refs.map(parseAgentRef).filter((parts) => parts !== null && parts.scope !== 'builtin');
  const projects = [...new Set(own.flatMap((parts) => parts?.projectId ?? []))].sort();
  // Every list has the agents outside the projects.
  return own.length === 0 ? '' : JSON.stringify(projects.length > 0 ? projects : [null]);
}

const readLists = (wanted: string): Promise<Lists> =>
  Promise.all((JSON.parse(wanted) as (string | null)[]).map((id) => window.mc.catalog.list(id ?? undefined).catch(() => [])));

/** The agents of all lists, each once. */
function namedIn(lists: Lists, settings: ProviderNameSource, projects: readonly Project[]): readonly NamedAgent[] {
  const projectOf = (entry: AgentEntry) => (lists.length > 1 ? projects.find((p) => p.id === entry.projectId)?.name : undefined);
  const named = lists.flat().map((entry): [string, NamedAgent] => [entry.agentRef, { ...namedAgent(entry, settings), project: projectOf(entry) }]);
  return [...new Map(named).values()];
}

function nameIn(agents: readonly NamedAgent[], agentRef: string, settings: ProviderNameSource, tr: Tr): string {
  if (agentRef.startsWith(BUILTIN)) return providerDisplayName(agentRef.slice(BUILTIN.length), settings);
  const agent = agents.find((a) => a.agentRef === agentRef);
  return agent ? agentLabel(agent, agents, tr) : nameOfAgent(agentRef);
}

/** What to call each of `refs`, as the choices of agents do; the name of the file until the files were read and for one that is gone. */
export function useAgentNames(refs: readonly string[]): (agentRef: string) => string {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings) as ProviderNameSource;
  const projects = useStore((st) => st.s.projects) as readonly Project[];
  const [lists, setLists] = useState(NONE);
  const wanted = listsFor(refs);

  useEffect(() => {
    if (!wanted) return;
    /** An older answer that comes late is dropped. */
    let lastRead = 0;
    const refresh = () => {
      const read = ++lastRead;
      void readLists(wanted).then((all) => { if (read === lastRead) setLists(all); });
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => {
      lastRead = -1;
      off();
    };
  }, [wanted]);

  const agents = useMemo(() => namedIn(lists, settings, projects), [lists, settings, projects]);
  return useCallback((agentRef) => nameIn(agents, agentRef, settings, tr), [agents, settings, tr]);
}

/** The same once, outside React. */
export async function readAgentNames(refs: readonly string[]): Promise<string[]> {
  const wanted = listsFor(refs);
  const lists = wanted ? await readLists(wanted) : NONE;
  const { settings, projects } = getS();
  const agents = namedIn(lists, settings, projects);
  return refs.map((agentRef) => nameIn(agents, agentRef, settings, trNow));
}
