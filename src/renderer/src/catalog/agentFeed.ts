/** Brings the agents the user defined into the list of Agent mode. */
import { useEffect, useMemo, useState } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import { agentModeSettingsOf, type PermissionLevel } from '../../../shared/chat';
import type { ProviderView } from '../../../shared/providers';
import { setCatalogAgents, setNewAgentHandler, type AgentSummary } from '../agent/agentDirectory';
import { faceColor, faceOf, jobOf, startersOf } from '../agent/agentFace';
import { useStore } from '../store';
import { openAgentEditor } from './agentEditorHost';
import { agentModel, agentName, formFromEntry, hexColor, isReadable, shownName } from './agentForm';

/** Every agent with a file; the built-in ones come with the providers. */
export function catalogAgents(entries: readonly AgentEntry[], views: readonly ProviderView[], defaultPermission: PermissionLevel): AgentSummary[] {
  return entries.filter((entry) => entry.scope !== 'builtin').map((entry) => {
    const form = formFromEntry(entry, { provider: 'claude', permission: defaultPermission });
    const { provider, color, icon, scope, permission } = form;
    const fileName = agentName(entry);
    // What was read of a broken file is never shown as its content.
    const { description, color: claudeColor, unimux } = isReadable(entry) ? entry.def : { description: '', color: null, unimux: null };
    const view = views.find((v) => v.id === provider);
    return {
      agentRef: entry.agentRef,
      name: shownName(entry),
      provider,
      color: faceColor(hexColor(color), claudeColor, fileName),
      face: faceOf(icon, fileName, description),
      job: jobOf(unimux?.title, description),
      starters: startersOf(unimux?.starters),
      builtin: false,
      ready: view !== undefined && view.enabled && view.agentReady,
      scope,
      model: agentModel(form) || null,
      effort: unimux?.effort ?? null,
      permission,
      broken: !entry.editable,
    };
  });
}

/** Keeps the list in step with the agent files of the active project, and lets it make new ones. */
export function useCatalogFeed(views: readonly ProviderView[]): void {
  const projectId = useStore((st) => st.s.activeProjectId);
  const permission = useStore((st) => agentModeSettingsOf(st.s.settings).defaultPermission);
  const [read, setRead] = useState<{ projectId: string; entries: readonly AgentEntry[] } | null>(null);

  useEffect(() => {
    if (projectId === null) return;
    /** An older answer that comes late is dropped. */
    let lastRead = 0;
    const refresh = () => {
      const reading = ++lastRead;
      // The agents last read stay when the app does not answer.
      window.mc.catalog.list(projectId).then((list) => { if (reading === lastRead) setRead({ projectId, entries: list }); }, () => undefined);
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    setNewAgentHandler(() => openAgentEditor({ projectId }));
    return () => {
      lastRead++;
      off();
      setNewAgentHandler(null);
    };
  }, [projectId]);

  // Until the new project answered, the agents of the one before are not its own.
  const agents = useMemo(
    () => catalogAgents((read?.entries ?? []).filter((entry) => entry.projectId === null || entry.projectId === projectId), views, permission),
    [read, views, projectId, permission],
  );
  const isRead = read?.projectId === projectId;
  useEffect(() => setCatalogAgents(agents, isRead), [agents, isRead]);
}
