/** The agents that belong to projects other than the active one, for the list of all of them. Only the projects somebody asks for are read. */
import { useEffect, useMemo, useState } from 'react';
import { parseAgentRef, type AgentEntry } from '../../../shared/catalog';
import { agentModeSettingsOf } from '../../../shared/chat';
import { setAgentsElsewhere } from '../agent/agentDirectory';
import { useProviderViews } from '../agent/providerReady';
import { useStore } from '../store';
import { catalogAgents } from './agentFeed';

/** The projects whose agents are among `refs`, as a text: the same ones ask for nothing again. */
export const projectsOf = (refs: Iterable<string>): string => JSON.stringify([...new Set([...refs].flatMap((ref) => parseAgentRef(ref)?.projectId ?? []))].sort());

/** Reads the agents of `wanted` (`projectsOf`) into the list; the active project has a feed of its own (`agentFeed.ts`). */
export function useAgentsElsewhere(wanted: string): void {
  const projects = useStore((st) => st.s.projects);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  const permission = useStore((st) => agentModeSettingsOf(st.s.settings).defaultPermission);
  const views = useProviderViews();
  const [read, setRead] = useState<Readonly<Record<string, readonly AgentEntry[]>>>({});
  const asked = JSON.stringify((JSON.parse(wanted) as string[]).filter((id) => id !== activeProjectId && projects.some((p) => p.id === id)));

  useEffect(() => {
    const ids = JSON.parse(asked) as string[];
    if (ids.length === 0) return;
    /** An older answer that comes late is dropped. */
    let lastRead = 0;
    const refresh = (): void => {
      const reading = ++lastRead;
      for (const id of ids) {
        // The agents last read stay when the app does not answer.
        window.mc.catalog.list(id).then((entries) => {
          if (reading === lastRead) setRead((all) => ({ ...all, [id]: entries.filter((entry) => entry.projectId === id) }));
        }, () => undefined);
      }
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => {
      lastRead++;
      off();
    };
  }, [asked]);

  const agents = useMemo(() => {
    const there = Object.keys(read).filter((id) => id !== activeProjectId && projects.some((p) => p.id === id));
    const found = catalogAgents(there.flatMap((id) => read[id]), views ?? [], permission);
    // Without the providers no agent is known to be ready, and none to be asleep.
    return { found: views ? found : found.map((agent) => ({ ...agent, unknown: true })), read: new Set(there) };
  }, [read, views, permission, projects, activeProjectId]);
  // Until the first answer those of the last time stay.
  const isWaiting = agents.read.size === 0 && asked !== '[]';
  useEffect(() => { if (!isWaiting) setAgentsElsewhere(agents.found, agents.read); }, [agents, isWaiting]);
}
