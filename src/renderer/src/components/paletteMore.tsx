// The rows of the command palette that the main bundle does not have at hand: the chat threads, the agents a thread can start
// with and the rows of Settings. CommandPalette loads this file with the first letter typed (in Agent mode when it opens), so
// opening the palette in CLI mode loads and asks for nothing. The chat itself is loaded only by a row that opens it.
import { agentLabel } from '../../../shared/agentNames';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import type { AddedRows } from '../../../shared/fuzzy';
import type { MessageKey, MessageParams } from '../../../shared/i18n';
import { withProviderChoices } from '../../../shared/providers';
import type { AppState } from '../../../shared/types';
import { AgentAvatar } from '../agent/AgentAvatar';
import { builtinAgents, isDirectoryRead, listAgents, moodOf, nameOfAgent, unlistedAgent, type AgentSummary } from '../agent/agentDirectory';
import { REQUESTS } from '../agent/chatRequests';
import { contentOf } from '../agent/composerContent';
import { focusComposer } from '../agent/focusComposer';
import { hasUnimuxTools } from '../agent/headerLogic';
import { shownTitle } from '../agent/machineLine';
import { getThread, initThreadIndex, listThreads } from '../agent/threadIndex';
import { askNewAgent } from '../agent/wantedNewChat';
import { catalogAgents } from '../catalog/agentFeed';
import { featureFlags, featureOn } from '../features';
import { openSettings } from '../settings/openSettings';
import { searchableRows, visibleSections } from '../settings/registry';
import { getAppMode, setAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import type { PaletteEntry } from './CommandPalette';


type Translate = (key: MessageKey, params?: MessageParams) => string;

/** How many rows of a kind a query shows at once. */
const MAX_THREADS = 8;
const MAX_AGENTS = 6;
const MAX_SETTINGS = 6;

export interface PaletteSources {
  threads: readonly ChatThread[];
  agents: readonly AgentSummary[];
}

/** The agents of Agent mode; while it was not opened yet, they are read as it reads them. */
export async function readAgents(projectId: string | null): Promise<readonly AgentSummary[]> {
  if (!featureOn('agentMode')) return [];
  if (isDirectoryRead()) return listAgents();
  const [list, entries] = await Promise.all([window.mc.providers.list(), projectId === null ? [] : window.mc.catalog.list(projectId)]);
  const { settings } = getS();
  const views = withProviderChoices(list, settings.providers);
  const own = entries.filter((entry) => entry.projectId === null || entry.projectId === projectId);
  return [...builtinAgents(views), ...catalogAgents(own, views, agentModeSettingsOf(settings).defaultPermission)];
}

/** Agent mode's own state, once Agent mode is what the window shows. */
let chat: typeof import('../agent/agentUi') | null = null;

/** The threads as they are now. */
export async function readThreads(): Promise<readonly ChatThread[]> {
  if (!featureOn('agentMode')) return [];
  // The chat is loaded where it is on the screen: only there one can be asked for something.
  if (getAppMode() === 'agent') chat = await import('../agent/agentUi');
  await initThreadIndex();
  return listThreads();
}

/** What this window knows without asking for anything. */
export function knownSources(): PaletteSources {
  if (!featureOn('agentMode')) return { threads: [], agents: [] };
  return { threads: listThreads(), agents: isDirectoryRead() ? listAgents() : [] };
}

/** Shows a chat that the user picked to write in. */
const inChat = (show: (ui: typeof import('../agent/agentUi')) => void): void => {
  void import('../agent/agentUi').then((ui) => {
    // The palette gave the keyboard back to where it was opened, often a terminal. One that is hidden with the grid still counts
    // for a moment as the field in use, and the composer leaves that alone.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setAppMode('agent');
    show(ui);
    // Also for the chat that was the visible one already: nothing in it changes.
    requestAnimationFrame(focusComposer);
  });
};

/** The open threads, the last used first; `waiting` are those that need the user. */
export function threadEntries({ threads, agents }: PaletteSources, s: AppState, tr: Translate): { all: PaletteEntry[]; waiting: PaletteEntry[] } {
  const waiting: PaletteEntry[] = [];
  const all = threads.flatMap((thread): PaletteEntry[] => {
    // A thread of a removed project cannot be opened.
    const project = s.projects.find((p) => p.id === thread.projectId);
    if (!project) return [];
    const needsYou = thread.needsYou || thread.status === 'needsYou';
    const agent = agents.find((a) => a.agentRef === thread.agentRef);
    const shown = agent ?? unlistedAgent(thread.agentRef, thread.provider, s.settings, s.activeProjectId);
    const name = agent ? agentLabel(agent, agents, tr) : nameOfAgent(thread.agentRef);
    const entry: PaletteEntry = {
      id: `thread:${thread.id}`,
      kind: tr(needsYou ? 'Czeka na Ciebie' : 'Czat'),
      title: shownTitle(thread) || tr('Nowy czat'),
      icon: needsYou ? 'bell' : <AgentAvatar agent={shown} mood={moodOf([thread], shown)} size="xs" />,
      desc: `${name} · ${project.name}`,
      run: () => inChat((ui) => ui.openThread(thread.id)),
    };
    if (needsYou) waiting.push(entry);
    return [entry];
  });
  return { all, waiting: waiting.slice(0, MAX_THREADS) };
}

/** An empty chat with each agent that can work, in the project the user talked to it in last. Nothing starts before the first message. */
function newThreadEntries(agents: readonly AgentSummary[], projectId: string | null, tr: Translate): PaletteEntry[] {
  if (projectId === null) return [];
  return agents.filter((a) => a.ready && !a.broken).map((agent) => ({
    id: `draft:${agent.agentRef}`,
    kind: tr('Akcja'),
    title: tr('Nowy czat z: {agent}', { agent: agentLabel(agent, agents, tr) }),
    icon: <AgentAvatar agent={agent} size="xs" />,
    run: () => inChat((ui) => ui.openDraft(agent.agentRef)),
  }));
}

/** The page of a new agent: one of the added rows, so that a word it shares with an action still finds the action first. */
const newAgentEntries = (projectId: string | null, tr: Translate): PaletteEntry[] =>
  (projectId !== null && featureOn('agentMode') ? [{ kind: tr('Akcja'), title: tr('Nowy agent'), icon: 'agent', run: askNewAgent }] : []);

/** What the agent of the chat on the screen can make of it. The words go into the composer, never over what the user began there. */
function requestEntries(tr: Translate): PaletteEntry[] {
  if (getAppMode() !== 'agent') return [];
  const id = chat?.useAgentUi.getState().visibleThreadId;
  const thread = id ? getThread(id) : undefined;
  if (!thread || thread.archived || !hasUnimuxTools(thread.provider)) return [];
  return REQUESTS.map(({ id: request, label, icon, text }) => ({
    id: `request:${request}`,
    kind: tr('Akcja'),
    title: tr(label),
    icon,
    run: () => inChat((ui) => ui.useAgentUi.setState({ composerSeed: { key: thread.id, text: [contentOf(thread.id).text.trimEnd(), tr(text)].filter(Boolean).join('\n\n') } })),
  }));
}

/** The sections of Settings and their rows. The rows of the shortcuts are left out: they have the names of the actions. */
export function settingsEntries(tr: Translate): PaletteEntry[] {
  const kind = tr('Ustawienia');
  return visibleSections({ state: getS(), flags: featureFlags(), platform: window.mc.platform }).flatMap((section) => {
    const title = tr(section.titleKey);
    const rows = searchableRows([{ ...section, rows: section.id === 'shortcuts' ? [] : section.rows.filter((row) => row.titleKey !== section.titleKey) }]);
    return [
      { kind, title, icon: section.icon, staysInSettings: true, run: () => openSettings(section.id) },
      ...rows.map((row): PaletteEntry => {
        // Two rows of one name (the 5-hour limit of the switcher and of the warnings) also say what they belong to.
        const isDouble = rows.some((other) => other !== row && other.titleKey === row.titleKey);
        const about = isDouble ? row.descriptionKey ?? row.keywords?.[0] : undefined;
        return {
          kind,
          title: tr(row.titleKey),
          icon: section.icon,
          desc: about ? `${title} · ${tr(about)}` : title,
          find: row.keywords?.map((key) => tr(key)).join(' '),
          staysInSettings: true,
          run: () => openSettings(section.id, { row: row.rowId }),
        };
      }),
    ];
  });
}

/** The groups a query looks through besides the rows the palette always has. */
export function moreRows(threads: PaletteEntry[], { agents }: PaletteSources, settings: PaletteEntry[], projectId: string | null, tr: Translate): AddedRows<PaletteEntry>[] {
  return [
    { rows: threads, limit: MAX_THREADS },
    { rows: requestEntries(tr), limit: REQUESTS.length },
    { rows: newAgentEntries(projectId, tr), limit: 1 },
    { rows: newThreadEntries(agents, projectId, tr), limit: MAX_AGENTS },
    { rows: settings, limit: MAX_SETTINGS },
  ];
}
