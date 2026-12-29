// The list of hosts in the place of the server's files: the saved hosts by group with a search. The focus stays in the search:
// the arrow keys move through the rows, Enter connects.
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { userAtEndpoint, type SshHost } from '../../../../shared/ssh';
import { hostRows, type HostRow } from '../../../../shared/sshView';
import { useI18n } from '../../i18n';
import { openNewForm } from '../../shell/formStore';
import { Button, EmptyState, SearchField, SectionLabel } from '../../ui';
import { TreeRow } from '../../ui/TreeRow';
import { HostIcon } from '../ssh/HostIcon';

export function HostPicker({ hosts, currentHostId, onPick, onCancel }: { hosts: SshHost[]; currentHostId: string | null; onPick(hostId: string): void; onCancel?: () => void }) {
  const { tr } = useI18n();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => hostRows(hosts, query, []), [hosts, query]);
  const shown = rows.flatMap((row) => (row.type === 'host' ? [row.host] : []));
  if (!hosts.length) {
    return (
      <EmptyState testId="sftp-picker" className="sftp-center" icon="server" title={tr('Nie masz jeszcze hostów')}
        actions={<Button variant="primary" onClick={() => openNewForm('sshHost')}>{tr('Nowy host')}</Button>} />
    );
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && onCancel) { e.preventDefault(); e.stopPropagation(); onCancel(); return; }
    if (e.key === 'Enter' && shown.length) { e.preventDefault(); onPick(shown[Math.max(0, active)].id); return; }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !shown.length) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(shown.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
    setActive(next);
    list.current?.querySelector(`[data-host-id="${CSS.escape(shown[next].id)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  };
  const option = (host: SshHost) => (
    <TreeRow key={host.id} id={`sftp-host-${host.id}`} testId="sftp-host-option" data-host-id={host.id} name={host.label} second={userAtEndpoint(host)} icon={<HostIcon host={host} />}
      selected={shown[active]?.id === host.id} state={host.id === currentHostId ? <span className="sftp-dot connected" role="img" aria-label={tr('połączono')} /> : undefined}
      onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(host.id)} />
  );
  return (
    <div data-testid="sftp-picker" className="sftp-picker">
      <SearchField testId="sftp-picker-search" className="sftp-picker-search" autoFocus value={query} placeholder={tr('Szukaj')} aria-label={tr('Szukaj')}
        role="combobox" aria-haspopup="tree" aria-expanded={shown.length > 0} aria-controls="sftp-hosts" aria-activedescendant={shown[active] ? `sftp-host-${shown[active].id}` : undefined}
        onChange={(value) => { setQuery(value); setActive(value.trim() ? 0 : -1); }} onKeyDown={onKeyDown} />
      <div ref={list} id="sftp-hosts" role="tree" aria-label={tr('Hosty')} className="sftp-picker-list">
        {byGroup(rows).map((group) => {
          const name = group.head ? group.head.name ?? tr('Bez grupy') : undefined;
          return (
            <div key={group.head?.key ?? ''} role={name ? 'group' : 'presentation'} aria-label={name}>
              {name && <div aria-hidden><SectionLabel testId="sftp-picker-group-name">{name}</SectionLabel></div>}
              {group.hosts.map(option)}
            </div>
          );
        })}
      </div>
      {!shown.length && <p className="sftp-picker-none">{tr('Nic nie pasuje')}</p>}
    </div>
  );
}

type Head = Extract<HostRow, { type: 'group' }>;
/** The rows of the panel as groups: hosts under their heading, or all of them without one. */
function byGroup(rows: readonly HostRow[]): Array<{ head: Head | null; hosts: SshHost[] }> {
  const groups: Array<{ head: Head | null; hosts: SshHost[] }> = [];
  for (const row of rows) {
    if (row.type === 'group') groups.push({ head: row, hosts: [] });
    else {
      if (!groups.length) groups.push({ head: null, hosts: [] });
      groups[groups.length - 1].hosts.push(row.host);
    }
  }
  return groups;
}
