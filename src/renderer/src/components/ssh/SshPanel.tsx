// The SSH tool on the left: the saved hosts in groups, or the keys with the identities. A click picks a host, a double click, Enter
// or the plug in its row connects a cell of the grid to it; Ctrl+click and Shift+click take several, which open as a grid. A key
// or an identity opens in the right panel, like a host behind its pencil.
import { memo, useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { userAtEndpoint, type SshHost, type SshKeyInfo } from '../../../../shared/ssh';
import { identityCredential, identityCredentialText, type SshIdentity } from '../../../../shared/sshIdentity';
import { clickSelect, selectedText } from '../../../../shared/sftpView';
import { ctrlPick, hostRows, hostTileState, visibleSelection, type HostRow, type HostTileState, type SshSection } from '../../../../shared/sshView';
import { duplicateSshHost, updateSshHost } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { openSftp } from '../../sftp';
import { openNewForm } from '../../shell/formStore';
import { confirmRemoveSshHost, openHostInCell, openHostsAsGrid } from '../../ssh';
import { openSshDetail, useSshDetail } from '../../sshDetails';
import { useSshStore } from '../../sshStore';
import { askText, toast, update, useStore } from '../../store';
import { Button, Icon, IconButton, SearchField, SegmentedControl } from '../../ui';
import { openMenu } from '../../ui/ContextMenu';
import { FootBar } from '../../ui/FootBar';
import { TreeRow } from '../../ui/TreeRow';
import { PanelEmpty } from '../PanelEmpty';
import { StatusMark } from '../StatusMark';
import { HostIcon } from './HostIcon';
import { NotKept } from './NotKept';
import { keyName } from './keyType';
import { foldGroup, useSshPanel } from './panelRows';
import './sshPanel.css';

const STATE_LABEL: Record<HostTileState, MessageKey> = { waiting: 'Ma pytanie', connected: 'połączono', connecting: 'łączenie…', error: 'błąd połączenia', idle: 'rozłączono' };
const STATE_MARK = { waiting: 'ask', connecting: 'working', error: 'error' } as const;

type KeyRow =
  | { type: 'heading'; key: string; name: MessageKey }
  | { type: 'key'; key: string; info: SshKeyInfo }
  | { type: 'identity'; key: string; identity: SshIdentity };
type Row = HostRow | KeyRow;

const canPick = (row: Row): boolean => row.type !== 'heading';
const setQuery = (query: string): void => useSshPanel.setState({ query });
const setChosen = (chosen: readonly string[]): void => useSshPanel.setState({ chosen });
const setByKey = (isByKey: boolean): void => useSshPanel.setState({ isByKey });

export const SshPanel = memo(function SshPanel() {
  const { tr } = useI18n();
  const section = useSshStore((st) => st.section);
  const vault = useSshStore((st) => st.vault);
  const sessions = useSshStore((st) => st.sessions);
  const prompts = useSshStore((st) => st.prompts);
  const hosts = useStore((st) => st.s.sshHosts);
  const identities = useStore((st) => st.s.sshIdentities);
  const projects = useStore((st) => st.s.projects);
  const cells = useMemo(() => projects.flatMap((p) => p.tabs.flatMap((t) => t.cells)), [projects]);
  const shownDetail = useSshDetail((st) => (st.open ? `${st.open.kind}:${st.open.id}` : null));
  const { picked, isByKey, query, chosen, folded } = useSshPanel();
  // A search is over with the panel it stands in.
  useEffect(() => () => useSshPanel.setState({ query: '', chosen: [], isByKey: false }), []);
  const tree = useRef<HTMLDivElement>(null);
  /** Where a range of Shift+click starts, while one follows another; else at the picked host. */
  const rangeFrom = useRef<string | null>(null);
  const pick = (key: string | null): void => { rangeFrom.current = null; useSshPanel.setState({ picked: key }); };

  const keys = vault?.keys ?? [];
  const isEmpty = section === 'hosts' ? !hosts.length : !keys.length && !identities.length;
  const rows = useMemo((): Row[] => {
    if (section === 'hosts') return hostRows(hosts, query, folded);
    const wanted = query.trim().toLowerCase();
    const has = (...texts: string[]): boolean => texts.some((text) => text.toLowerCase().includes(wanted));
    const byName = (a: { label: string }, b: { label: string }): number => a.label.localeCompare(b.label);
    const foundKeys = (vault?.keys ?? []).filter((k) => has(k.label, k.fingerprint, k.type, k.comment)).sort(byName);
    const foundIdentities = identities.filter((i) => has(i.label, i.username)).sort(byName);
    // One kind alone needs no heading over it.
    const hasBoth = foundKeys.length > 0 && foundIdentities.length > 0;
    return [
      ...(hasBoth ? [{ type: 'heading' as const, key: 'keys', name: 'Klucze' as const }] : []),
      ...foundKeys.map((info) => ({ type: 'key' as const, key: `key:${info.id}`, info })),
      ...(hasBoth ? [{ type: 'heading' as const, key: 'identities', name: 'Tożsamości' as const }] : []),
      ...foundIdentities.map((identity) => ({ type: 'identity' as const, key: `identity:${identity.id}`, identity })),
    ];
  }, [section, hosts, query, folded, vault, identities]);
  const shownHosts = rows.flatMap((row) => (row.type === 'host' ? [row.host] : []));
  const selected = section === 'hosts' ? visibleSelection(chosen, shownHosts) : [];

  const count = selectedText(selected.length);
  const selectedCount = tr(count.key, count.params);

  const connect = (hostId: string, target: 'cell' | 'tab' = 'cell'): void => { setChosen([]); void openHostInCell(hostId, target); };
  const openGrid = (ids: readonly string[]): void => { setChosen([]); void openHostsAsGrid([...ids]); };
  const toggleGroup = (name: string): void => {
    // A search shows every group open.
    if (!query.trim()) foldGroup(name, !folded.includes(name));
  };
  const renameGroup = async (name: string): Promise<void> => {
    const next = (await askText(tr('Zmień nazwę grupy'), name))?.trim();
    if (next === undefined || next === name) return;
    update((s) => s.sshHosts.filter((h) => h.group === name).reduce((acc, h) => updateSshHost(acc, h.id, { group: next || undefined }), s));
  };
  const takeSeveral = (host: SshHost): void => {
    const now = ctrlPick(selected, picked?.startsWith('host:') ? picked.slice(5) : null, host.id, shownHosts.map((h) => h.id));
    setChosen(now.selected);
    pick(`host:${host.id}`);
  };

  /** Shift+click: every host from the picked one to this one, added to the others with Ctrl. */
  const takeRange = (host: SshHost, isAdding: boolean): void => {
    const anchor = rangeFrom.current ?? (picked?.startsWith('host:') ? picked.slice(5) : null);
    const { paths } = clickSelect({ paths: selected, anchor, focus: null }, shownHosts.map((h) => h.id), host.id, { shift: true, toggle: isAdding });
    setChosen(paths.length > 1 ? paths : []);
    pick(`host:${host.id}`);
    rangeFrom.current = anchor ?? host.id;
  };

  /** What Enter and a double click do. */
  const run = (row: Row, isKey: boolean): void => {
    if (row.type === 'host') connect(row.host.id);
    else if (row.type === 'group') toggleGroup(row.name ?? '');
    else if (row.type === 'key') void openSshDetail({ kind: 'sshKey', id: row.info.id }, isKey);
    else if (row.type === 'identity') void openSshDetail({ kind: 'sshIdentity', id: row.identity.id }, isKey);
  };
  const onClick = (e: MouseEvent, row: Row): void => {
    if (!canPick(row)) return;
    if (row.type === 'host') {
      if (e.shiftKey) { takeRange(row.host, e.ctrlKey || e.metaKey); return; }
      if (e.ctrlKey || e.metaKey) { takeSeveral(row.host); return; }
      setChosen([]);
    }
    pick(row.key);
    // The second click of a double one would fold the group again, or close and open the detail.
    if (row.type !== 'host' && e.detail < 2) run(row, false);
  };
  const rowMenu = (row: Row, x: number, y: number): void => {
    if (row.type === 'group') {
      const { name } = row;
      openMenu(x, y, [
        { header: name ?? tr('Bez grupy') },
        { id: 'open-grid', label: tr('Otwórz jako siatkę'), onSelect: () => openGrid(row.hosts.map((h) => h.id)) },
        ...(name !== null ? [{ id: 'rename-group', label: tr('Zmień nazwę grupy'), onSelect: () => void renameGroup(name) }] : []),
      ]);
    } else if (row.type === 'host') {
      const { host } = row;
      if (selected.length > 1 && selected.includes(host.id)) {
        openMenu(x, y, [{ header: selectedCount }, { id: 'open-grid', label: tr('Otwórz siatkę'), onSelect: () => openGrid(selected) }]);
        return;
      }
      openMenu(x, y, [
        { header: host.label },
        { id: 'connect-cell', label: tr('Połącz'), onSelect: () => connect(host.id) },
        { id: 'connect-tab', label: tr('Otwórz w nowej siatce'), onSelect: () => connect(host.id, 'tab') },
        { id: 'sftp', label: tr('Pliki'), onSelect: () => openSftp({ hostId: host.id }) },
        { separator: true },
        { id: 'edit', label: tr('Edytuj'), onSelect: () => void openSshDetail({ kind: 'sshHost', id: host.id }, true) },
        { id: 'duplicate', label: tr('Duplikuj'), onSelect: () => update((s) => duplicateSshHost(s, host.id)) },
        { id: 'copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(userAtEndpoint(host)) },
        { separator: true },
        { id: 'remove', label: tr('Usuń host'), danger: true, onSelect: () => void confirmRemoveSshHost(host.id) },
      ]);
    } else if (row.type === 'key') {
      openMenu(x, y, [
        { header: row.info.label },
        { id: 'edit', label: tr('Edytuj'), onSelect: () => run(row, true) },
        { id: 'copy-public', label: tr('Kopiuj klucz publiczny'), onSelect: () => { window.mc.clipboardWrite(row.info.publicKey); toast(tr('Skopiowano klucz publiczny')); } },
      ]);
    } else if (row.type === 'identity') openMenu(x, y, [{ header: row.identity.label }, { id: 'edit', label: tr('Edytuj'), onSelect: () => run(row, true) }]);
  };

  /** Keyboard of the list (like the tree of the databases): arrows move and fold, Enter connects or opens, Space takes several. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget || !rows.length) return;
    const elementOf = (key: string): HTMLElement | undefined => tree.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? undefined;
    const at = rows.findIndex((row) => row.key === picked);
    const row = at < 0 ? undefined : rows[at];
    const go = (from: number, step: 1 | -1): void => {
      for (let i = from; i >= 0 && i < rows.length; i += step) {
        if (!canPick(rows[i])) continue;
        pick(rows[i].key);
        elementOf(rows[i].key)?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
    };
    switch (e.key) {
      case 'ArrowDown': go(at + 1, 1); break;
      case 'ArrowUp': go(at < 0 ? 0 : at - 1, at < 0 ? 1 : -1); break;
      case 'Home': go(0, 1); break;
      case 'End': go(rows.length - 1, -1); break;
      case 'ArrowRight':
        if (row?.type === 'group') { if (row.isOpen) go(at + 1, 1); else toggleGroup(row.name ?? ''); }
        break;
      case 'ArrowLeft':
        if (row?.type === 'group') { if (row.isOpen) toggleGroup(row.name ?? ''); } else if (row?.type === 'host') { const head = rows.slice(0, at).reverse().find((other) => other.type === 'group'); if (head) pick(head.key); }
        break;
      case 'Enter': if (row) run(row, true); break;
      case ' ':
        if (row?.type === 'host') takeSeveral(row.host); else if (row) run(row, true);
        break;
      case 'Escape':
        if (!selected.length) return;
        setChosen([]);
        break;
      case 'ContextMenu': case 'F10': {
        if ((e.key === 'F10' && !e.shiftKey) || !row) return;
        const box = elementOf(row.key)?.getBoundingClientRect();
        rowMenu(row, (box?.left ?? 0) + 24, box?.bottom ?? 0);
        break;
      }
      default: return;
    }
    setByKey(true);
    e.preventDefault();
    e.stopPropagation();
  };

  const hasGroups = rows.some((row) => row.type === 'group');
  const look = (row: Row) => {
    switch (row.type) {
      case 'heading': return { role: 'presentation', 'aria-selected': undefined, className: 'ssh-panel-group', name: tr(row.name) };
      case 'group': return {
        className: 'ssh-panel-group', testId: 'ssh-group-head', depth: 0, open: row.isOpen, name: <span data-testid="ssh-group-name">{row.name ?? tr('Bez grupy')}</span>,
        actions: <IconButton icon="grid" size="sm" testId="ssh-group-open" tabIndex={-1} label={`${tr('Otwórz jako siatkę')}: ${row.name ?? tr('Bez grupy')}`} onClick={() => openGrid(row.hosts.map((h) => h.id))} />,
      };
      case 'host': {
        const { host } = row;
        const state = hostTileState(host.id, cells, sessions, prompts);
        return {
          testId: `ssh-tile-${host.id}`, 'data-host-id': host.id, 'aria-level': hasGroups ? 2 : 1, name: host.label, second: userAtEndpoint(host),
          title: `${tr('Dwuklik lub Enter: połącz')}\n${tr('Shift i klik: zaznacz kilka')}`,
          // Its details are open on the right: that is not the picked one.
          'aria-current': shownDetail === `sshHost:${host.id}` || undefined,
          'aria-label': [host.label, userAtEndpoint(host), ...(host.tags ?? []), tr(STATE_LABEL[state])].join(', '),
          icon: <HostIcon host={host} />,
          state: state === 'idle' ? undefined : <span data-testid="ssh-state" data-state={state} className="ssh-state" title={tr(STATE_LABEL[state])}>{state !== 'connected' && <StatusMark kind={STATE_MARK[state]} />}</span>,
          actions: <>
            <IconButton icon="plug" size="sm" testId="ssh-host-connect" tabIndex={-1} label={`${tr('Połącz')}: ${host.label}`} onClick={() => { pick(row.key); connect(host.id); }} />
            <IconButton icon="edit" size="sm" testId="ssh-host-edit" tabIndex={-1} label={`${tr('Edytuj host')}: ${host.label}`} onClick={() => { pick(row.key); void openSshDetail({ kind: 'sshHost', id: host.id }); }} />
          </>,
        };
      }
      case 'key': return {
        testId: `ssh-key-tile-${row.info.id}`, 'data-key-id': row.info.id, name: row.info.label, second: `${keyName(row.info.type)} · ${row.info.fingerprint}`,
        icon: <HostIcon icon="key" />,
        state: row.info.locked ? <Icon name="warning" size={16} title={tr('Nie można odczytać klucza na tym komputerze')} /> : undefined,
      };
      case 'identity': return {
        testId: `ssh-identity-tile-${row.identity.id}`, 'data-identity-id': row.identity.id, name: row.identity.label,
        second: `${row.identity.username} · ${tr(identityCredentialText(identityCredential(row.identity, vault?.savedIdentityPasswords ?? [], keys.map((k) => k.id))))}`,
        icon: <HostIcon icon="identity" />,
      };
    }
  };
  /** A host is marked while it is picked; a key or an identity while it is open on the right, and the keys move only the focus line. */
  const isMarked = (row: Row): boolean => {
    if (row.type === 'host') return selected.length ? selected.includes(row.host.id) : picked === row.key;
    return (row.type === 'key' && shownDetail === `sshKey:${row.info.id}`) || (row.type === 'identity' && shownDetail === `sshIdentity:${row.identity.id}`);
  };
  const cursorAt = rows.findIndex((row) => row.key === picked);

  return (
    <div data-testid="ssh-panel" className="sidebar-content ssh-panel">
      <div className="ssh-panel-top">
        <SegmentedControl testId="ssh-sections" ariaLabel="SSH" value={section} options={[{ value: 'hosts', label: tr('Hosty'), testId: 'ssh-section-hosts' }, { value: 'keys', label: tr('Klucze'), testId: 'ssh-section-keys' }]}
          onChange={(next: SshSection) => { setQuery(''); setChosen([]); useSshStore.setState({ section: next }); }} />
        {!isEmpty && <SearchField testId="ssh-search" placeholder={tr('Szukaj')} aria-label={tr('Szukaj')} value={query} onChange={setQuery} />}
        {vault?.storage === 'unavailable' && <NotKept />}
      </div>
      {isEmpty ? (
        <PanelEmpty data-testid="ssh-empty" title={section === 'hosts' ? tr('Nie masz jeszcze hostów') : tr('Nie masz jeszcze kluczy')}
          actions={section === 'hosts' ? <Button variant="primary" onClick={() => openNewForm('sshHost')}>{tr('Nowy host')}</Button> : <Button variant="primary" onClick={() => openNewForm('sshKey')}>{tr('Nowy klucz')}</Button>} />
      ) : !rows.length ? <p className="ssh-panel-none">{tr('Nic nie pasuje')}</p> : (
        <div ref={tree} data-testid="ssh-tree" className="ssh-tree" role="tree" tabIndex={0} aria-label={section === 'hosts' ? tr('Hosty') : tr('Klucze')} aria-multiselectable={section === 'hosts' || undefined}
          aria-activedescendant={cursorAt >= 0 ? `ssh-row-${cursorAt}` : undefined} onKeyDown={onKeyDown}
          onFocus={(e) => { if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) { setByKey(true); if (cursorAt < 0) pick(rows.find(canPick)?.key ?? null); } }}
          onMouseDown={() => setByKey(false)} onBlur={() => setByKey(false)}>
          {rows.map((row, i) => (
            <TreeRow key={row.key} id={`ssh-row-${i}`} data-key={row.key} {...look(row)} selected={isMarked(row)} focused={isByKey && row.key === picked}
              onClick={(e) => onClick(e, row)} onDoubleClick={(e) => { if (row.type === 'host' && !e.ctrlKey && !e.metaKey && !e.shiftKey) run(row, false); }}
              onContextMenu={(e) => { e.preventDefault(); if (!canPick(row)) return; pick(row.key); rowMenu(row, e.clientX, e.clientY); }} />
          ))}
        </div>
      )}
      {selected.length > 0 && (
        <FootBar testId="ssh-panel-selection" className="ssh-panel-foot" count={selectedCount}>
          <Button variant="primary" size="sm" testId="ssh-open-grid" onClick={() => openGrid(selected)}>{tr('Otwórz siatkę')}</Button>
          <IconButton icon="close" size="sm" label={tr('Wyczyść zaznaczenie')} onClick={() => setChosen([])} />
        </FootBar>
      )}
    </div>
  );
});
