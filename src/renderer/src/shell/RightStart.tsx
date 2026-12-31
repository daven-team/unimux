// What the right panel says beside a chat while nothing is open in it: the few places a chat has there, each a quiet row.
// Only what exists in this app and in this chat has one.
import { useI18n } from '../i18n';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { useStore } from '../store';
import { Icon } from '../ui/Icon';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import { openRailView } from './railView';
import { openRight, useFrame, useRightPanel } from './rightPanelStore';
import { RIGHT_TABS, tabTitle } from './rightRegistry';

/** The page with all threads (shared/sidebarPanels.ts): it has a row once the app has it. */
const THREADS = 'threads';

export function RightStart() {
  const { tr } = useI18n();
  const tabs = useFrame((frame) => frame.view.tabs);
  const isGroupChat = useRightPanel((st) => st.isGroupChat);
  const hasProject = useStore((st) => st.s.activeProjectId !== null);
  const threads = SIDEBAR_PANELS.find((panel) => (panel.id as string) === THREADS);
  const tab = (id: 'browser' | 'files' | 'agent') => tabs.includes(id) && (
    <Item key={id} testId={`right-start-${id}`} media={<Icon name={RIGHT_TABS[id].icon} size={20} />} title={tr(tabTitle(id, isGroupChat))} onClick={() => openRight(id, true)} />
  );
  return (
    <PanelList ariaLabel={tr('Otwórz')} className="right-start">
      {tab('browser')}
      {hasProject && tab('files')}
      {threads && <Item testId="right-start-threads" media={threads.icon()} title={tr(threads.label)} onClick={() => openRailView(threads.id)} />}
      {tab('agent')}
    </PanelList>
  );
}
