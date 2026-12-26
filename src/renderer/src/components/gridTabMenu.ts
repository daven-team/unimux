/** The menu of a grid's tab: six rows, two more for a grid with servers. */
import { agentTargets } from '../../../shared/agentPrompt';
import type { MessageKey } from '../../../shared/i18n';
import type { Project, Tab } from '../../../shared/types';
import { closeTab } from '../actions';
import { openAgentPrompt } from '../agentPrompt';
import { detachKey } from '../detach';
import { gridAgentActions, type GridAgentAction } from '../gridActions';
import { tr } from '../i18n';
import { shortcutText } from '../shortcuts';
import { reconnectAllSsh, reconnectAllTargetsOf } from '../ssh';
import { getS, setUi } from '../store';
import { saveGridAsTemplate } from '../templates';
import type { MenuItem } from '../ui/types';

const AGENT_ACTIONS: Readonly<Record<GridAgentAction['id'], MessageKey>> = {
  interrupt: 'Przerwij', restart: 'Uruchom ponownie', mute: 'Wycisz alerty', unmute: 'Włącz alerty',
};

export function gridTabMenu(project: Project, tab: Tab, onRename: () => void): MenuItem[] {
  const hasAgents = agentTargets(getS()).some((target) => target.tabId === tab.id);
  const ofAll = gridAgentActions(project.id, tab.id).map(({ id, run }) => ({ id: `agents-${id}`, label: tr(AGENT_ACTIONS[id]), onSelect: run }));
  return [
    { id: 'rename', label: tr('Zmień nazwę'), onSelect: onRename },
    ...(hasAgents ? [{ id: 'agents-prompt', label: tr('Wyślij prompt do agentów…'), shortcut: shortcutText('agents.prompt') || undefined, onSelect: () => openAgentPrompt(tab.id) }] : []),
    ...(ofAll.length > 0 ? [{ id: 'agents', label: tr('Wszyscy agenci'), submenu: ofAll }] : []),
    ...(tab.cells.some((cell) => cell.ssh) ? [{ id: 'broadcast', label: tr('Wysyłanie masowe'), onSelect: () => setUi({ modal: { kind: 'broadcast', projectId: project.id, tabId: tab.id } }) }] : []),
    ...(reconnectAllTargetsOf(project.id, tab.id).length > 0 ? [{ id: 'reconnect-ssh', label: tr('Połącz ponownie'), onSelect: () => reconnectAllSsh(project.id, tab.id) }] : []),
    { id: 'save-template', label: tr('Zapisz jako szablon…'), onSelect: () => void saveGridAsTemplate(project.id, tab.id) },
    { id: 'detach', label: tr('Przenieś do nowego okna'), onSelect: () => void detachKey(`grid:${tab.id}`, 'menu') },
    { separator: true },
    { id: 'close', label: tr('Zamknij'), shortcut: shortcutText('tab.close') || undefined, onSelect: () => void closeTab(project.id, tab.id) },
  ];
}
