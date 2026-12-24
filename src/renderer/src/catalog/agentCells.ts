/** Catalog agents in CLI cells: starting one, and what a cell's menu offers. Part of the main window, so it stays small. */
import { agentMark, namedAgent } from '../../../shared/agentNames';
import type { AgentEntry } from '../../../shared/catalog';
import { layoutForCount } from '../../../shared/layout';
import { ensureProviderProfile } from '../../../shared/profiles';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { activeTab, addCell, addTab, findCell, updateCell } from '../../../shared/state';
import type { Cell, Profile } from '../../../shared/types';
import { changeCellProfile, focusCell, restartCell } from '../actions';
import { nameOfAgent } from '../agent/agentDirectory';
import { tr } from '../i18n';
import { getS, toast, update } from '../store';
import type { MenuItem } from '../ui/types';

const MAX_CELLS = 20;
/** A menu does not wait longer for the agents; it then shows the ones last read. */
const LIST_WAIT_MS = 400;

/** Whether the provider can run in a cell; one the user defined is taken to. */
export const hasCliMode = (provider: ProviderId): boolean => PROVIDER_REGISTRY.find((p) => p.id === provider)?.hasCliMode !== false;

/** The profile a cell of the provider starts with: the one named after it, else its first; `null` without one or without a CLI mode. */
export function profileForProvider(profiles: readonly Profile[], provider: ProviderId): string | null {
  if (!hasCliMode(provider)) return null;
  const own = profiles.filter((p) => p.cli === provider);
  return (own.find((p) => p.id === provider) ?? own[0])?.id ?? null;
}

/** The same, after making the profile of a provider that is on but has none any more. */
function ensureProfile(provider: ProviderId): string | null {
  const isOn = provider === 'claude' || provider === 'codex' || getS().settings.providers?.[provider]?.enabled === true;
  if (isOn && !profileForProvider(getS().profiles, provider)) update((s) => ensureProviderProfile(s, provider));
  return profileForProvider(getS().profiles, provider);
}

/** The provider the agent runs on; `null`, said in a toast, when it cannot start. */
async function readProvider(agentRef: string, projectId: string): Promise<ProviderId | null> {
  const result = await window.mc.catalog.launchSpec(agentRef, projectId).catch(() => null);
  if (result?.ok) return result.spec.provider;
  toast(tr('Nie można uruchomić agenta {name}: jego pliku nie ma albo jest nieprawidłowy.', { name: cellAgentName(agentRef) }), 'error');
  return null;
}

/** Starts the agent in a new conversation: in the cell given, else in a new cell of the project's active grid. Whether it could. */
export async function startAgentInCell(agentRef: string, projectId: string, target?: { cellId: string }): Promise<boolean> {
  const provider = await readProvider(agentRef, projectId);
  if (provider === null) return false;
  const profileId = ensureProfile(provider);
  if (profileId === null) {
    toast(tr('Dostawca {name} nie ma trybu CLI albo jest wyłączony.', { name: providerDisplayName(provider, getS().settings) }), 'error');
    return false;
  }
  if (target) {
    const cell = findCell(getS(), target.cellId)?.cell;
    if (!cell || cell.ssh) return false;
    changeCellProfile(cell.id, profileId, agentRef);
    return true;
  }
  const projectOf = () => getS().projects.find((p) => p.id === projectId) ?? null;
  const project = projectOf();
  if (!project) return false;
  const tab = activeTab(project);
  if (tab && tab.cells.length >= MAX_CELLS) {
    toast(tr('Siatka ma już maksymalnie 20 komórek'), 'error');
    return false;
  }
  update((s) => (tab
    ? addCell(s, projectId, tab.id, profileId, { agentRef })
    : addTab(s, projectId, { layout: layoutForCount(1), cells: [{ profileId, agentRef }] })));
  const cell = activeTab(projectOf())?.cells.at(-1);
  if (!cell) return false;
  focusCell(cell.id);
  return true;
}

/** The cell's CLI starts again without the agent; its conversation goes on. */
function dropAgent(cellId: string): void {
  update((s) => updateCell(s, cellId, { agentRef: undefined }));
  restartCell(cellId, findCell(getS(), cellId)?.cell.session ? 'resume' : 'new');
}

/** An agent a cell can start as. */
export interface CellAgent {
  agentRef: string;
  name: string;
  /** Tells agents of the same name apart. */
  place?: string;
}

const runsIn = ({ def }: AgentEntry): ProviderId => def.unimux?.provider ?? 'claude';

/** The user's agents that run in a cell, by name; the built-in ones are the profiles the menu offers anyway. */
export function agentsForCells(entries: readonly AgentEntry[]): CellAgent[] {
  const own = entries.filter((entry) => entry.scope !== 'builtin' && entry.editable && hasCliMode(runsIn(entry)));
  const { settings } = getS();
  const all = entries.map((entry) => namedAgent(entry, settings));
  return own
    .map((entry) => namedAgent(entry, settings))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((agent) => {
      const place = agentMark(agent, all, tr);
      return { agentRef: agent.agentRef, name: agent.name, ...(place === null ? {} : { place }) };
    });
}

const lastRead = new Map<string, CellAgent[]>();

/** The name the menu of a cell or the list of agents showed. */
const cellAgentName = (agentRef: string): string => [...lastRead.values()].flat().find((a) => a.agentRef === agentRef)?.name ?? nameOfAgent(agentRef);

/** The agents for a cell of the project, now: a slow answer is for the next menu. */
export async function cellAgents(projectId: string): Promise<CellAgent[]> {
  const read = window.mc.catalog.list(projectId).then((entries) => { lastRead.set(projectId, agentsForCells(entries)); }, () => undefined);
  await Promise.race([read, new Promise((resolve) => { setTimeout(resolve, LIST_WAIT_MS); })]);
  return lastRead.get(projectId) ?? [];
}

/** "Uruchom agenta w tej komórce" of a cell's menu; nothing without agents to choose from or to drop. */
export function agentCellItems(cell: Pick<Cell, 'id' | 'agentRef'>, projectId: string, agents: readonly CellAgent[]): MenuItem[] {
  if (agents.length === 0 && !cell.agentRef) return [];
  return [{
    id: 'agent',
    label: tr('Uruchom agenta w tej komórce'),
    testId: 'cell-agent',
    submenu: [
      ...(agents.length > 0 ? [{ header: tr('Nowa rozmowa') }] : []),
      ...agents.map(({ agentRef, name, place }): MenuItem => ({
        id: agentRef, label: name, shortcut: place, checked: agentRef === cell.agentRef, testId: 'cell-agent-item',
        onSelect: () => void startAgentInCell(agentRef, projectId, { cellId: cell.id }),
      })),
      ...(cell.agentRef && agents.length > 0 ? [{ separator: true } satisfies MenuItem] : []),
      ...(cell.agentRef ? [{ id: 'none', label: tr('Bez agenta'), testId: 'cell-agent-none', onSelect: () => dropAgent(cell.id) } satisfies MenuItem] : []),
    ],
  }];
}
