/** What a cell that waits is called and where it is, for the group of those who need the user and for the palette. */
import { cellLabel } from '../../../shared/agentWork';
import { cellOwners } from '../../../shared/detached';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { sshHeaderName } from '../../../shared/ssh';
import { getProfile } from '../../../shared/state';
import type { AppState, CliKind } from '../../../shared/types';
import type { WaitingEntry } from '../../../shared/waiting';
import type { useI18n } from '../i18n';

export interface WaitingRow { label: string; tab: string; project: string; agent: CliKind | 'ssh'; detached: boolean }

/** Null when the cell is gone. `detached`: a window of its own has it. */
export function waitingRowInfo(
  s: Pick<AppState, 'projects' | 'profiles' | 'settings' | 'sshHosts' | 'detachedWindows'>, { projectId, tabId, cellId }: Pick<WaitingEntry, 'projectId' | 'tabId' | 'cellId'>,
  sessionTitles: Record<string, string>, tr: ReturnType<typeof useI18n>['tr'], owners: ReturnType<typeof cellOwners>,
): WaitingRow | null {
  const project = s.projects.find((p) => p.id === projectId);
  const tab = project?.tabs.find((t) => t.id === tabId);
  const cell = tab?.cells.find((c) => c.id === cellId);
  if (!project || !tab || !cell) return null;
  const profile = getProfile(s as AppState, cell.profileId);
  const host = cell.ssh ? s.sshHosts.find((h) => h.id === cell.ssh!.hostId) : undefined;
  const label = cell.ssh
    ? sshHeaderName(cell.name) || host?.label || tr('Host usunięty')
    : cellLabel(cell, sessionTitles, shownProfileName(profile, cellShell(cell, s.settings.shell), tr));
  return { label, tab: tab.name, project: project.name, agent: cell.ssh ? 'ssh' : profile.cli, detached: owners.has(cell.id) };
}
