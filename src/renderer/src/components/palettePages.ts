// The lists on the left, the tools on the right and the pages as rows of the command palette, whether or not they are pinned; the kind names the group.
import type { MessageKey, MessageParams } from '../../../shared/i18n';
import { isHomeTool } from '../../../shared/rightPanel';
import { RAIL_PAGES, visiblePanels } from '../../../shared/sidebarPanels';
import { canOpenTool, openTool, panelContext } from '../panelActions';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { getAppMode, setAppMode } from '../shell/appModeActions';
import { showHome } from '../shell/homes';
import { openRailPage } from '../shell/railPins';
import { RIGHT_TABS } from '../shell/rightRegistry';
import type { IconName } from '../ui';
import type { PaletteEntry } from './CommandPalette';

/** The others have an action of their own in the palette ("Panel: Git", "SSH: hosty i klucze" and so on). */
const ICONS: Readonly<Record<string, IconName>> = {
  projects: 'projects', agents: 'agent', files: 'folder', monitor: 'monitor', dashboard: 'dashboard', usage: 'usage',
  workflows: 'workflows', skills: 'skills', gallery: 'layout', mcpServers: 'server',
};

/** The names a page had before it took another one in; they still find it. */
const OLD_NAMES: Readonly<Record<string, readonly MessageKey[]>> = { workflows: ['Harmonogram', 'Przepływy pracy'], mcpServers: ['Serwery MCP'] };

/** Every one that can open now. The list of the other mode says so, as opening it changes the mode. */
export function pageEntries(tr: (key: MessageKey, params?: MessageParams) => string): PaletteEntry[] {
  const ctx = panelContext();
  const mode = getAppMode();
  const panels = visiblePanels(SIDEBAR_PANELS, ctx);
  return RAIL_PAGES.flatMap(({ id, kind, mode: of, feature }): PaletteEntry[] => {
    const icon = ICONS[id];
    if (!icon || (feature && ctx.features?.[feature] !== true)) return [];
    if (isHomeTool(id)) return canOpenTool(id) ? [{ kind: tr('Panel'), title: tr(RIGHT_TABS[id].title), icon, run: () => { openTool(id); } }] : [];
    const panel = panels.find((p) => p.id === id);
    if (!panel) return [];
    const title = tr(panel.label);
    if (kind === 'view') {
      const page = { kind: tr('Strona'), icon };
      return [
        { ...page, title, find: OLD_NAMES[id]?.map((key) => tr(key)).join(' '), run: () => { openRailPage(id); } },
        // Whoever looks for the skills by their name comes to their half of the page.
        ...(id === 'skills' ? [{ ...page, title: tr('Umiejętności'), run: () => void import('../catalog/views').then(({ openSkillsView }) => openSkillsView()) }] : []),
      ];
    }
    const other = of !== 'both' && of !== mode ? of : null;
    return [{
      kind: tr('Panel'), title, icon, desc: other ? tr(other === 'agent' ? 'W trybie Agent' : 'W trybie CLI') : undefined,
      run: () => { if (other) setAppMode(other); showHome(); },
    }];
  });
}
