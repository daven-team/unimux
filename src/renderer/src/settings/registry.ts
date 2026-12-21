// The Settings section registry (1.3.0): one entry per section with its title, icon, nav group, lazy component and the
// rows the search finds without rendering the section. Section owners append their entry to SETTINGS_SECTIONS; the
// Settings page sorts the sections by SETTINGS_SECTION_ORDER.

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { FeatureId } from '../../../shared/features';
import type { MessageKey } from '../../../shared/i18n';
import type { SearchableRow } from '../../../shared/settingsSearch';
import type { IconName } from '../ui/icons/registry';

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'terminal'
  | 'alerts'
  | 'providers'
  | 'agents'
  | 'agentMode'
  | 'skills'
  | 'mcpServers'
  | 'dashboard'
  | 'schedule'
  | 'usage'
  | 'shortcuts'
  | 'ssh';

/** One searchable row of a section; `platform` keeps a row to Windows or macOS only. */
export interface SettingsRowDef {
  id: string;
  titleKey: MessageKey;
  descriptionKey?: MessageKey;
  keywords?: MessageKey[];
  platform?: 'win' | 'mac';
}

export interface SettingsSectionDef {
  id: SettingsSectionId;
  titleKey: MessageKey;
  icon: IconName;
  group: 'app' | 'agents' | 'connections';
  component: LazyExoticComponent<ComponentType>;
  rows: SettingsRowDef[];
  /** The section is shown only while this feature is on. */
  feature?: FeatureId;
}

/** Nav order: the `app` group, then `agents`, then `connections`. */
export const SETTINGS_SECTION_ORDER: readonly SettingsSectionId[] = [
  'general',
  'appearance',
  'terminal',
  'alerts',
  'shortcuts',
  'providers',
  'agents',
  'agentMode',
  'skills',
  'mcpServers',
  'dashboard',
  'schedule',
  'usage',
  'ssh',
];

/** The nav icon of every section. */
export const SETTINGS_SECTION_ICONS: Readonly<Record<SettingsSectionId, IconName>> = {
  general: 'settings',
  appearance: 'palette',
  terminal: 'terminal',
  alerts: 'bell',
  shortcuts: 'keyboard',
  providers: 'plug',
  agents: 'users',
  agentMode: 'chat',
  skills: 'sparkle',
  mcpServers: 'server',
  dashboard: 'layout',
  schedule: 'clock',
  usage: 'chart',
  ssh: 'key',
};

/** Every section of Settings; section owners append their entry here (the other sections are still to move onto the registry). */
export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    id: 'providers', titleKey: 'Dostawcy', icon: SETTINGS_SECTION_ICONS.providers, group: 'agents',
    component: lazy(() => import('../providers/ProvidersSection')),
    rows: [
      { id: 'default', titleKey: 'Domyślny dostawca', descriptionKey: 'Nowe komórki i nowi agenci zaczynają od tego dostawcy.', keywords: ['Model'] },
      { id: 'connected', titleKey: 'Połączeni' },
      { id: 'others', titleKey: 'Inni dostawcy' },
      { id: 'custom', titleKey: 'Własne polecenia i punkty końcowe' },
    ],
  },
];

/** The rows of the sections as the search sees them, without the rows of the other platform. */
export function searchableRows(sections: readonly SettingsSectionDef[], platform: 'win32' | 'darwin'): SearchableRow[] {
  const other = platform === 'darwin' ? 'win' : 'mac';
  const rows: SearchableRow[] = [];
  for (const section of sections) {
    for (const row of section.rows) {
      if (row.platform === other) continue;
      rows.push({
        sectionId: section.id,
        sectionTitleKey: section.titleKey,
        rowId: row.id,
        titleKey: row.titleKey,
        ...(row.descriptionKey ? { descriptionKey: row.descriptionKey } : {}),
        ...(row.keywords?.length ? { keywords: row.keywords } : {}),
      });
    }
  }
  return rows;
}
