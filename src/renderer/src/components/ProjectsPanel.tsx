import { shortcutText, titleWithShortcut } from '../shortcuts';
import { useI18n } from '../i18n';
import { useMemo, useState } from 'react';
import { PROJECT_COLORS, renameTab, updateProject } from '../../../shared/state';
import { dropOnProject, folderOf, moveTreeItem, newFolderWith, projectTree, removeFolder, setFoldersCollapsed, updateFolder, type TreeItem, type TreeTarget } from '../../../shared/projectFolders';
import { PANEL_LIMITS } from '../../../shared/panels';
import type { StatusCounts } from '../../../shared/status';
import { projectCountsKey } from '../../../shared/statusCounts';
import { useStatusCounts } from '../statusCounts';
import { describeLayout } from '../../../shared/layout';
import type { Project, ProjectFolder } from '../../../shared/types';
import { addProjectFolder, closeTab, createProject, createProjectFolder, relocateProject, removeProject, renameProjectFolder, selectTab, switchProject } from '../actions';
import { askText, getS, setUi, toast, update, useStore } from '../store';
import { leaveMainViews } from '../shell/railView';
import { Button } from '../ui/Button';
import { openMenu } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import type { IconName } from '../ui/icons/registry';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import type { MenuItem } from '../ui/types';
import { dropZone, scrollDragList, type DropZone } from './listDrag';
import { PanelEmpty } from './PanelEmpty';
import { StatusBadges } from './StatusBadges';
import type { PanelProps } from '../panelRegistry';
import { ProjectIconView } from './ProjectIcon';
import { createPrompt, showLibrary } from '../library/libraryUi';
import './projectsPanel.css';

const INACTIVE_TABS = 3;
const PROJECT_MIME = 'application/x-mc-project';
/** Files and folders dragged in from the system file manager (Explorer, Finder). */
const osDrag = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

/**
 * 1.2.5: folders dropped from the system file manager become projects (into `folderId` when dropped on a folder); a
 * folder that already is a project is switched to (and moved there). Files are skipped with a note.
 */
async function addDroppedFolders(files: File[], folderId: string | null, tr: ReturnType<typeof useI18n>['tr']): Promise<void> {
  const paths = (await window.mc.pathsForFiles(files).catch(() => [] as string[])).filter(Boolean);
  if (!paths.length) return void toast(tr('Nie udało się dodać projektu.'), 'error');
  const kinds = await window.mc.pathKinds(paths).catch(() => paths.map(() => null));
  const dirs = paths.filter((_, i) => kinds[i] === 'dir');
  for (const path of dirs) {
    const id = addProjectFolder(path);
    if (id && folderId && getS().projectFolders?.some((f) => f.id === folderId)) update((st) => moveTreeItem(st, id, { kind: 'into', folderId }));
  }
  if (dirs.length < paths.length) toast(tr('Pominięto pliki ({count}): projektem może być tylko folder.', { count: paths.length - dirs.length }), dirs.length ? undefined : 'error');
}

/** 1.2.5: the Projects panel header's icons (add a project, a new folder, fold or unfold every folder), like Cursor's Explorer. */
export function ProjectsPanelActions() {
  const { tr } = useI18n();
  const folders = useStore((st) => st.s.projectFolders);
  const anyOpen = (folders ?? []).some((f) => !f.collapsed);
  const toggleLabel = anyOpen ? tr('Zwiń wszystkie foldery') : tr('Rozwiń wszystkie foldery');
  return (
    <div className="projects-head-actions">
      <IconButton testId="project-add" icon="plus" size="sm" label={tr('Dodaj projekt')} onClick={() => void createProject()} />
      <IconButton icon="folder-plus" size="sm" label={titleWithShortcut(tr('Nowy folder'), 'folder.new')} onClick={() => void createProjectFolder()} />
      {!!folders?.length && (
        <IconButton icon={anyOpen ? 'collapse-all' : 'expand-all'} size="sm" label={toggleLabel} onClick={() => update((st) => setFoldersCollapsed(st, anyOpen))} />
      )}
    </div>
  );
}
const FOLDER_MIME = 'application/x-mc-project-folder';

const sumCounts = (list: StatusCounts[]): StatusCounts => list.reduce<StatusCounts>((a, c) => ({
  working: a.working + c.working, waiting: a.waiting + c.waiting, exited: a.exited + c.exited, failed: (a.failed ?? 0) + (c.failed ?? 0),
}), { working: 0, waiting: 0, exited: 0, failed: 0 });

/** A folder's tile: the icons of its first four projects in a 2x2 grid (Discord-like). */
function FolderTile({ projects }: { projects: Project[] }) {
  return (
    <span className="projects-folder-tile" aria-hidden="true">
      {projects.slice(0, 4).map((p) => <ProjectIconView key={p.id} project={p} size="xs" />)}
    </span>
  );
}

/** A quieter row under a project (its closed chats, more grids, a missing folder): a small icon and one line. */
function SubRow({ icon, danger, label, onClick }: { icon?: IconName; danger?: boolean; label: string; onClick: () => void }) {
  return (
    <Item className="projects-sub" media={icon ? <Icon name={icon} size={12} /> : <span className="projects-sub-gap" />} onClick={onClick}
      title={<span className={cx('projects-sub-name', danger && 'is-danger')}>{label}</span>} />
  );
}

/** Open grids of a project: all for the active one, the last few for the others. */
function TabList({ project, active, countsOf }: { project: Project; active: boolean; countsOf: (key: string) => StatusCounts }) {
  const { tr } = useI18n();
  const tabs = active ? project.tabs : project.tabs.slice(-INACTIVE_TABS);
  const hidden = project.tabs.length - tabs.length;
  if (!project.tabs.length) return null;
  return (
    <>
      {tabs.map((t) => {
        const counts = countsOf(t.id);
        const on = active && project.activeTabId === t.id;
        return (
          <Item
            key={t.id}
            testId={`project-grid-${t.id}`}
            className="projects-sub"
            selected={on}
            media={<Icon name="grid" size={12} />}
            title={<span data-testid="grid-name" className={cx('projects-sub-name', on && 'is-current')} title={`${t.name} · ${describeLayout(t.layout)}`}>{t.name}</span>}
            meta={<StatusBadges counts={counts} />}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openMenu(e.clientX, e.clientY, [
                { id: 'rename', label: tr("Zmień nazwę siatki…"), onSelect: async () => {
                  const name = await askText(tr("Nazwa siatki"), t.name);
                  if (name?.trim()) update((s) => renameTab(s, project.id, t.id, name.trim()));
                } },
                { id: 'new-grid', label: tr("Nowa siatka") + '…', onSelect: () => setUi({ modal: { kind: 'grid', projectId: project.id } }) },
                { separator: true },
                { id: 'close', label: tr("Zamknij siatkę"), onSelect: () => void closeTab(project.id, t.id) },
              ]);
            }}
            onClick={() => selectTab(project.id, t)}
          />
        );
      })}
      {hidden > 0 && (
        <SubRow label={tr('+{count} więcej', { count: hidden })} onClick={() => switchProject(project.id)} />
      )}
    </>
  );
}

export function ProjectsPanel({ resize }: PanelProps) {
  const { tr } = useI18n();
  // The slices this list shows, and badge counts instead of every cell status (a flip that changes no count re-renders nothing).
  const projects = useStore((st) => st.s.projects);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  const countsOf = useStatusCounts();
  const missing = useStore((st) => st.ui.missingPaths);
  const project = projects.find((p) => p.id === activeProjectId) ?? null;
  const folders = useStore((st) => st.s.projectFolders);
  const order = useStore((st) => st.s.sidebarOrder);
  const tree = useMemo(() => projectTree({ projects, projectFolders: folders, sidebarOrder: order }), [projects, folders, order]);
  const [drag, setDrag] = useState<{ id: string; folder: boolean } | null>(null);
  const [over, setOver] = useState<{ id: string | null; zone: DropZone } | null>(null);
  /** 1.2.5: files from the system file manager over the panel: null, or the folder they would go into ('' = the list). */
  const [osOver, setOsOver] = useState<string | null>(null);
  const dragId = drag?.id ?? null;
  const endDrag = () => { setDrag(null); setOver(null); };
  const dragging = (e: React.DragEvent) => !!drag && (e.dataTransfer.types.includes(PROJECT_MIME) || e.dataTransfer.types.includes(FOLDER_MIME));
  const renameFolder = (folder: Pick<ProjectFolder, 'id' | 'name'>) => renameProjectFolder(folder.id, folder.name);

  /** Drops the dragged item on a row: `into` a folder or onto a project, else next to it. */
  const dropOn = (target: { id: string; folderId: string | null; isFolder: boolean }, zone: DropZone) => {
    if (!drag) return;
    if (zone === 'into' && !drag.folder) {
      if (target.isFolder) update((st) => moveTreeItem(st, drag.id, { kind: 'into', folderId: target.id }));
      else {
        let made: string | null = null;
        update((st) => { const r = dropOnProject(st, drag.id, target.id, tr("Nowy folder")); made = r.folderId; return r.state; });
        if (made) void renameFolder({ id: made, name: tr("Nowy folder") });
      }
    } else {
      const to: TreeTarget = { kind: zone === 'before' ? 'before' : 'after', id: target.isFolder || !drag.folder ? target.id : (target.folderId ?? target.id) };
      update((st) => moveTreeItem(st, drag.id, to));
    }
  };
  const openFiles = (p: Project) => {
    if (activeProjectId !== p.id) switchProject(p.id);
    update((st) => ({ ...st, sidebarCollapsed: false }));
    leaveMainViews(); // the SSH view or a rail view ends, so the Files panel shows
    setUi({ sidebarView: 'files' });
  };

  const backgroundMenu = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, .ui-item')) return;
    e.preventDefault();
    // 1.2.5: Cursor-like menus here: no title row, no icons, shortcuts at the right.
    openMenu(e.clientX, e.clientY, [
      { id: 'add-project', label: tr("Dodaj projekt") + '…', onSelect: () => void createProject() },
      { id: 'new-folder', label: tr("Nowy folder") + '…', shortcut: shortcutText('folder.new') || undefined, onSelect: () => void createProjectFolder() },
      ...(project ? [
        { id: 'new-grid', label: tr("Nowa siatka") + '…', shortcut: shortcutText('grid.new') || undefined, onSelect: () => setUi({ modal: { kind: 'grid', projectId: project.id } }) },
        { id: 'files', label: tr("Przeglądaj pliki projektu"), onSelect: () => openFiles(project) },
      ] : []),
      { separator: true },
      // 1.3.0: prompts are made in the Library column (it opens with the new one).
      { id: 'new-prompt', label: tr('Nowy prompt'), onSelect: () => { createPrompt(); } },
      { id: 'library', label: tr('Pokaż / ukryj bibliotekę'), shortcut: shortcutText('library.toggle') || undefined, onSelect: () => showLibrary(null) },
      { separator: true },
      { id: 'reset-width', label: tr("Przywróć szerokość panelu"), onSelect: () => resize.onFinish(PANEL_LIMITS.sidebar.default) },
    ]);
  };

  const menu = (e: React.MouseEvent, p: Project) => {
    e.preventDefault();
    e.stopPropagation();
    const holder = folderOf(tree, p.id);
    const active = p.id === activeProjectId;
    // "Przenieś do folderu ›": the other folders, a new one made with this project, and out of its folder.
    const targets: MenuItem[] = tree.flatMap((i): MenuItem[] => (i.kind === 'folder' && i.folder.id !== holder?.id
      ? [{ id: i.folder.id, label: i.folder.name || tr('Nowy folder'), onSelect: () => update((st) => moveTreeItem(st, p.id, { kind: 'into', folderId: i.folder.id })) }] : []));
    const toFolder: MenuItem[] = [
      ...targets,
      ...(targets.length ? [{ separator: true } as const] : []),
      { id: 'new-folder', label: tr("Nowy folder") + '…', onSelect: async () => {
        const name = (await askText(tr('Nazwa folderu'), tr('Nowy folder')))?.trim();
        if (name) update((st) => newFolderWith(st, p.id, name).state);
      } },
      ...(holder ? [{ id: 'out', label: tr("Wyjmij z folderu"), onSelect: () => update((st) => moveTreeItem(st, p.id, { kind: 'after', id: holder.id })) }] : []),
    ];
    // 1.2.5 (M2): Cursor-like: no title row, no icons, short labels, shortcuts at the right; the colours stay one click away.
    // Moving up and down is dragging; "Wyjmij z folderu" lives in "Przenieś do folderu".
    openMenu(e.clientX, e.clientY, [
      { id: 'editor', label: tr("Otwórz w Cursorze"), onSelect: () => window.mc.openInEditor(p.path) },
      { id: 'reveal', label: window.mc.platform === 'darwin' ? tr('Pokaż w Finderze') : tr('Otwórz w Eksploratorze'), onSelect: () => window.mc.openPath(p.path) },
      { separator: true },
      { id: 'new-grid', label: tr("Nowa siatka") + '…', shortcut: active ? shortcutText('grid.new') || undefined : undefined, onSelect: () => setUi({ modal: { kind: 'grid', projectId: p.id } }) },
      { id: 'files', label: tr("Przeglądaj pliki projektu"), onSelect: () => openFiles(p) },
      { id: 'history', label: tr("Historia czatów i siatek"), shortcut: active ? shortcutText('history.open') || undefined : undefined, onSelect: () => setUi({ modal: { kind: 'history', projectId: p.id } }) },
      { separator: true },
      { id: 'to-folder', label: tr("Przenieś do folderu"), submenu: toFolder },
      { colors: PROJECT_COLORS, onPick: (color) => update((st) => updateProject(st, p.id, { color })) },
      { separator: true },
      { id: 'copy-path', label: tr("Kopiuj ścieżkę"), onSelect: () => { window.mc.clipboardWrite(p.path); toast(tr('Skopiowano ścieżkę.')); } },
      { separator: true },
      // 1.0.7: no separate "Zmień nazwę" here: the project editor renames as well.
      { id: 'edit', label: tr("Edytuj nazwę i ikonę…"), onSelect: () => setUi({ modal: { kind: 'project', projectId: p.id } }) },
      { id: 'relocate', label: tr("Zmień folder…"), onSelect: () => void relocateProject(p.id) },
      { id: 'remove', label: tr("Usuń z listy"), danger: true, onSelect: () => void removeProject(p.id) },
    ]);
  };

  const renderProject = (p: Project, folderId: string | null) => {
    const counts = countsOf(projectCountsKey(p.id));
    const active = p.id === activeProjectId;
    const gone = !!missing[p.id];
    const zone = over?.id === p.id && dragId !== p.id ? over.zone : null;
    const rowOf = (e: React.DragEvent) => e.currentTarget.querySelector<HTMLElement>('.projects-row')!;
    const editIcon = tr('Edytuj ikonę projektu {name}', { name: p.name });
    return (
      <div key={p.id} data-project-id={p.id} className={cx('projects-group', dragId === p.id && 'is-dragging', zone && `is-drop-${zone}`)}
        onDragOver={(e) => {
          if (!dragging(e)) return;
          e.preventDefault();
          e.stopPropagation();
          scrollDragList(e.currentTarget.closest<HTMLElement>('.projects-scroll')!, e.clientY);
          setOver({ id: p.id, zone: dropZone(rowOf(e), e.clientY, !drag!.folder && !folderId) });
        }}
        onDrop={(e) => {
          if (!dragging(e)) return;
          e.preventDefault();
          e.stopPropagation();
          if (dragId !== p.id) dropOn({ id: p.id, folderId, isFolder: false }, dropZone(rowOf(e), e.clientY, !drag!.folder && !folderId));
          endDrag();
        }}
      >
        <Item
          testId={`project-item-${p.id}`}
          className={cx('projects-row', gone && 'is-missing')}
          selected={active}
          media={
            <button type="button" title={editIcon} aria-label={editIcon} draggable={false} onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); setUi({ modal: { kind: 'project', projectId: p.id } }); }}>
              <ProjectIconView project={p} />
            </button>
          }
          // 1.2.5: only the path (the name is on the row; dragging needs no hint).
          title={<span data-testid="project-name" className="projects-name" title={gone ? tr('Folder nie istnieje: {path}', { path: p.path }) : p.path}>{p.name}</span>}
          meta={<StatusBadges counts={counts} />}
          onClick={() => switchProject(p.id)}
          onDoubleClick={() => setUi({ modal: { kind: 'project', projectId: p.id } })}
          onContextMenu={(e) => menu(e, p)}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(PROJECT_MIME, p.id);
            e.dataTransfer.effectAllowed = 'move';
            setDrag({ id: p.id, folder: false });
          }}
          onDragEnd={endDrag}
        />
        <TabList project={p} active={active} countsOf={countsOf} />
        {active && gone && <SubRow icon="folder" danger label={tr("Folder nie istnieje, wskaż nowy")} onClick={() => void relocateProject(p.id)} />}
        {active && <SubRow icon="history" label={tr("Historia czatów i siatek")} onClick={() => setUi({ modal: { kind: 'history', projectId: p.id } })} />}
      </div>
    );
  };

  const folderMenu = (e: React.MouseEvent, folder: ProjectFolder) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(e.clientX, e.clientY, [
      { id: 'fold', label: folder.collapsed ? tr("Rozwiń folder") : tr("Zwiń folder"), onSelect: () => update((st) => updateFolder(st, folder.id, { collapsed: !folder.collapsed })) },
      { id: 'add-project', label: tr("Dodaj projekt") + '…', onSelect: async () => {
        const path = await window.mc.pickFolder();
        if (!path) return;
        const id = addProjectFolder(path);
        if (id) update((st) => moveTreeItem(st, id, { kind: 'into', folderId: folder.id }));
      } },
      { separator: true },
      { id: 'rename', label: tr("Zmień nazwę folderu…"), onSelect: () => void renameFolder(folder) },
      { id: 'remove', label: tr("Usuń folder (projekty zostają)"), danger: true, onSelect: () => update((st) => removeFolder(st, folder.id)) },
    ]);
  };

  const renderFolder = ({ folder, projects: inside }: Extract<TreeItem, { kind: 'folder' }>) => {
    const holdsActive = inside.some((p) => p.id === activeProjectId);
    const counts = sumCounts(inside.map((p) => countsOf(projectCountsKey(p.id))));
    const zone = over?.id === folder.id && dragId !== folder.id ? over.zone : null;
    return (
      <div key={folder.id} data-folder-id={folder.id} className={cx('projects-folder', !folder.collapsed && 'is-open', dragId === folder.id && 'is-dragging')}>
        <div className={cx('projects-group', 'projects-folder-head', zone && `is-drop-${zone}`, osOver === folder.id && 'is-os-over')}
          onDragOver={(e) => {
            if (osDrag(e)) {
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'copy';
              setOsOver(folder.id);
              return;
            }
            if (!dragging(e)) return;
            e.preventDefault();
            e.stopPropagation();
            scrollDragList(e.currentTarget.closest<HTMLElement>('.projects-scroll')!, e.clientY);
            setOver({ id: folder.id, zone: dropZone(e.currentTarget, e.clientY, !drag!.folder) });
          }}
          onDrop={(e) => {
            if (osDrag(e)) {
              e.preventDefault();
              e.stopPropagation();
              setOsOver(null);
              void addDroppedFolders(Array.from(e.dataTransfer.files), folder.id, tr);
              return;
            }
            if (!dragging(e)) return;
            e.preventDefault();
            e.stopPropagation();
            if (dragId !== folder.id) dropOn({ id: folder.id, folderId: null, isFolder: true }, dropZone(e.currentTarget, e.clientY, !drag!.folder));
            endDrag();
          }}
        >
          <Item
            testId={`project-folder-${folder.id}`}
            className="projects-row"
            // A folded folder stands for the active project inside it.
            selected={folder.collapsed && holdsActive}
            media={<FolderTile projects={inside} />}
            title={<span className="projects-name">{folder.name}</span>}
            meta={<>{folder.collapsed && <StatusBadges counts={counts} />}<Icon name="chevron-down" size={12} className="projects-folder-chevron" /></>}
            // 1.2.5: a click only folds it (a quick second click on the chevron no longer opens the rename); renaming is in its menu.
            onClick={() => update((st) => updateFolder(st, folder.id, { collapsed: !folder.collapsed }))}
            onContextMenu={(e) => folderMenu(e, folder)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(FOLDER_MIME, folder.id);
              e.dataTransfer.effectAllowed = 'move';
              setDrag({ id: folder.id, folder: true });
            }}
            onDragEnd={endDrag}
          />
        </div>
        {!folder.collapsed && (
          <div className="projects-folder-body">
            {inside.map((p) => renderProject(p, folder.id))}
            {!inside.length && <div className="projects-folder-empty">{tr("Przeciągnij tu projekt")}</div>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={cx('sidebar-content', osOver === '' && 'is-os-over')} onContextMenu={backgroundMenu}>
      <div className="projects-scroll"
        onDragOver={(e) => {
          if (osDrag(e)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!(e.target as HTMLElement).closest('.projects-folder-head')) setOsOver('');
            return;
          }
          if (!dragging(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          scrollDragList(e.currentTarget, e.clientY);
          if (!(e.target as HTMLElement).closest('.projects-group')) setOver({ id: null, zone: 'after' });
        }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setOver(null); setOsOver(null); } }}
        onDrop={(e) => {
          if (osDrag(e)) {
            e.preventDefault();
            setOsOver(null);
            void addDroppedFolders(Array.from(e.dataTransfer.files), null, tr);
            return;
          }
          if (!dragging(e) || !drag) return;
          e.preventDefault();
          update((st) => moveTreeItem(st, drag.id, { kind: 'end' }));
          endDrag();
        }}
      >
        {tree.length > 0 && (
          <PanelList ariaLabel={tr('Projekty')} className="projects-list">
            {tree.map((item) => item.kind === 'project' ? renderProject(item.project, null) : renderFolder(item))}
          </PanelList>
        )}
        {/* 1.2.5: adding lives in the panel header (+, new folder) and in dragging folders in from the file manager. */}
        {projects.length > 0 && <div className={cx('projects-drop-space', over?.id === null && 'is-drop-end')} aria-hidden="true" />}
        {!projects.length && (
          <PanelEmpty title={tr("Nie masz jeszcze projektów.")} actions={<Button variant="primary" onClick={() => void createProject()}>{tr("Nowy projekt")}</Button>}>
            <p>{tr("Projekt to folder, w którym będą pracować Twoi agenci.")}</p>
          </PanelEmpty>
        )}
      </div>
      {osOver !== null && <div className="projects-os-drop" aria-hidden="true">{osOver ? tr('Upuść, aby dodać do folderu') : tr('Upuść folder, aby dodać go jako projekt')}</div>}
    </div>
  );
}
