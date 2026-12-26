import { shortcutText, titleWithShortcut, useShortcutText } from '../shortcuts';
import { useI18n } from '../i18n';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { flushSync } from 'react-dom';
import { activeWorkspaceKey, formTabKey, gridTabLabels, groupWorkspaceKeys, mergeWorkspaceOrder, migrateWorkspaceOrders, reorderWorkspace, sameOrder, scopeWorkspaceKeys, SFTP_TAB, stripKeyOwner, stripKeys, syncTabsToOrder } from '../../../shared/workspaceOrder';
import { readLegacyOrders } from '../workspaceStrip';
import type { Project } from '../../../shared/types';
import { describeLayout } from '../../../shared/layout';
import { activeProject, renameTab, updateProject, updateSettings, PROJECT_COLORS } from '../../../shared/state';
import { addAgent, closeTab, selectTab } from '../actions';
import { getS, setUi, update, useStore } from '../store';
import { agentTargets } from '../../../shared/agentPrompt';
import { openAgentPrompt } from '../agentPrompt';
import { gridAgentActions } from '../gridActions';
import { newGridFromTemplateItems, saveGridAsTemplate } from '../templates';
import { profileOptionLabel } from '../cliUi';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { DbKindIcon } from './db/DbKindIcon';
import { FileIcon } from './FileIcon';
import { StatusBadges } from './StatusBadges';
import { Brand } from './Brand';
import { MenuBar } from './MenuBar';
import { ModeSwitch } from '../shell/ModeSwitch';
import { AgentStripSlot } from '../shell/AgentStripSlot';
import { useAppMode } from '../shell/appModeActions';
import { toggleSidePanel, useRailView, useSidePanelFolded } from '../shell/railView';
import { stripKeysForMode } from '../../../shared/appMode';
import { activateFile, closeFile, closeFiles, keepFile, useFileStore, type FileDocument } from '../files';
import { useStatusCounts } from '../statusCounts';
import { splitMenuItems } from '../splitView';
import { isFileDrag, openFileDrop, readFileDrop } from '../fileDrop';
import { locateInFiles } from '../explorer';
import { fullProjectPath } from '../../../shared/platform';
import { tabsToClose } from '../../../shared/fileOps';
import { sourceTitle, type FileSource } from '../../../shared/editorSource';
import type { RedisTabRef } from '../../../shared/redisView';
import { viewLabel } from '../redis/redisClient';
import type { DbTabRef } from '../../../shared/dbTabs';
import { revealScroll, scrollEdges, stepScroll, stripTabColor, wheelScroll } from '../../../shared/tabStrip';
import { dbConnectionColor } from '../../../shared/db';
import { openSftp, sftpTitle } from '../sftp';
import { useSftpStore } from '../sftpStore';
import { SftpTab } from './sftp/SftpTab';
import { reconnectAllSsh, reconnectAllTargetsOf, sshHostMenuItems } from '../ssh';
import { canDetachKey, detachKey, requestAttach } from '../detach';
import { detachedGridIds, detachedList, targetKey } from '../../../shared/detached';
import { noteIdOfTab } from '../../../shared/noteTools';
import { openNoteInPanel } from '../notesUi';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { cx } from '../ui/cx';
import './titleBar.css';
import { toggleRightPanel, useFrame } from '../shell/rightPanelStore';
import { closeForm, openNewForm, useForms } from '../shell/formStore';
import { NEW_FORMS } from '../shell/formRegistry';

export const TitleBar = memo(function TitleBar() {
  const { tr } = useI18n();
  useShortcutText(); // memoized: the shortcuts in the tooltips must still follow the settings
  // As it is on screen: on a page the panel stepped aside, whatever its stored fold.
  const sidebarFolded = useSidePanelFolded();
  const isRightShown = useFrame((frame) => frame.right > 0);
  const hasRight = useFrame((frame) => frame.right > 0 || frame.page !== null || frame.view.detail !== null || frame.view.tabs.length > 0);
  const automationOpen = useStore((st) => st.ui.automationOpen);
  const settingsActive = useStore((st) => st.ui.settingsActive);
  const pendingTasks = useStore((st) => st.s.automation.tasks.filter((t) => !['completed', 'cancelled'].includes(t.status)).length);
  return (
    <div data-testid="titlebar" className="titlebar">
      <Brand collapsed={sidebarFolded}><MenuBar /></Brand>
      <ModeSwitch />
      <div className="titlebar-spacer" />
      {/* 1.0.7: three groups - search, the panels (left, bottom, right), settings. History left the bar: the project list,
          the project menu, the palette and Ctrl+Shift+H open it. */}
      <div className="titlebar-actions no-drag">
        <IconButton icon="search" testId="titlebar-search" label={titleWithShortcut(tr("Szukaj wszędzie"), 'palette.open')} onClick={() => setUi({ palette: true })} />
        <span className="titlebar-sep" aria-hidden="true" />
        <IconButton icon="sidebar" testId="titlebar-sidebar" label={titleWithShortcut(tr('Panel po lewej'), 'sidebar.toggle')} pressed={!sidebarFolded} onClick={toggleSidePanel} />
        <span className="titlebar-team">
          <IconButton icon="team" testId="team-toggle" label={tr('Zespół AI: zadania i wiadomości agentów')} pressed={automationOpen} onClick={() => setUi({ automationOpen: !automationOpen })} />
          {pendingTasks > 0 && <Badge tone="accent" testId="team-count" className="titlebar-team-count" aria-hidden="true">{pendingTasks}</Badge>}
        </span>
        {hasRight && <IconButton icon="panel-right" testId="titlebar-right-panel" label={titleWithShortcut(tr('Panel po prawej'), 'rightPanel.toggle')} pressed={isRightShown} onClick={() => toggleRightPanel()} />}
        <span className="titlebar-sep" aria-hidden="true" />
        {/* Settings opens a tab, so it is no toggle: the open tab shows as the current page, not as a pressed button. */}
        <IconButton icon="settings" testId="titlebar-settings" label={tr("Ustawienia")} aria-current={settingsActive ? 'page' : undefined} className={settingsActive ? 'is-active' : undefined} onClick={() => setUi({ settingsTabOpen: true, settingsActive: true })} />
      </div>
    </div>
  );
});

/** What a file tab shows (not the text): typing in the editor changes none of it except `dirty`. */
interface FileTab { id: string; projectId: string; name: string; relativePath: string; diff: boolean; dirty: boolean; source: FileSource | null; db: DbTabRef | null; redis: RedisTabRef | null; preview: boolean; untitled: boolean }
const fileTabsKey = (documents: readonly FileDocument[]): string =>
  JSON.stringify(documents.map((d) => [d.id, d.projectId, d.name, d.relativePath, !!d.diff, d.text !== d.savedText, d.source ?? null, d.db ?? null, d.redis ?? null, !!d.preview, !!d.untitled]));
/** A tab of the project on screen, or of a file outside the projects (remote and local SFTP files show in every project). */
const tabShown = (doc: { projectId: string }, projectId: string | undefined): boolean => !doc.projectId || doc.projectId === projectId;
/** A strip tab's place in the order and its one colour (the chip, the active top line), from stripTabColor. */
const stripTabStyle = (order: number, color: string | null): CSSProperties => ({ order, ...(color ? { '--project-color': color } : {}) }) as CSSProperties;

export const WorkspaceTabs = memo(function WorkspaceTabs() {
  const { tr } = useI18n();
  useShortcutText(); // memoized: the shortcuts in the tooltips must still follow the settings
  const project = useStore((st) => activeProject(st.s));
  // 1.0.0: the strip shows the open grids of every project.
  const projects = useStore((st) => st.s.projects);
  const savedOrder = useStore((st) => st.s.workspaceOrder);
  const profiles = useStore((st) => st.s.profiles);
  const lastProfileId = useStore((st) => st.s.settings.lastProfileId);
  const countsOf = useStatusCounts();
  const cliStatus = useStore((st) => st.ui.cliStatus);
  const tabsKey = useFileStore((st) => fileTabsKey(st.documents));
  const documents = useMemo(() => (JSON.parse(tabsKey) as Array<[string, string, string, string, boolean, boolean, FileSource | null, DbTabRef | null, RedisTabRef | null, boolean, boolean]>)
    .map(([id, projectId, name, relativePath, diff, dirty, source, db, redis, preview, untitled]): FileTab => ({ id, projectId, name, relativePath, diff, dirty, source, db, redis, preview, untitled })), [tabsKey]);
  const dbConnections = useStore((st) => st.s.dbConnections);
  const dbGroupColors = useStore((st) => st.s.dbGroupColors);
  const dbConnection = (id: string) => dbConnections.find((c) => c.id === id);
  const sshHosts = useStore((st) => st.s.sshHosts);
  const hostLabel = (hostId: string) => sshHosts.find((h) => h.id === hostId)?.label ?? '?';
  const selectedFile = useFileStore((st) => st.activeFileId);
  const activeFileId = documents.some((doc) => doc.id === selectedFile && tabShown(doc, project?.id)) ? selectedFile : null;
  const settingsTabOpen = useStore((st) => st.ui.settingsTabOpen);
  const settingsActive = useStore((st) => st.ui.settingsActive);
  const forms = useForms();
  const isSftpOpen = useSftpStore((st) => st.isOpen);
  const isSftpFront = useSftpStore((st) => st.isFront);
  // A rail view has no tab (1.3.0); while one is in front no tab of the strip is.
  const railView = useRailView();
  // 1.3.0: Agent mode shows no grids in the strip (they keep running in CLI mode); its own tabs come first.
  const mode = useAppMode();
  const stripScope = useStore((st) => st.s.settings.stripScope);
  // 1.0.6: tabs in their own window: their grids leave the strip, a dimmed chip at its end brings the window up.
  const detachedWindows = useStore((st) => st.s.detachedWindows);
  const awayGrids = useMemo(() => detachedGridIds({ detachedWindows }), [detachedWindows]);
  const [attachDrop, setAttachDrop] = useState(false);
  // 1.2.8: files dragged from the Files tree or the system onto the strip open as tabs (tab moves and attaches have their own types).
  const [fileDrop, setFileDrop] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string } | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  // One global order in state.json; the first start of 1.0.0 builds it from the per-project orders of 0.9.x.
  const keys = useMemo(() => stripKeys({ settingsOpen: settingsTabOpen, projects, files: documents }), [settingsTabOpen, projects, documents]);
  const legacy = useRef<string[] | null>(null);
  if (!savedOrder && !legacy.current) legacy.current = migrateWorkspaceOrders(readLegacyOrders(), projects);
  // The tab that was in front at the last render: a grid opened now (sidebar, palette, History) lands right after it.
  const anchor = useRef<string | null>(null);
  const allKey = keys.join('\n');
  const order = useMemo(() => mergeWorkspaceOrder(savedOrder ?? legacy.current ?? [], keys, anchor.current), [savedOrder, allKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The order goes to state.json, and each project's grids follow it (the sidebar and its "last 3" agree with the strip).
  const gridIdsKey = projects.map((p) => p.tabs.map((t) => t.id).join(',')).join('|');
  useEffect(() => {
    update((st) => {
      const projectsInOrder = syncTabsToOrder(st.projects, order);
      if (sameOrder(st.workspaceOrder, order) && projectsInOrder === st.projects) return st;
      return { ...st, workspaceOrder: order, projects: projectsInOrder };
    });
  }, [order, savedOrder, gridIdsKey]);
  // 1.0.4: with the strip scope 'project' only the active project's tabs (and those of no project) show; the order keeps them all.
  const ownerOf = useMemo(() => stripKeyOwner({ projects, files: documents }), [projects, documents]);
  const shown = useMemo(() => stripKeysForMode(scopeWorkspaceKeys(order, stripScope, project?.id ?? null, ownerOf), mode), [order, stripScope, project?.id, ownerOf, mode]);
  const visible = useMemo(() => new Set(shown), [shown]);
  const tabLabels = useMemo(() => gridTabLabels(projects), [projects]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const endDrag = () => { setDrag(null); setDrop(null); };
  const dragProps = (id: string) => ({
    draggable: editing !== id.slice(5),
    'data-workspace-id': id,
    'data-dragging': drag?.id === id ? '' : undefined,
    'data-drop': drop?.id === id ? (drop.after ? 'after' : 'before') : undefined,
    onDragStart: (e: DragEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('input, .workspace-tab-close')) { e.preventDefault(); return; }
      e.dataTransfer.setData('application/x-unimux-workspace-tab', id);
      e.dataTransfer.effectAllowed = 'move';
      setDrag({ id });
    },
    // Dropped outside the window (no drop target took it): the tab goes to a new window under the cursor (main checks where).
    onDragEnd: (e: DragEvent<HTMLDivElement>) => { endDrag(); if (e.dataTransfer.dropEffect === 'none' && canDetachKey(id)) void detachKey(id, 'drop'); },
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!drag || drag.id === id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const bounds = e.currentTarget.getBoundingClientRect();
      setDrop({ id, after: e.clientX > bounds.left + bounds.width / 2 });
      const strip = e.currentTarget.parentElement!;
      const viewport = strip.getBoundingClientRect();
      if (e.clientX < viewport.left + 32) strip.scrollLeft -= 20;
      if (e.clientX > viewport.right - 32) strip.scrollLeft += 20;
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      if (!drag) return;
      e.preventDefault(); e.stopPropagation();
      const bounds = e.currentTarget.getBoundingClientRect();
      const next = reorderWorkspace(order, drag.id, id, e.clientX > bounds.left + bounds.width / 2);
      // Across projects too; each project's grids follow the strip (the sidebar lists them in that order).
      if (next !== order) update((st) => ({ ...st, workspaceOrder: next, projects: syncTabsToOrder(st.projects, next) }));
      if (next !== order && drag.id.startsWith('file:')) keepFile(drag.id.slice(5)); // a moved preview tab stays
      endDrag();
    },
  });

  // Many open tabs: the strip scrolls (wheel, arrows), keeps the active tab in view and has a list of all tabs.
  const stripRef = useRef<HTMLDivElement>(null);
  // The tab under the first click of a double click (null for a close button): a double click keeps only that tab, never one
  // that slid under the pointer because the first click closed a tab before it.
  const firstClick = useRef<string | null>(null);
  const [edges, setEdges] = useState({ canLeft: false, canRight: false });
  const measure = () => {
    const el = stripRef.current;
    if (!el) return;
    const next = scrollEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
    setEdges((prev) => prev.canLeft === next.canLeft && prev.canRight === next.canRight ? prev : next);
  };
  // After tabs came or went (or were renamed): read before the paint, as before. A tab that only got wider or narrower (status
  // badges of an agent status change, a dirty mark, the rename field) is reported by the ResizeObserver below after the
  // browser's own layout, instead of forcing a layout of the whole window in every commit of a status change.
  useLayoutEffect(measure, [projects, project?.id, documents, editing, settingsTabOpen, shown, tr]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabObserver = useRef<ResizeObserver | null>(null);
  const observedTabs = useRef(new Set<Element>());
  // Every tab of the strip is observed (new ones after each commit; observing reads no layout).
  useLayoutEffect(() => {
    const el = stripRef.current;
    const observer = tabObserver.current;
    if (!el || !observer) return;
    const seen = observedTabs.current;
    for (const tab of seen) if (tab.parentElement !== el) { observer.unobserve(tab); seen.delete(tab); }
    for (const tab of el.children) if (!seen.has(tab)) { observer.observe(tab); seen.add(tab); }
  });
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // Called in the frame's own layout step, before the paint: the scroll arrows change in the same frame as the tabs did.
    const tabs = new ResizeObserver(() => flushSync(measure));
    tabObserver.current = tabs;
    for (const tab of el.children) { tabs.observe(tab); observedTabs.current.add(tab); }
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      const delta = wheelScroll(e, el.clientWidth);
      if (!delta) return;
      e.preventDefault();
      el.scrollLeft += delta;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); tabs.disconnect(); tabObserver.current = null; observedTabs.current.clear(); el.removeEventListener('wheel', wheel); };
  }, []);
  const activeKey = activeWorkspaceKey({ settingsActive, pageActive: railView !== null, form: forms.front, sftpActive: isSftpFront, fileId: activeFileId, gridId: mode === 'agent' ? null : project?.activeTabId ?? null });
  useEffect(() => {
    const el = stripRef.current;
    if (!el || !activeKey) return;
    const tab = Array.from(el.children).find((child) => (child as HTMLElement).dataset.workspaceId === activeKey) as HTMLElement | undefined;
    if (!tab) return;
    const next = revealScroll({ scrollLeft: el.scrollLeft, width: el.clientWidth, scrollWidth: el.scrollWidth }, { left: tab.offsetLeft, width: tab.offsetWidth });
    if (next !== el.scrollLeft) el.scrollLeft = next;
  }, [activeKey, shown.length]);
  useEffect(() => { anchor.current = activeKey; });
  const scrollStrip = (direction: -1 | 1) => {
    const el = stripRef.current;
    if (el) el.scrollBy({ left: stepScroll(direction, el.clientWidth), behavior: 'smooth' });
  };
  const allTabsMenu = (el: HTMLElement) => {
    const gridProject = new Map<string, Project>(projects.flatMap((p) => p.tabs.map((t) => [`grid:${t.id}`, p] as [string, Project])));
    const item = (key: string) => {
      const hint = key === activeKey ? '✓' : undefined;
      if (key === 'settings') return [{ id: key, label: tr('Ustawienia'), shortcut: hint, onSelect: () => setUi({ settingsActive: true }) }];
      if (key === SFTP_TAB) return [{ id: key, label: sftpTitle(), shortcut: hint, onSelect: () => openSftp() }];
      const form = forms.open.find((f) => formTabKey(f.kind) === key);
      if (form) return [{ id: key, label: tr(NEW_FORMS[form.kind].title), shortcut: hint, onSelect: () => openNewForm(form.kind) }];
      const owner = gridProject.get(key);
      if (owner) {
        const t = owner.tabs.find((tab) => `grid:${tab.id}` === key)!;
        return [{ id: key, label: t.name, shortcut: hint, onSelect: () => selectTab(owner.id, t) }];
      }
      const doc = documents.find((d) => `file:${d.id}` === key);
      return doc ? [{ id: key, label: (doc.dirty ? '● ' : '') + doc.relativePath, shortcut: hint, onSelect: () => activateFile(doc.id) }] : [];
    };
    // Grouped by project: Settings and files outside the projects first, then each project with its grids and files.
    const projectOf = (key: string) => gridProject.get(key)?.id ?? (documents.find((d) => `file:${d.id}` === key)?.projectId || null);
    const groups = groupWorkspaceKeys([...shown, ...(isSftpOpen ? [SFTP_TAB] : []), ...forms.open.map((f) => formTabKey(f.kind))], projectOf, projects.map((p) => p.id));
    openMenuAt(el, [
      { header: tr('Wszystkie karty') },
      ...groups.flatMap((group) => [
        ...(group.projectId ? [{ header: projects.find((p) => p.id === group.projectId)?.name ?? '' }] : []),
        ...group.keys.flatMap(item),
      ]),
      { separator: true as const },
      // 1.0.4: the same switch as in Settings > App: the tabs of every project, or only of the project on screen. 1.1.2: an
      // option at the end of the list, not its first row (it read as the selected tab).
      { id: 'project-tabs-only', label: tr('Tylko karty aktywnego projektu'), shortcut: stripScope === 'project' ? '✓' : undefined, onSelect: () => update((st) => updateSettings(st, { stripScope: stripScope === 'project' ? 'all' : 'project' })) },
    ]);
  };
  const fileTabMenu = (x: number, y: number, doc: FileTab) => {
    const fileKeys = shown.filter((key) => key.startsWith('file:'));
    const idsFor = (mode: 'others' | 'right' | 'all') => tabsToClose(fileKeys, `file:${doc.id}`, mode).map((key) => key.slice(5));
    // 1.0.8: database, Redis and remote file tabs go to their own window too.
    const detachItem = canDetachKey(`file:${doc.id}`) ? [{ id: 'detach', label: tr('Przenieś do nowego okna'), onSelect: () => void detachKey(`file:${doc.id}`, 'menu') }] : [];
    if (doc.redis) {
      openMenu(x, y, [
        { header: doc.relativePath },
        { id: 'close', label: tr('Zamknij'), onSelect: () => void closeFile(doc.id) },
        { id: 'close-others', label: tr('Zamknij pozostałe'), disabled: idsFor('others').length === 0, onSelect: () => void closeFiles(idsFor('others')) },
        { id: 'close-right', label: tr('Zamknij karty po prawej'), disabled: idsFor('right').length === 0, onSelect: () => void closeFiles(idsFor('right')) },
        { separator: true }, ...splitMenuItems(doc.id), ...detachItem,
      ]);
      return;
    }
    if (doc.db) {
      const ref = doc.db;
      const objectName = ref.kind === 'table' ? `${ref.schema}.${ref.table}` : ref.kind === 'ddl' ? `${ref.schema}.${ref.name}` : null;
      openMenu(x, y, [
        { header: doc.name },
        { id: 'close', label: tr('Zamknij'), onSelect: () => void closeFile(doc.id) },
        { id: 'close-others', label: tr('Zamknij pozostałe'), disabled: idsFor('others').length === 0, onSelect: () => void closeFiles(idsFor('others')) },
        { id: 'close-right', label: tr('Zamknij karty po prawej'), disabled: idsFor('right').length === 0, onSelect: () => void closeFiles(idsFor('right')) },
        { separator: true }, ...splitMenuItems(doc.id), ...detachItem,
        ...(objectName ? [{ separator: true } as const, { id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: () => window.mc.clipboardWrite(objectName) }] : []),
      ]);
      return;
    }
    const noteId = noteIdOfTab(doc.id);
    if (noteId) {
      openMenu(x, y, [
        { header: doc.name },
        { id: 'close', label: tr('Zamknij'), onSelect: () => void closeFile(doc.id) },
        { id: 'close-others', label: tr('Zamknij pozostałe'), disabled: idsFor('others').length === 0, onSelect: () => void closeFiles(idsFor('others')) },
        { id: 'close-right', label: tr('Zamknij karty po prawej'), disabled: idsFor('right').length === 0, onSelect: () => void closeFiles(idsFor('right')) },
        { separator: true }, ...splitMenuItems(doc.id),
        { separator: true },
        { id: 'show-in-library', label: tr('Pokaż w bibliotece'), onSelect: () => openNoteInPanel(noteId) },
      ]);
      return;
    }
    const owner = projects.find((p) => p.id === doc.projectId);
    const full = doc.source ? doc.source.path : owner ? fullProjectPath(owner.path, doc.relativePath, window.mc.platform) : doc.relativePath;
    openMenu(x, y, [
      { header: doc.name },
      { id: 'close', label: tr('Zamknij'), onSelect: () => void closeFile(doc.id) },
      { id: 'close-others', label: tr('Zamknij pozostałe'), disabled: idsFor('others').length === 0, onSelect: () => void closeFiles(idsFor('others')) },
      { id: 'close-right', label: tr('Zamknij karty po prawej'), disabled: idsFor('right').length === 0, onSelect: () => void closeFiles(idsFor('right')) },
      { id: 'close-all', label: tr('Zamknij wszystkie pliki'), onSelect: () => void closeFiles(idsFor('all')) },
      { separator: true }, ...splitMenuItems(doc.id),
      ...detachItem,
      // An untitled tab has no file yet: nothing to copy or show.
      ...(doc.untitled ? [] : [{ separator: true as const }, { id: 'copy-path', label: tr('Kopiuj ścieżkę'), onSelect: () => window.mc.clipboardWrite(full) }]),
      // A remote file has no local path; a local file outside the projects has no project to be relative to.
      ...(doc.source || doc.untitled ? [] : [{ id: 'copy-relative-path', label: tr('Kopiuj ścieżkę względną'), onSelect: () => window.mc.clipboardWrite(doc.relativePath) }]),
      ...(doc.source?.kind === 'remote' || doc.untitled ? [] : [{ id: 'reveal', label: tr('Pokaż w menedżerze plików'), onSelect: () => window.mc.revealPath(full) }]),
      ...(doc.source || doc.untitled ? [] : [{ id: 'show-in-files', label: tr('Pokaż w panelu plików'), onSelect: () => locateInFiles(doc.projectId, doc.relativePath) }]),
    ]);
  };

  const agentMenu = (el: HTMLElement) =>
    openMenuAt(el, [
      { header: tr("Dodaj komórkę do siatki") },
      ...profiles.map((p) => ({ id: `profile-${p.id}`, label: profileOptionLabel(p, cliStatus, tr), swatch: p.color, onSelect: () => void addAgent(p.id), shortcut: p.id === lastProfileId ? shortcutText('agent.add') || undefined : undefined })),
      ...(profiles.some((p) => p.cli !== 'shell') ? [
        { separator: true as const },
        { header: tr("W osobnym git worktree") },
        ...profiles.filter((p) => p.cli !== 'shell').map((p) => ({ id: `worktree-${p.id}`, label: `${profileOptionLabel(p, cliStatus, tr)} + worktree`, swatch: p.color, onSelect: () => void addAgent(p.id, true) })),
      ] : []),
      { separator: true as const },
      ...sshHostMenuItems('Komórka SSH'),
      ...(project ? newGridFromTemplateItems(project.id) : []),
    ]);

  // The close button of a tab: a click there closes the tab and never selects it (grid tabs select on the press, so it stops that too).
  const closeButton = (onClose: () => void, stopPress = false) => (
    <IconButton icon="close" size="sm" testId="tab-close" className="workspace-tab-close" label={tr('Zamknij')}
      onMouseDown={stopPress ? (e) => e.stopPropagation() : undefined}
      onClick={(e) => { e.stopPropagation(); onClose(); }} />
  );

  return <div data-testid="workspace-tabs" className={cx('workspace-tabs', fileDrop && 'is-file-drop')} aria-label={tr('Siatki i pliki')}
    onDragOver={(e) => { if (!drag && isFileDrag(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!fileDrop) setFileDrop(true); } }}
    onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDrop(false); }}
    onDrop={(e) => {
      setFileDrop(false);
      if (drag || e.defaultPrevented) return;
      const files = readFileDrop(e.dataTransfer);
      if (!files) return;
      e.preventDefault();
      void openFileDrop(files, false);
    }}>
    {(edges.canLeft || edges.canRight) && <IconButton icon="chevron-left" size="sm" className="workspace-tabs-scroll no-drag" disabled={!edges.canLeft} label={tr('Przewiń karty w lewo')} onClick={() => scrollStrip(-1)} />}
    <div className={cx('workspace-tabs-strip no-drag', attachDrop && 'is-attach-drop')} ref={stripRef} onScroll={measure}
      onDragOver={(e) => { if (!drag && e.dataTransfer.types.includes('application/x-unimux-detached')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (!attachDrop) setAttachDrop(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAttachDrop(false); }}
      onDrop={(e) => {
        setAttachDrop(false);
        const id = e.dataTransfer.getData('application/x-unimux-detached');
        if (!drag && id) { e.preventDefault(); requestAttach(id); }
      }}
      onMouseDownCapture={(e) => {
        const target = e.target as HTMLElement;
        if (e.detail <= 1) firstClick.current = target.closest('.workspace-tab-close') ? null : target.closest<HTMLElement>('[data-workspace-id]')?.dataset.workspaceId ?? null;
      }}>
      {mode === 'agent' && <AgentStripSlot />}
      {settingsTabOpen && <div {...dragProps('settings')} data-testid="workspace-tab-settings" data-kind="settings" aria-selected={settingsActive} style={{ order: order.indexOf('settings') }} className={cx('workspace-tab settings-tab', settingsActive && 'is-active')} onClick={() => setUi({ settingsActive: true })} onAuxClick={(e) => { if (e.button === 1) setUi({ settingsTabOpen: false, settingsActive: false }); }}>
        <span data-testid="tab-type-icon" className="tab-type-icon"><Icon name="settings" size={14} /></span><span data-testid="tab-label" className="workspace-tab-label">{tr('Ustawienia')}</span>
        {closeButton(() => setUi({ settingsTabOpen: false, settingsActive: false }))}
      </div>}
      {isSftpOpen && <SftpTab isActive={activeKey === SFTP_TAB} order={order.length} />}
      {/* The forms of new things: at the end, out of the stored order. */}
      {forms.open.map(({ kind }) => {
        const key = formTabKey(kind);
        return (
          <div key={key} data-workspace-id={key} data-testid={`workspace-tab-${key}`} data-kind="form" aria-selected={activeKey === key} style={{ order: order.length }}
            className={cx('workspace-tab form-tab', activeKey === key && 'is-active')} onClick={() => openNewForm(kind)} onAuxClick={(e) => { if (e.button === 1) void closeForm(kind); }}>
            <span data-testid="tab-type-icon" className="tab-type-icon"><Icon name="plus" size={14} /></span><span data-testid="tab-label" className="workspace-tab-label">{tr(NEW_FORMS[kind].title)}</span>
            {closeButton(() => void closeForm(kind))}
          </div>
        );
      })}
      {/* The open grids of every project (1.0.0); a click on a grid of another project switches the project. */}
      {projects.flatMap((project) => project.tabs.map((t) => {
            if (!visible.has(`grid:${t.id}`) || awayGrids.has(t.id)) return null;
            const counts = countsOf(t.id);
            const color = stripTabColor({ project, grid: t });
            return (
              <div
                key={`${project.id}:${t.id}`}
                {...dragProps(`grid:${t.id}`)}
                data-project-id={project.id}
                data-testid={`workspace-tab-${t.id}`} data-kind="grid" aria-selected={activeKey === `grid:${t.id}`}
                className={cx('workspace-tab grid-tab', activeKey === `grid:${t.id}` && 'is-active')}
                style={stripTabStyle(order.indexOf(`grid:${t.id}`), color)}
                onMouseDown={(e) => e.button === 0 && selectTab(project.id, t)}
                onAuxClick={(e) => e.button === 1 && void closeTab(project.id, t.id)}
                onDoubleClick={() => setEditing(t.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenu(e.clientX, e.clientY, [
                    { id: 'rename', label: tr("Zmień nazwę"), icon: 'edit', onSelect: () => setEditing(t.id) },
                    // The strip shows the project's colour (not the grid's own), so this is what the swatches change.
                    { header: tr('Kolor projektu') },
                    { colors: PROJECT_COLORS, onPick: (color) => update((st) => updateProject(st, project.id, { color })) },
                    { id: 'new-grid', label: tr("Nowa siatka") + '…', icon: 'grid', onSelect: () => setUi({ modal: { kind: 'grid', projectId: project.id } }) },
                    { id: 'save-template', label: tr('Zapisz jako szablon…'), icon: 'grid', onSelect: () => void saveGridAsTemplate(project.id, t.id) },
                    ...(agentTargets(getS()).some((a) => a.tabId === t.id) ? [{ id: 'agents-prompt', label: tr('Wyślij prompt do agentów tej siatki…'), shortcut: shortcutText('agents.prompt') || undefined, onSelect: () => openAgentPrompt(t.id) }] : []),
                    ...(t.cells.some((c) => c.ssh) ? [{ id: 'broadcast', label: tr('Wysyłanie masowe'), onSelect: () => setUi({ modal: { kind: 'broadcast', projectId: project.id, tabId: t.id } }) }] : []),
                    ...(reconnectAllTargetsOf(project.id, t.id).length ? [{ id: 'reconnect-ssh', label: tr('Połącz ponownie wszystkie SSH'), icon: 'refresh' as const, onSelect: () => reconnectAllSsh(project.id, t.id) }] : []),
                    // Every agent of the grid at once: interrupt, restart and resume, mute or unmute (gridActions.ts).
                    ...gridAgentActions(project.id, t.id).map((a) => ({ id: `agents-${a.id}`, label: a.title, ...(a.id === 'restart' ? { icon: 'refresh' as const } : {}), onSelect: a.run })),
                    { id: 'detach', label: tr('Przenieś do nowego okna'), icon: 'pop-out', onSelect: () => void detachKey(`grid:${t.id}`, 'menu') },
                    { separator: true },
                    { id: 'close', label: tr("Zamknij (do historii)"), icon: 'close', danger: true, onSelect: () => void closeTab(project.id, t.id), shortcut: shortcutText('tab.close') || undefined },
                  ]);
                }}
                title={`${tr('Projekt: {name}', { name: project.name })}\n${tr("Dwuklik: zmień nazwę · prawy klik: menu · środkowy klik: zamknij")}`}
              >
                {color && <span data-testid="tab-project" className="tab-project" aria-hidden="true" />}
                <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true"><Icon name="grid" size={14} /></span>
                {editing === t.id ? (
                  <input
                    className="workspace-tab-rename"
                    aria-label={tr("Zmień nazwę")}
                    autoFocus
                    defaultValue={t.name}
                    onBlur={(e) => {
                      update((st) => renameTab(st, project.id, t.id, e.target.value.trim() || t.name));
                      setEditing(null);
                    }}
                    onFocus={(e) => e.target.select()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') setEditing(null);
                    }}
                  />
                ) : (
                  <span data-testid="tab-label" className="workspace-tab-label">{tabLabels.get(t.id) ?? t.name}</span>
                )}
                <span className="workspace-tab-size">{describeLayout(t.layout)}</span>
                <StatusBadges counts={counts} isPlaceKept />
                {closeButton(() => void closeTab(project.id, t.id), true)}
              </div>
            );
          }))}
          {/* Files of every project (1.0.0) with their project's colour chip; files outside the projects have none. */}
          {documents.map((doc) => {
            if (!visible.has(`file:${doc.id}`)) return null;
            if (doc.redis) {
              const c = dbConnection(doc.redis.connectionId);
              const color = stripTabColor({ connection: c ? { color: dbConnectionColor(dbGroupColors, c) } : null });
              return (
                <div key={doc.id} {...dragProps(`file:${doc.id}`)} style={stripTabStyle(order.indexOf(`file:${doc.id}`), color)}
                  data-testid={`workspace-tab-${doc.id}`} data-kind="db" data-db-kind="redis" aria-selected={activeKey === `file:${doc.id}`}
                  className={cx('workspace-tab file-tab redis-strip-tab', activeKey === `file:${doc.id}` && 'is-active')} title={doc.relativePath}
                  onClick={() => activateFile(doc.id)} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeFile(doc.id); } }}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                  onContextMenu={(e) => { e.preventDefault(); fileTabMenu(e.clientX, e.clientY, doc); }}>
                  {color && <span data-testid="tab-project" className="tab-project" aria-hidden="true" />}
                  <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true"><DbKindIcon kind="redis" /></span><span data-testid="tab-label" className="workspace-tab-label">{doc.name}</span>
                  <Badge testId="tab-host-tag" className="workspace-tab-tag">{doc.redis.view === 'keys' ? `DB ${doc.redis.db}` : viewLabel(doc.redis.view)}</Badge>
                  {closeButton(() => void closeFile(doc.id))}
                </div>
              );
            }
            const owner = projectById.get(doc.projectId);
            // 1.0.7: a note of the Notes panel as a tab (its name follows the note, it never has unsaved changes).
            if (noteIdOfTab(doc.id)) {
              const color = stripTabColor({ project: owner });
              return (
                <div key={doc.id} {...dragProps(`file:${doc.id}`)} data-project-id={owner?.id} style={stripTabStyle(order.indexOf(`file:${doc.id}`), color)}
                  data-testid={`workspace-tab-${doc.id}`} data-kind="note" aria-selected={activeKey === `file:${doc.id}`}
                  className={cx('workspace-tab file-tab note-strip-tab', activeKey === `file:${doc.id}` && 'is-active')} title={`${tr('Notatka')}: ${doc.name}`}
                  onClick={() => activateFile(doc.id)} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeFile(doc.id); } }}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                  onContextMenu={(e) => { e.preventDefault(); fileTabMenu(e.clientX, e.clientY, doc); }}>
                  {color && <span data-testid="tab-project" className="tab-project" aria-hidden="true" />}
                  <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true"><Icon name="note" size={14} /></span><span data-testid="tab-label" className="workspace-tab-label">{doc.name}</span>
                  {closeButton(() => void closeFile(doc.id))}
                </div>
              );
            }
            if (doc.db) {
              const c = dbConnection(doc.db.connectionId);
              const color = stripTabColor({ connection: c ? { color: dbConnectionColor(dbGroupColors, c) } : null });
              return (
                <div key={doc.id} {...dragProps(`file:${doc.id}`)}
                  style={stripTabStyle(order.indexOf(`file:${doc.id}`), color)}
                  data-testid={`workspace-tab-${doc.id}`} data-kind="db" aria-selected={activeKey === `file:${doc.id}`}
                  className={cx('workspace-tab file-tab db-tab-strip', activeKey === `file:${doc.id}` && 'is-active', doc.preview && 'is-preview')}
                  title={doc.relativePath}
                  onClick={() => activateFile(doc.id)} onDoubleClick={() => { if (firstClick.current === `file:${doc.id}`) keepFile(doc.id); }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeFile(doc.id); } }}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                  onContextMenu={(e) => { e.preventDefault(); fileTabMenu(e.clientX, e.clientY, doc); }}>
                  {color && <span data-testid="tab-project" className="tab-project" aria-hidden="true" />}
                  <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true">{doc.db.kind === 'table' ? <Icon name="table" size={14} /> : <DbKindIcon kind={c?.kind === 'mysql' || c?.kind === 'sqlite' ? c.kind : 'postgres'} flavor={c?.flavor} />}</span><span data-testid="tab-label" className="workspace-tab-label">{doc.name}</span>
                  {doc.db.kind === 'ddl' && <Badge testId="tab-diff-tag">DDL</Badge>}
                  <Badge testId="tab-host-tag" className="workspace-tab-tag">{c?.name ?? '?'}</Badge>
                  {doc.dirty && <span data-testid="tab-dirty" className="file-dirty" aria-label={tr('Niezapisane zmiany')}>●</span>}
                  {closeButton(() => void closeFile(doc.id))}
                </div>
              );
            }
            const color = stripTabColor({ project: owner });
            return (
            <div key={doc.id} {...dragProps(`file:${doc.id}`)} data-project-id={owner?.id}
              style={stripTabStyle(order.indexOf(`file:${doc.id}`), color)}
              data-testid={`workspace-tab-${doc.id}`} data-kind="file" aria-selected={activeKey === `file:${doc.id}`}
              className={cx('workspace-tab file-tab', activeKey === `file:${doc.id}` && 'is-active', doc.preview && 'is-preview')}
              title={(doc.source ? sourceTitle(doc.source, doc.source.kind === 'remote' ? hostLabel(doc.source.hostId) : undefined) : `${doc.relativePath}${owner ? `
${tr('Projekt: {name}', { name: owner.name })}` : ''}`)
                + (doc.preview ? `
${tr('Podgląd: następny kliknięty plik zastąpi tę kartę. Dwuklik zachowuje ją na stałe.')}` : '')}
              onClick={() => activateFile(doc.id)} onDoubleClick={() => { if (firstClick.current === `file:${doc.id}`) keepFile(doc.id); }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeFile(doc.id); } }}
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
              onContextMenu={(e) => { e.preventDefault(); fileTabMenu(e.clientX, e.clientY, doc); }}>
              {color && <span data-testid="tab-project" className="tab-project" aria-hidden="true" />}
              <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true"><FileIcon name={doc.name} /></span><span data-testid="tab-label" className="workspace-tab-label">{doc.name}</span>{doc.diff && <Badge>diff</Badge>}
              {doc.source?.kind === 'remote' && <Badge tone="accent" testId="tab-host-tag" className="workspace-tab-tag">{hostLabel(doc.source.hostId)}</Badge>}
              {doc.dirty && <span data-testid="tab-dirty" className="file-dirty" aria-label={tr('Niezapisane zmiany')}>●</span>}
              {closeButton(() => void closeFile(doc.id))}
            </div>
            );
          })}
          {/* 1.0.6: the tabs in their own window, dimmed at the end of the strip: a click brings the window up. */}
          {detachedList({ detachedWindows }).map((w, i) => {
            const grid = w.target.kind === 'grid' ? projectById.get(w.target.projectId)?.tabs.find((t) => w.target.kind === 'grid' && t.id === w.target.tabId) : undefined;
            const name = w.target.kind === 'grid' ? grid?.name : w.target.name;
            if (!name || (w.target.kind === 'grid' && !visible.has(targetKey(w.target)))) return null;
            const show = () => window.mc.detach.focus(w.id);
            return (
              <div key={`detached:${w.id}`} data-testid={`workspace-tab-detached-${w.id}`} data-kind="detached" className="workspace-tab detached-chip" style={{ order: 1_000_000 + i }}
                title={tr('{name} - w osobnym oknie. Kliknij, aby je pokazać.', { name })}
                onClick={show}
                onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, [
                  { header: name },
                  { id: 'show', label: tr('Pokaż okno'), onSelect: show },
                  { id: 'attach', label: tr('Przypnij z powrotem'), onSelect: () => requestAttach(w.id) },
                ]); }}>
                <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true"><Icon name="pop-out" size={14} /></span>
                <span data-testid="tab-label" className="workspace-tab-label">{name}</span>
                {grid && <StatusBadges counts={countsOf(grid.id)} />}
              </div>
            );
          })}
    </div>
    {(edges.canLeft || edges.canRight) && <IconButton icon="chevron-right" size="sm" className="workspace-tabs-scroll no-drag" disabled={!edges.canRight} label={tr('Przewiń karty w prawo')} onClick={() => scrollStrip(1)} />}
    {project && <>
      <IconButton icon="chevron-down" size="sm" testId="workspace-tabs-all" className="workspace-tabs-all no-drag" label={tr('Wszystkie karty')} aria-haspopup="menu" onClick={(e) => allTabsMenu(e.currentTarget)} />
      <IconButton icon="grid" size="sm" testId="workspace-tabs-new-grid" className="workspace-tabs-new-grid no-drag" label={titleWithShortcut(tr("Nowa siatka"), 'grid.new')} onClick={() => setUi({ modal: { kind: 'grid', projectId: project.id } })} />
      <Button variant="primary" size="sm" icon="plus" iconRight="chevron-down" testId="workspace-tabs-add" className="workspace-tabs-add no-drag" title={titleWithShortcut(tr("Dodaj agenta do siatki"), 'agent.add')} aria-haspopup="menu" onClick={(e) => agentMenu(e.currentTarget)}>
        {tr("Dodaj")}
      </Button>
    </>}
  </div>;
});
