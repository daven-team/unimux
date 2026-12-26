// The list of recently used tabs while Ctrl+Tab is held (1.1.1, renderer/tabSwitcher.ts): faces and icons with names, newest first,
// the chosen one marked. It shows only after a short hold; a quick tap switches without it.
import { useEffect, type ReactNode } from 'react';
import { gridTabLabels, parseWorkspaceKey } from '../../../shared/workspaceOrder';
import type { NewFormKind } from '../../../shared/rightPanel';
import { NEW_FORMS } from '../shell/formRegistry';
import { useOpenChats } from '../shell/openChats';
import { useFileStore } from '../files';
import { useI18n } from '../i18n';
import { sftpTitle } from '../sftp';
import { useStore } from '../store';
import { cancelTabSwitch, commitTabSwitch, startTabTracking, useTabSwitcher } from '../tabSwitcher';
import { FileIcon } from './FileIcon';
import { Dialog, Icon, Item, PanelList } from '../ui';
import './tabSwitcher.css';

/**
 * The dialog leaves the keyboard focus where it is (the terminal, an editor): the switch is driven by window key listeners
 * (renderer/tabSwitcher.ts), and a key that ends it must still reach what had the focus.
 */
const KEEP_FOCUS = { get current() { return document.activeElement instanceof HTMLElement ? document.activeElement : null; } };

interface Row {
  icon: ReactNode;
  name: ReactNode;
  /** Where it is, when the name alone does not say it. */
  place?: string;
}

export function TabSwitcher() {
  const { tr } = useI18n();
  useEffect(() => startTabTracking(), []);
  const visible = useTabSwitcher((st) => st.visible);
  const order = useTabSwitcher((st) => st.order);
  const index = useTabSwitcher((st) => st.index);
  const projects = useStore((st) => st.s.projects);
  const documents = useFileStore((st) => (visible ? st.documents : null));
  const { chats, parts } = useOpenChats();
  if (!visible || !order.length) return null;
  const labels = gridTabLabels(projects);
  const projectName = (id: string | undefined) => (projects.length > 1 ? projects.find((p) => p.id === id)?.name : undefined);
  const rowOf = (key: string): Row => {
    const chat = chats.find((c) => c.key === key);
    if (chat && parts) return { icon: <parts.Face chatKey={key} />, name: <parts.Title chatKey={key} />, place: chat.place };
    const target = parseWorkspaceKey(key);
    if (target?.kind === 'settings') return { icon: <Icon name="settings" />, name: tr('Ustawienia') };
    if (target?.kind === 'sftp') return { icon: <Icon name="server" />, name: sftpTitle() };
    if (target?.kind === 'form') return { icon: <Icon name="plus" />, name: tr(NEW_FORMS[target.id as NewFormKind].title) };
    if (target?.kind === 'grid') {
      const project = projects.find((p) => p.tabs.some((t) => t.id === target.id));
      return { icon: <Icon name="grid" />, name: labels.get(target.id) ?? '?', place: projectName(project?.id) };
    }
    const doc = target?.kind === 'file' ? documents?.find((d) => d.id === target.id) : undefined;
    const icon = doc?.redis ? <Icon name="database" /> : doc?.db ? <Icon name="table" /> : doc?.note ? <Icon name="note" /> : <FileIcon name={doc?.name ?? ''} />;
    // Two files of one name are told apart by their folders.
    const isNamedTwice = !!doc && !doc.db && !doc.redis && !doc.note && documents!.some((d) => d.id !== doc.id && d.name === doc.name && order.includes(`file:${d.id}`));
    return { icon, name: doc?.name ?? '?', place: isNamedTwice ? doc.relativePath : projectName(doc?.projectId) };
  };
  return (
    <Dialog open onClose={cancelTabSwitch} title={tr('Ostatnio używane karty')} hideTitle size="md" initialFocus={KEEP_FOCUS} testId="dialog-tab-switcher" className="tabsw-dialog">
      <PanelList role="listbox" ariaLabel={tr('Ostatnio używane karty')} testId="tab-switcher" className="tabsw-list">
        {order.map((key, i) => {
          const { icon, name, place } = rowOf(key);
          return (
            <Item key={key} data-tab-key={key} testId="tab-switcher-row" selected={i === index} media={<span className="tabsw-media">{icon}</span>}
              title={<span data-testid="tab-switcher-name">{name}</span>} description={place}
              onMouseDown={(e) => { e.preventDefault(); commitTabSwitch(key); }} />
          );
        })}
      </PanelList>
    </Dialog>
  );
}
