// The list of recently used tabs while Ctrl+Tab is held (1.1.1, renderer/tabSwitcher.ts): icons and names, newest first, the
// chosen one marked. It shows only after a short hold; a quick tap switches without it.
import { useEffect, type CSSProperties } from 'react';
import { gridTabLabels, parseWorkspaceKey } from '../../../shared/workspaceOrder';
import type { NewFormKind } from '../../../shared/rightPanel';
import { NEW_FORMS } from '../shell/formRegistry';
import { stripTabColor } from '../../../shared/tabStrip';
import { describeLayout } from '../../../shared/layout';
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

export function TabSwitcher() {
  const { tr } = useI18n();
  useEffect(() => startTabTracking(), []);
  const visible = useTabSwitcher((st) => st.visible);
  const order = useTabSwitcher((st) => st.order);
  const index = useTabSwitcher((st) => st.index);
  const projects = useStore((st) => st.s.projects);
  const documents = useFileStore((st) => (visible ? st.documents : null));
  if (!visible || !order.length) return null;
  const labels = gridTabLabels(projects);
  const rows = order.map((key) => {
    const target = parseWorkspaceKey(key);
    if (target?.kind === 'settings') return { key, icon: <Icon name="settings" />, name: tr('Ustawienia'), place: '', color: null };
    if (target?.kind === 'sftp') return { key, icon: <Icon name="server" />, name: sftpTitle(), place: '', color: null };
    if (target?.kind === 'form') return { key, icon: <Icon name="plus" />, name: tr(NEW_FORMS[target.id as NewFormKind].title), place: '', color: null };
    if (target?.kind === 'grid') {
      const project = projects.find((p) => p.tabs.some((t) => t.id === target.id));
      const tab = project?.tabs.find((t) => t.id === target.id);
      return { key, icon: <Icon name="grid" />, name: labels.get(target.id) ?? tab?.name ?? '?', place: [project?.name, tab ? describeLayout(tab.layout) : ''].filter(Boolean).join(' · '), color: stripTabColor({ project }) };
    }
    const doc = target?.kind === 'file' ? documents?.find((d) => d.id === target.id) : undefined;
    const project = doc?.projectId ? projects.find((p) => p.id === doc.projectId) : undefined;
    const icon = doc?.redis ? <Icon name="database" /> : doc?.db ? <Icon name="table" /> : doc?.note ? <Icon name="note" /> : <FileIcon name={doc?.name ?? ''} />;
    return { key, icon, name: doc?.name ?? '?', place: [project?.name, doc && !doc.db && !doc.redis && !doc.note ? doc.relativePath : ''].filter(Boolean).join(' · '), color: stripTabColor({ project }) };
  });
  return (
    <Dialog open onClose={cancelTabSwitch} title={tr('Ostatnio używane karty')} hideTitle size="md" initialFocus={KEEP_FOCUS} testId="dialog-tab-switcher" className="tabsw-dialog">
      <div className="tabsw-head">{tr('Ostatnio używane karty')}</div>
      <PanelList role="listbox" ariaLabel={tr('Ostatnio używane karty')} testId="tab-switcher" className="tabsw-list">
        {rows.map((row, i) => (
          <Item key={row.key} data-tab-key={row.key} testId="tab-switcher-row" selected={i === index}
            media={(
              <span className="tabsw-media">
                <span className="tabsw-chip" data-user-color="" aria-hidden="true" style={row.color ? ({ '--tabsw-color': row.color } as CSSProperties) : undefined} />
                {row.icon}
              </span>
            )}
            title={<span data-testid="tab-switcher-name">{row.name}</span>}
            description={row.place || undefined}
            onMouseDown={(e) => { e.preventDefault(); commitTabSwitch(row.key); }} />
        ))}
      </PanelList>
      <div className="tabsw-foot">{tr('Puść klawisz, aby przejść · Esc anuluje')}</div>
    </Dialog>
  );
}
