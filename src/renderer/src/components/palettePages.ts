// The tools and the pages of the rail as rows of the command palette, whether or not they are pinned; the kind names the group.
import type { MessageKey, MessageParams } from '../../../shared/i18n';
import { isHomeTool } from '../../../shared/rightPanel';
import { panelOpenable, RAIL_PAGES, visiblePanels } from '../../../shared/sidebarPanels';
import { panelContext } from '../panelActions';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { getAppMode } from '../shell/appModeActions';
import { openRailPage } from '../shell/railPins';
import type { IconName } from '../ui';
import type { PaletteEntry } from './CommandPalette';

/** The others have an action of their own in the palette ("Panel: Git", "SSH: hosty i klucze" and so on). */
const ICONS: Readonly<Record<string, IconName>> = {
  projects: 'projects', agents: 'agent', files: 'folder', monitor: 'monitor', dashboard: 'dashboard', usage: 'usage',
  workflows: 'workflows', skills: 'skills', gallery: 'layout', mcpServers: 'server',
};

/** The names a page had before it took another one in; they still find it. */
const OLD_NAMES: Readonly<Record<string, readonly MessageKey[]>> = { workflows: ['Harmonogram', 'Przepływy pracy'], mcpServers: ['Serwery MCP'] };

/** Every page that can open now. One of the other mode only says so, as opening it changes the mode. */
export function pageEntries(tr: (key: MessageKey, params?: MessageParams) => string): PaletteEntry[] {
  const ctx = panelContext();
  const mode = getAppMode();
  const panels = visiblePanels(SIDEBAR_PANELS, ctx);
  return RAIL_PAGES.flatMap((page): PaletteEntry[] => {
    const panel = panels.find((p) => p.id === page.id);
    if (!ICONS[page.id] || !panel || !panelOpenable(panel, ctx) || (page.feature && ctx.features?.[page.feature] !== true)) return [];
    const other = page.mode !== 'both' && page.mode !== mode && !isHomeTool(page.id) ? page.mode : null;
    return [{
      kind: tr(page.group === 'tools' ? 'Panel' : 'Strona'), title: tr(panel.label), icon: ICONS[page.id],
      desc: other ? tr(other === 'agent' ? 'W trybie Agent' : 'W trybie CLI') : undefined,
      find: OLD_NAMES[page.id]?.map((key) => tr(key)).join(' '),
      run: () => { openRailPage(page.id); },
    }];
  });
}
