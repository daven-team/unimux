// The SSH view (W3, SSH mode in 0.9.2): one workspace tab with three sections chosen in the side panel (SshNav): Hosty (group
// tiles, host cards by group), Klucze (identities and key tiles) and Znane hosty (trusted host keys). The right
// panel shows a host, key or identity only while one is chosen; with nothing chosen the tiles use the whole width. Opened by
// the SSH rail tile, the palette, "Edytuj host" and "Wszystkie hosty…" (Add and cell menus). It stays mounted while its tab is
// open; the pane is "active" only while the view is on screen (D4: typed secrets go).
// Host cards work like Termius: a click picks the card, a double-click or Enter connects, the pencil opens the editor.
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { activeProject, activeTab, duplicateSshHost, updateSshHost } from '../../../../shared/state';
import { existingSelection, filterHosts, groupHosts, parseFoldedGroups, userAtEndpoint, type SshHost } from '../../../../shared/ssh';
import { identityCredential, identityCredentialText } from '../../../../shared/sshIdentity';
import {
  cardKeyConnects, clickedDetail, ctrlPick, detailKey, groupTiles, hostCardDetail, hostsInGroup, hostTileState, liveDetail, liveGroupFilter, newKeyDetail, paneDetail, paneLeaves,
  showGroupHeadings, showGroupRow, toggleGroupFilter, visibleSelection, type NewKeyMode, type PaneScreen, type SshDetail,
} from '../../../../shared/sshView';
import type { MessageKey } from '../../../../shared/i18n';
import { showTerminalTabs } from '../../files';
import { useI18n } from '../../i18n';
import { askText, getS, setUi, update, useStore } from '../../store';
import { useSshStore } from '../../sshStore';
import { confirmRemoveSshHost, openHostInCell, openHostsAsGrid, showSshDetail } from '../../ssh';
import { openMenu, openMenuAt } from '../../ui/ContextMenu';
import { DetailSlot } from '../../shell/DetailSlot';
import { closeDetail } from '../../shell/rightPanelStore';
import { useSidePanelFolded } from '../../shell/railView';
import { askToDrop } from '../../shell/askToDrop';
import { useUnsavedEdits } from '../../shell/unsavedEdits';
import type { MenuItem } from '../../ui/types';
import { Button, Callout, EmptyState, Icon, IconButton, SearchField } from '../../ui';
import { HostEditor } from './HostEditor';
import { IdentityEditor } from './IdentityEditor';
import { KeyEditor } from './KeyEditor';
import { KnownHostsView } from './KnownHostsView';
import { NewKeyEditor } from './NewKeyEditor';
import { PaneActive, PaneDirty, paneGuardOff, withoutPaneGuard } from './paneVisibility';
import { SshNav } from './SshNav';
import { SftpView } from '../sftp/SftpView';
import { openSftp } from '../../sftp';
import './ssh.css';

const FOLD_KEY = 'mc-ssh-groups-v1';
const shortType = (type: string) => type.replace('ssh-', '').replace('ecdsa-sha2-nist', 'ecdsa-');
const STATE_LABEL = { connected: 'połączono', connecting: 'łączenie…', error: 'błąd połączenia', idle: 'rozłączono' } as const;

/** The work of the SSH view in the right panel (`frameNow().workKey`). */
const SSH_WORK = 'ssh';
const DETAIL_KINDS = { host: 'sshHost', key: 'sshKey', newKey: 'sshKey', identity: 'sshIdentity' } as const;

/** "Nowy klucz > mode": always that mode, also when a new-key pane is already open (it is replaced by a fresh one). */
const newKey = (mode: NewKeyMode) => showSshDetail(newKeyDetail(useSshStore.getState().detail, mode));
const newKeyItems = (tr: (key: MessageKey) => string): MenuItem[] => [
  { id: 'generate', label: tr('Wygeneruj klucz'), onSelect: () => newKey('generate') },
  { id: 'import', label: tr('Importuj z pliku'), onSelect: () => newKey('file') },
  { id: 'paste', label: tr('Wklej klucz'), onSelect: () => newKey('paste') },
];

export function SshView() {
  const { tr } = useI18n();
  const hosts = useStore((st) => st.s.sshHosts);
  const identities = useStore((st) => st.s.sshIdentities);
  const settingsActive = useStore((st) => st.ui.settingsActive);
  const collapsed = useSidePanelFolded();
  const viewActive = useSshStore((st) => st.viewActive);
  const vault = useSshStore((st) => st.vault);
  const storedDetail = useSshStore((st) => st.detail);
  const section = useSshStore((st) => st.section);
  const keys = vault?.keys ?? [];
  const detail = paneDetail(section, liveDetail(storedDetail, hosts, keys.map((k) => k.id), identities.map((i) => i.id)));

  const detailTitle = (d: SshDetail): string => {
    if (d.kind === 'host') return hosts.find((h) => h.id === d.hostId)?.label ?? tr('Nowy host');
    if (d.kind === 'identity') return identities.find((i) => i.id === d.identityId)?.label ?? tr('Nowa tożsamość');
    return (d.kind === 'key' && keys.find((k) => k.id === d.keyId)?.label) || tr('Nowy klucz');
  };

  /** Unsaved changes reported by the pane's editors (useReportDirty). */
  const dirty = useRef(new Map<string, boolean>());
  const [isDirty, setDirty] = useState(false);
  const reportDirty = useCallback((id: string, value: boolean) => {
    if (value) dirty.current.set(id, true); else dirty.current.delete(id);
    setDirty(dirty.current.size > 0);
  }, []);
  // Quitting and an update ask about them too.
  useUnsavedEdits(isDirty);
  /** Connecting shows the grid (the view keeps its pane in the background): host key and password prompts appear in the cell. */
  const connect = (hostId: string, target: 'cell' | 'tab') => { showTerminalTabs(); void openHostInCell(hostId, target); };
  /**
   * 0.9.3: another tile, another section or closing the SSH tab never drops unsaved edits of the pane silently. The change is
   * undone at once and asked about; "Odrzuć zmiany" applies it, "Anuluj" keeps the item and its edits. Going to the background
   * (a grid, a file, Settings, connect, open as grid) does not ask: the pane and its drafts stay (typed secrets go, D4).
   */
  useEffect(() => {
    let asking = false;
    type Screen = PaneScreen & { viewActive: boolean; selectedHosts: string[] };
    // The pane's item; with the tab closed also the tab and whether it was in front.
    const screen = (st: Screen, closed: boolean): Partial<Screen> => ({
      section: st.section, detail: st.detail, selectedHosts: st.selectedHosts, ...(closed ? { viewOpen: st.viewOpen, viewActive: st.viewActive } : {}),
    });
    // A deleted host, key or identity is not an edit to keep (its editor asked before deleting).
    const shownLive = (st: PaneScreen & { vault: { keys: Array<{ id: string }> } | null }) =>
      liveDetail(paneDetail(st.section, st.detail), getS().sshHosts, (st.vault?.keys ?? []).map((k) => k.id), getS().sshIdentities.map((i) => i.id)) !== null;
    return useSshStore.subscribe((st, prev) => {
      if (paneGuardOff() || !dirty.current.size || !paneLeaves(prev, st) || !shownLive(prev)) return;
      const closed = !st.viewOpen;
      const wanted = screen(st, closed);
      withoutPaneGuard(() => useSshStore.setState(screen(prev, closed)));
      if (asking) return;
      asking = true;
      void askToDrop().then((yes) => { asking = false; if (yes) withoutPaneGuard(() => useSshStore.setState(wanted)); });
    });
  }, []);
  /**
   * The detail was closed (X, Esc in it, a second click on its tile), after the question about unsaved changes: the tiles get
   * the room back and the focus goes to the tile that was shown.
   */
  const onPaneClosed = () => {
    const shown = detail;
    withoutPaneGuard(() => showSshDetail(null));
    if (!shown || shown.kind === 'newKey') return;
    const selector = shown.kind === 'host' ? (shown.hostId ? `[data-host-id="${shown.hostId}"]` : null)
      : shown.kind === 'identity' ? (shown.identityId ? `[data-identity-id="${shown.identityId}"]` : null)
        : `[data-key-id="${shown.keyId}"]`;
    // Not when another pane opened by then: its form has the focus.
    if (selector) requestAnimationFrame(() => { if (!useSshStore.getState().detail) document.querySelector<HTMLElement>(`[data-testid="ssh-view"] ${selector}`)?.focus(); });
  };
  /** Esc clears the multi-selection; with nothing selected it is left to the rest of the app. */
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !useSshStore.getState().selectedHosts.length) return;
    e.preventDefault();
    e.stopPropagation();
    useSshStore.setState({ selectedHosts: [] });
  };

  // The SFTP section (0.9.8) is its own two-pane screen; once shown it stays mounted, so its folders and selection survive a
  // visit to another section.
  const sftp = section === 'sftp';
  const [sftpSeen, setSftpSeen] = useState(sftp);
  useEffect(() => { if (sftp) setSftpSeen(true); }, [sftp]);
  return (
    <>
    {sftpSeen && <div data-testid="sftp-host" className="sftp-host" style={{ display: sftp ? 'flex' : 'none' }}><SftpView compactNav={collapsed} /></div>}
    <div data-testid="ssh-view" className="ssh-view" style={sftp ? { display: 'none' } : undefined}>
      <div data-testid="ssh-view-main" className="ssh-view-main" onKeyDown={onKeyDown}>
        {/* With the side panel folded the view itself offers the sections. */}
        {collapsed && <SshNav compact />}
        {vault?.storage === 'unavailable' && <Callout tone="warning" testId="ssh-banner-warn" className="ssh-view-banner">{tr('Szyfrowanie systemowe jest niedostępne - klucze i hasła są trzymane tylko do zamknięcia aplikacji')}</Callout>}
        <div id="ssh-section" role="tabpanel" className="ssh-view-body" aria-label={tr(section === 'hosts' ? 'Hosty' : section === 'keys' ? 'Klucze' : section === 'sftp' ? 'SFTP' : 'Znane hosty')}>
          {section === 'hosts' && <HostsSection detail={detail} onConnect={connect} />}
          {section === 'keys' && <KeysSection detail={detail} onClosePane={() => void closeDetail(SSH_WORK)} />}
          {section === 'knownHosts' && <KnownHostsView />}
        </div>
      </div>
      {detail && (
        <DetailSlot owner={SSH_WORK} kind={DETAIL_KINDS[detail.kind]} id={detailKey(detail)} title={detailTitle(detail)} isDirty={() => dirty.current.size > 0} onClose={onPaneClosed}>
          <div data-testid="ssh-detail" className="ssh-view-detail">
            <PaneDirty.Provider value={reportDirty}>
              <PaneActive.Provider value={viewActive && !settingsActive}>
                <DetailPane key={detailKey(detail)} detail={detail} onConnect={connect} />
              </PaneActive.Provider>
            </PaneDirty.Provider>
          </div>
        </DetailSlot>
      )}
    </div>
    </>
  );
}

function HostsSection({ detail, onConnect }: { detail: SshDetail | null; onConnect: (hostId: string, target: 'cell' | 'tab') => void }) {
  const { tr } = useI18n();
  const hosts = useStore((st) => st.s.sshHosts);
  const projects = useStore((st) => st.s.projects);
  const activeGrid = useStore((st) => activeTab(activeProject(st.s)));
  const sessions = useSshStore((st) => st.sessions);
  const selectedIds = useSshStore((st) => st.selectedHosts);
  const selected = useMemo(() => existingSelection(selectedIds, hosts), [selectedIds, hosts]);
  const cells = useMemo(() => projects.flatMap((p) => p.tabs.flatMap((t) => t.cells)), [projects]);
  const [query, setQuery] = useState('');
  /** The card a plain click picked (highlighted; Enter connects it). A deleted host simply matches no card. */
  const [picked, setPicked] = useState<string | null>(null);
  /**
   * The pick lives while the cards are in use (Termius): a press anywhere else (empty space, the search, the pane, a menu) clears
   * it, like the focus leaving the cards (leaveCard), so a highlighted card is always the one Enter connects.
   */
  useEffect(() => {
    if (!picked) return;
    const away = (e: PointerEvent) => { if (!(e.target instanceof Element && e.target.closest('.ssh-host-card'))) setPicked(null); };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [picked]);
  // The view going to the background (a grid after connecting, a file, Settings) takes the focus from the cards: the pick goes too.
  const viewActive = useSshStore((st) => st.viewActive);
  const settingsActive = useStore((st) => st.ui.settingsActive);
  useEffect(() => { if (!viewActive || settingsActive) setPicked(null); }, [viewActive, settingsActive]);
  const [chosenGroup, setGroup] = useState<string | null>(null);
  const [folded, setFolded] = useState<string[]>(() => parseFoldedGroups(localStorage.getItem(FOLD_KEY)));
  const searching = !!query.trim();
  const tiles = groupTiles(hosts);
  const group = liveGroupFilter(chosenGroup, hosts);
  const groups = groupHosts(filterHosts(hostsInGroup(hosts, group), query), !searching);
  const headings = showGroupHeadings(hosts);
  const groupOpen = (key: string) => !headings || !folded.includes(key) || searching;
  /** The cards on screen: a picked card outside them never starts a multi-selection. */
  const shownIds = groups.flatMap((g) => (groupOpen(g.name ?? '') ? g.hosts.map((h) => h.id) : []));
  const sshInGrid = activeGrid?.cells.filter((c) => c.ssh).length ?? 0;

  const toggleFold = (key: string) => {
    const next = folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key];
    setFolded(next);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(next)); } catch { /* the folding of this session stays */ }
  };
  const renameGroup = async (name: string) => {
    const next = (await askText(tr('Zmień nazwę grupy'), name))?.trim();
    if (next === undefined || next === name) return;
    update((s) => s.sshHosts.filter((h) => h.group === name).reduce((acc, h) => updateSshHost(acc, h.id, { group: next || undefined }), s));
  };
  /** The selection and the picked card go together: a cleared selection never comes back with the next Ctrl+click. */
  const clearSelection = () => { setPicked(null); useSshStore.setState({ selectedHosts: [] }); };
  /** A different group filter clears the selection, so "Otwórz jako siatkę (n)" never counts hosts that are not shown. */
  const chooseGroup = (next: string | null) => {
    if (next === group) return;
    setGroup(next);
    clearSelection();
  };
  /** Typing in the search keeps only the selected hosts that stay visible ("Otwórz jako siatkę (n)" never counts hidden ones). */
  const search = (next: string) => {
    setQuery(next);
    const visible = filterHosts(hostsInGroup(hosts, group), next);
    if (picked && !visible.some((h) => h.id === picked)) setPicked(null);
    useSshStore.setState((st) => {
      const kept = visibleSelection(st.selectedHosts, visible);
      return kept.length === st.selectedHosts.length ? {} : { selectedHosts: kept };
    });
  };
  const openGrid = (ids: string[]) => { showTerminalTabs(); void openHostsAsGrid(ids); clearSelection(); };
  const groupMenu = (e: MouseEvent, name: string | null, ids: string[]) => {
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      { id: 'open-grid', label: tr('Otwórz jako siatkę'), onSelect: () => openGrid(ids) },
      ...(name ? [{ id: 'rename-group', label: tr('Zmień nazwę grupy'), onSelect: () => void renameGroup(name) }] : []),
    ]);
  };
  /** A click only picks the card (Termius): the editor opens from the pencil, a double-click or Enter connects. */
  const clickTile = (e: MouseEvent, h: SshHost) => {
    if (e.ctrlKey || e.metaKey) {
      const next = ctrlPick(useSshStore.getState().selectedHosts, picked, h.id, shownIds);
      useSshStore.setState({ selectedHosts: next.selected });
      setPicked(next.picked);
      return;
    }
    setPicked(h.id);
    if (useSshStore.getState().selectedHosts.length) useSshStore.setState({ selectedHosts: [] });
  };
  /** Enter connects the card with the focus; Esc drops the pick (and, in SshView, the selection). */
  const tileKeyDown = (e: KeyboardEvent, h: SshHost) => {
    if (cardKeyConnects(e)) { e.preventDefault(); setPicked(h.id); onConnect(h.id, 'cell'); return; }
    if (e.key === 'Escape') setPicked(null);
  };
  /** Tab to a card picks it, so the highlight follows the keyboard; a mouse focus leaves picking to the click (Ctrl+click). */
  const focusTile = (e: FocusEvent<HTMLButtonElement>, h: SshHost) => { if (e.currentTarget.matches(':focus-visible')) setPicked(h.id); };
  /** The focus going to anything but a card (the search, the pane, a dialog) drops the pick; a window switch (no target) keeps it. */
  const leaveCard = (e: FocusEvent) => { if (e.relatedTarget instanceof Element && !e.relatedTarget.closest('.ssh-host-card')) setPicked(null); };
  const editHost = (hostId: string) => {
    showSshDetail({ kind: 'host', hostId });
    // Unsaved edits keep the pane on its host while the user is asked: the other card is not picked then.
    const shown = useSshStore.getState().detail;
    if (shown?.kind === 'host' && shown.hostId === hostId) setPicked(hostId);
  };
  const hostMenu = (e: MouseEvent, h: SshHost) => {
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      { id: 'connect-cell', label: tr('Połącz w aktywnej siatce'), onSelect: () => onConnect(h.id, 'cell') },
      { id: 'connect-tab', label: tr('Otwórz w nowej siatce'), onSelect: () => onConnect(h.id, 'tab') },
      { id: 'sftp', label: tr('Otwórz SFTP'), onSelect: () => openSftp({ hostId: h.id }) },
      { separator: true },
      { id: 'edit', label: tr('Edytuj'), onSelect: () => editHost(h.id) },
      { id: 'duplicate', label: tr('Duplikuj'), onSelect: () => update((s) => duplicateSshHost(s, h.id)) },
      { id: 'copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(userAtEndpoint(h)) },
      { separator: true },
      { id: 'remove', label: tr('Usuń'), danger: true, onSelect: () => void confirmRemoveSshHost(h.id) },
    ]);
  };
  const broadcast = () => {
    const project = activeProject(getS());
    if (project && activeGrid) setUi({ modal: { kind: 'broadcast', projectId: project.id, tabId: activeGrid.id } });
  };

  return (
    <>
      <div className="ssh-view-titlebar"><h2 className="ssh-view-title">{tr('Hosty')}</h2></div>
      <div data-testid="ssh-view-head" className="ssh-view-head">
        <SearchField testId="ssh-search" className="ssh-search" placeholder={tr('Szukaj hostów...')} aria-label={tr('Szukaj hostów...')} value={query} onChange={search} />
        <div data-testid="ssh-view-actions" className="ssh-view-actions">
          <Button variant="primary" icon="plus" onClick={() => showSshDetail({ kind: 'host' })}>{tr('Nowy host')}</Button>
          <Button iconRight="chevron-down" onClick={(e) => openMenuAt(e.currentTarget, newKeyItems(tr))}>{tr('Nowy klucz')}</Button>
          <Button testId="ssh-broadcast-open" disabled={!sshInGrid} onClick={broadcast}>{tr('Wysyłanie masowe ({count})', { count: sshInGrid })}</Button>
        </div>
      </div>
      {selected.length > 0 && (
        <div data-testid="ssh-view-selection" className="ssh-view-selection">
          <span>{tr('Zaznaczono {count}', { count: selected.length })}</span>
          <Button variant="primary" size="sm" testId="ssh-open-grid" onClick={() => openGrid(selected)}>{tr('Otwórz jako siatkę ({count})', { count: selected.length })}</Button>
          <Button variant="ghost" size="sm" onClick={clearSelection}>{tr('Wyczyść zaznaczenie')}</Button>
        </div>
      )}
      {!hosts.length ? (
        <EmptyState testId="ssh-empty" icon="server" title={tr('Nie masz jeszcze hostów')} description={tr('Zapisz adres, użytkownika i sposób logowania, a potem łącz się jednym kliknięciem w dowolnej siatce.')}
          actions={<Button variant="primary" icon="plus" onClick={() => showSshDetail({ kind: 'host' })}>{tr('Nowy host')}</Button>} />
      ) : (
        <>
          {showGroupRow(tiles) && (
            <section className="ssh-view-section" aria-label={tr('Grupy')}>
              <div className="ssh-group-tiles">
                <button data-testid="ssh-group-tile" aria-pressed={group === null} aria-label={tr('{name}, hosty: {count}', { name: tr('Wszystkie'), count: hosts.length })} onClick={() => chooseGroup(null)}>
                  <span className="ssh-group-tile-name">{tr('Wszystkie')}</span>
                  <span className="ssh-group-tile-count" aria-hidden="true">{hosts.length}</span>
                </button>
                {tiles.map((t) => {
                  const name = t.name;
                  return (
                    <button key={t.key} data-testid="ssh-group-tile" data-group={t.key} aria-pressed={group === t.key}
                      aria-label={tr('{name}, hosty: {count}', { name, count: t.count })}
                      title={tr('Pokaż tylko grupę {name}', { name })} onClick={() => chooseGroup(toggleGroupFilter(group, t.key))}
                      onContextMenu={(e) => groupMenu(e, t.name, hostsInGroup(hosts, t.key).map((h) => h.id))}>
                      <span className="ssh-group-tile-name">{name}</span>
                      <span className="ssh-group-tile-count" aria-hidden="true">{t.count}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
          <section className="ssh-view-section" aria-label={tr('Hosty')}>
            {!groups.length ? <p className="ssh-view-none">{tr('Nic nie znaleziono.')}</p> : groups.map((g) => {
              const key = g.name ?? '';
              const open = groupOpen(key);
              const ids = g.hosts.map((h) => h.id);
              return (
                <div key={key} data-testid="ssh-view-group" className="ssh-view-group">
                  {headings && <div className="ssh-group-bar">
                    <button data-testid="ssh-group-head" aria-expanded={open} title={tr(open ? 'Zwiń grupę' : 'Rozwiń grupę')} onClick={() => toggleFold(key)} onContextMenu={(e) => groupMenu(e, g.name, ids)}>
                      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
                      <span data-testid="ssh-group-name">{g.name ?? tr('Bez grupy')}</span>
                      <span>{g.hosts.length}</span>
                    </button>
                    <Button variant="ghost" size="sm" testId="ssh-group-open" className="ssh-group-open" onClick={() => openGrid(ids)}>{tr('Otwórz jako siatkę')}</Button>
                  </div>}
                  {open && (
                    <div className="ssh-tiles ssh-host-cards">
                      {g.hosts.map((h) => {
                        const state = hostTileState(h.id, cells, sessions);
                        const current = detail?.kind === 'host' && detail.hostId === h.id;
                        const chosen = selected.includes(h.id);
                        return (
                          <div key={h.id} className="ssh-host-card" onBlur={leaveCard}>
                            <button data-testid={`ssh-tile-${h.id}`} data-state={picked === h.id ? 'picked' : undefined} data-host-id={h.id}
                              aria-current={current ? 'true' : undefined} aria-pressed={chosen}
                              onClick={(e) => clickTile(e, h)} onDoubleClick={() => onConnect(h.id, 'cell')} onKeyDown={(e) => tileKeyDown(e, h)} onFocus={(e) => focusTile(e, h)} onContextMenu={(e) => hostMenu(e, h)}
                              title={`${userAtEndpoint(h)} · ${tr(STATE_LABEL[state])}\n${tr('Dwuklik lub Enter: połącz')}`}>
                              <span className={`ssh-host-icon${h.color ? '' : ' uncolored'}`} data-user-color={h.color ? '' : undefined} style={h.color ? { background: h.color } : undefined} aria-hidden="true">
                                <Icon name="server" />
                                <span data-testid="ssh-state" data-state={state} className={`ssh-state ${state}`} />
                              </span>
                              <span className="ssh-host-text">
                                <span className="ssh-tile-name">{h.label}</span>
                                <span className="ssh-tile-detail">{hostCardDetail(h)}</span>
                              </span>
                              <span className="sr-only">{tr(STATE_LABEL[state])}</span>
                            </button>
                            <IconButton icon="edit" size="sm" testId="ssh-host-edit" className="ssh-host-edit" label={`${tr('Edytuj host')}: ${h.label}`} onClick={() => editHost(h.id)} />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        </>
      )}
    </>
  );
}

/** The Klucze section is the keychain: identities (a user name with an optional key and password) above the vault keys. */
function KeysSection({ detail, onClosePane }: { detail: SshDetail | null; onClosePane: () => void }) {
  const { tr } = useI18n();
  const vault = useSshStore((st) => st.vault);
  const identities = useStore((st) => st.s.sshIdentities);
  const keys = vault?.keys ?? [];
  const keyIds = keys.map((k) => k.id);
  const sortedIdentities = useMemo(() => [...identities].sort((a, b) => a.label.localeCompare(b.label)), [identities]);
  const toggle = (e: MouseEvent, clicked: SshDetail) => {
    if (e.detail > 1) return;
    const next = clickedDetail(detail, clicked);
    if (next) showSshDetail(next); else onClosePane();
  };
  return (
    <>
      <div className="ssh-view-titlebar">
        <h2 className="ssh-view-title">{tr('Klucze')}</h2>
        <div data-testid="ssh-view-actions" className="ssh-view-actions">
          <Button icon="plus" onClick={() => showSshDetail({ kind: 'identity' })}>{tr('Nowa tożsamość')}</Button>
          <Button variant="primary" icon="plus" iconRight="chevron-down" onClick={(e) => openMenuAt(e.currentTarget, newKeyItems(tr))}>{tr('Nowy klucz')}</Button>
        </div>
      </div>
      <section className="ssh-view-section" aria-label={tr('Tożsamości')}>
        <h3 className="ssh-view-subtitle">{tr('Tożsamości')}</h3>
        {!sortedIdentities.length ? <p className="ssh-view-none">{tr('Brak tożsamości')}</p> : (
          <div className="ssh-tiles">
            {sortedIdentities.map((i) => {
              const current = detail?.kind === 'identity' && detail.identityId === i.id;
              return (
                <button key={i.id} data-testid={`ssh-identity-tile-${i.id}`} data-identity-id={i.id} aria-current={current ? 'true' : undefined}
                  onClick={(e) => toggle(e, { kind: 'identity', identityId: i.id })} title={`${i.label} · ${i.username}`}>
                  <span className="ssh-identity-icon" aria-hidden="true"><Icon name="identity" /></span>
                  <span className="ssh-host-text">
                    <span className="ssh-tile-name">{i.label}</span>
                    <span className="ssh-tile-detail">{i.username} · {tr(identityCredentialText(identityCredential(i, vault?.savedIdentityPasswords ?? [], keyIds)))}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
      {keys.length > 0 && <h3 className="ssh-view-subtitle">{tr('Klucze')}</h3>}
      {!keys.length ? (
        <EmptyState testId="ssh-empty" icon="key" title={tr('Nie masz jeszcze kluczy')} description={tr('Wygeneruj nowy klucz albo dodaj istniejący z pliku lub jako wklejony tekst. Klucz publiczny skopiujesz potem do authorized_keys na serwerze.')}
          actions={<>
          <Button variant="primary" onClick={() => newKey('generate')}>{tr('Wygeneruj klucz')}</Button>
          <Button onClick={() => newKey('file')}>{tr('Importuj z pliku')}</Button>
          <Button onClick={() => newKey('paste')}>{tr('Wklej klucz')}</Button>
          </>} />
      ) : (
        <section className="ssh-view-section" aria-label={tr('Klucze')}>
          <div className="ssh-tiles ssh-key-tiles">
            {keys.map((k) => {
              const current = detail?.kind === 'key' && detail.keyId === k.id;
              return (
                <button key={k.id} data-testid={`ssh-key-tile-${k.id}`} data-key-id={k.id} aria-current={current ? 'true' : undefined}
                  onClick={(e) => toggle(e, { kind: 'key', keyId: k.id })} title={k.fingerprint}>
                  <span className="ssh-tile-name">{k.label}{k.locked ? ' !' : ''}</span>
                  <span className="ssh-tile-detail"><span className="ssh-key-type">{shortType(k.type)}</span>{k.fingerprint}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}

function DetailPane({ detail, onConnect }: { detail: SshDetail; onConnect: (hostId: string, target: 'cell' | 'tab') => void }) {
  const { tr } = useI18n();
  if (detail.kind === 'host') {
    const hostId = detail.hostId;
    return (
      <>
        {hostId && (
          <div data-testid="ssh-detail-actions" className="ssh-detail-actions">
            <Button variant="primary" onClick={() => onConnect(hostId, 'cell')}>{tr('Połącz')}</Button>
            <Button onClick={() => onConnect(hostId, 'tab')}>{tr('Otwórz w nowej siatce')}</Button>
            <Button onClick={() => openSftp({ hostId })}>{tr('Otwórz SFTP')}</Button>
          </div>
        )}
        <HostEditor paneId={detailKey(detail)} hostId={hostId} />
      </>
    );
  }
  if (detail.kind === 'key') return <KeyEditor keyId={detail.keyId} />;
  if (detail.kind === 'identity') return <IdentityEditor identityId={detail.identityId} />;
  return <NewKeyEditor initialMode={detail.mode} />;
}
