// What the right panel can hold (shared/rightPanel.ts): its tabs and the details over them. `load` brings the content; an entry
// without it is drawn by the view it belongs to (`DetailSlot`, `HistorySlot`), or has nothing to show yet.
// What a detail is asked before it goes (`isDirty`) comes with `showDetail`.
import type { ComponentType } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { RightDetailKind, RightTab } from '../../../shared/rightPanel';
import { FilesPanel } from '../components/FilesPanel';
import { LibraryPanel } from '../library/LibraryPanel';

type Loader = () => Promise<{ default: ComponentType }>;

export interface RightTabEntry {
  title: MessageKey;
  component?: ComponentType;
  load?: Loader;
}

export const RIGHT_TABS: Record<RightTab, RightTabEntry> = {
  // Agent mode code is reached only through import(), so CLI-only users never load it.
  agent: { title: 'Agent', load: () => import('../agent/AgentTab') },
  files: { title: 'Pliki', component: FilesPanel },
  git: { title: 'Git', load: () => import('../components/GitPanel').then((m) => ({ default: m.GitPanel })) },
  history: { title: 'Historia' },
  library: { title: 'Biblioteka', component: LibraryPanel },
  team: { title: 'Zadania' },
};

export interface RightDetailEntry {
  load?: Loader;
  /** It may take the place of the work ("Większy"). */
  canGrow?: true;
}

export const RIGHT_DETAILS: Record<RightDetailKind, RightDetailEntry> = {
  dbValue: { load: () => import('../components/db/ValueDetail'), canGrow: true },
  dbConnection: { load: () => import('../components/db/DbConnectionDetail') },
  redisKey: { canGrow: true },
  sshHost: {},
  sshKey: {},
  sshIdentity: {},
  sshKnownHosts: {},
};
