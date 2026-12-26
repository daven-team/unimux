// What a cell without a name of its own is called: its header, the lists and every question about it say the same.
import { cellLabel, workingAgents, type WorkingAgent } from '../../shared/agentWork';
import { cellShell, shownProfileName } from '../../shared/profiles';
import { getProfile } from '../../shared/state';
import type { AppState, Cell, ShellKind } from '../../shared/types';
import { nameOfAgent, useDirectory } from './agent/agentDirectory';
import { getS, getUi } from './store';

type Tr = (key: 'Wiersz polecenia') => string;

/** What an own agent is called; until its file was read by that of the file. */
export const ownAgentName = (agentRef: string): string => useDirectory.getState().looks[agentRef]?.name ?? nameOfAgent(agentRef);

/** What runs in a cell that is no SSH cell: its own agent, else its profile, a shell by the one it really runs. */
export function programName(cell: Cell, profiles: AppState['profiles'], shell: ShellKind, tr?: Tr): string {
  if (cell.agentRef) return ownAgentName(cell.agentRef);
  return shownProfileName(getProfile({ profiles } as AppState, cell.profileId), cellShell(cell, shell), tr);
}

/** The title of a cell that is no SSH cell, as its header has it. */
export const cellTitle = (cell: Cell, s: Pick<AppState, 'profiles' | 'settings'>, sessionTitles: Readonly<Record<string, string>>, tr?: Tr): string =>
  cellLabel(cell, sessionTitles, programName(cell, s.profiles, s.settings.shell, tr));

/** The agents among `cellIds` that work now, by the titles of their cells. */
export function workingCells(cellIds: Iterable<string>): WorkingAgent[] {
  const { statuses, sessionTitles } = getUi();
  return workingAgents(getS(), cellIds, statuses, sessionTitles, ownAgentName);
}

/** Draws a component that shows the names of cells again when the file of an agent was read; what it returns changes then. */
export const useAgentFileNames = (isWanted = true): unknown => useDirectory((d) => (isWanted ? d.looks : null));
