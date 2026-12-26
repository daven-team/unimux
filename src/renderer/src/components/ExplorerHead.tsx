// What the head of the files has: the project, "+" for a new file or folder, and "..." for the rest. On the left it is the head
// of the panel itself; as a tab on the right, whose head names the tabs, it is a row of its own (FilesPanel.tsx).
import type { Project } from '../../../shared/types';
import { activeProject } from '../../../shared/state';
import { bumpRefresh, createEntry, setExpanded, targetDirectory, useExplorer } from '../explorer';
import { refreshGitBadges } from '../git/gitBadges';
import { tr as say, useI18n } from '../i18n';
import { useAppMode } from '../shell/appModeActions';
import { setUi, toast, useStore } from '../store';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import type { MenuItem } from '../ui/types';

async function expandAll(projectId: string): Promise<void> {
  try {
    const result = await window.mc.listProjectDirectories(projectId);
    if (!result.ok) { toast(result.error, 'error'); return; }
    setExpanded(projectId, result.paths);
    if (result.truncated) toast(say('Rozwinięto pierwsze {count} folderów.', { count: result.paths.length }));
  } catch (error) { toast(String(error), 'error'); }
}

/** What can be made in a folder. */
export const newItems = (tr: typeof say, projectId: string, folder: () => string): MenuItem[] => [
  { id: 'new-file', label: tr('Nowy plik') + '…', icon: 'file-plus', onSelect: () => void createEntry(projectId, folder(), 'file') },
  { id: 'new-folder', label: tr('Nowy folder') + '…', icon: 'folder-plus', onSelect: () => void createEntry(projectId, folder(), 'directory') },
];

/** What can be done with the whole project: the "..." of the head and the menu of the free space under the rows. */
export function useProjectItems(project: Project): MenuItem[] {
  const { tr } = useI18n();
  const mode = useAppMode();
  const isAnyOpen = useExplorer((s) => (s.expanded[project.id]?.length ?? 0) > 0);
  return [
    { id: 'find', label: tr('Znajdź i zamień w plikach…'), icon: 'search', onSelect: () => setUi({ modal: { kind: 'search', projectId: project.id } }) },
    { id: 'toggle-all', label: isAnyOpen ? tr('Zwiń wszystkie foldery') : tr('Rozwiń wszystkie foldery'), icon: isAnyOpen ? 'collapse-all' : 'expand-all', onSelect: () => { if (isAnyOpen) setExpanded(project.id, []); else void expandAll(project.id); } },
    { id: 'refresh', label: tr('Odśwież pliki'), icon: 'refresh', onSelect: () => { bumpRefresh(); refreshGitBadges(project.id, 0); } },
    { separator: true },
    { id: 'open-folder', label: tr('Otwórz folder w menedżerze plików'), icon: 'folder', onSelect: () => window.mc.openPath(project.path) },
    { id: 'open-project', label: tr('Otwórz projekt w edytorze'), icon: 'code-editor', onSelect: () => window.mc.openInEditor(project.path) },
    { id: 'copy-path', label: tr('Kopiuj ścieżkę projektu'), icon: 'link', onSelect: () => window.mc.clipboardWrite(project.path) },
    // Agent mode has no list of projects, and beside a chat the files are in the right panel.
    ...(mode === 'cli' ? [{ separator: true as const }, { id: 'projects', label: tr('Wróć do projektów'), icon: 'arrow-left' as const, onSelect: () => setUi({ sidebarView: 'projects' }) }] : []),
  ];
}

function Actions({ project }: { project: Project }) {
  const { tr } = useI18n();
  const items = useProjectItems(project);
  return (
    <span data-testid="explorer-actions" className="explorer-head-actions">
      <IconButton testId="explorer-new" icon="plus" size="sm" label={tr('Nowy plik lub folder')} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, newItems(tr, project.id, () => targetDirectory(project.id)))} />
      <MoreButton testId="explorer-more" size="sm" items={items} />
    </span>
  );
}

const useProject = () => useStore((st) => activeProject(st.s));

export function FilesPanelTitle() {
  const { tr } = useI18n();
  const project = useProject();
  return project ? <span title={project.path}>{project.name}</span> : <>{tr('Pliki')}</>;
}

export function FilesPanelActions() {
  const project = useProject();
  return project ? <Actions project={project} /> : null;
}

export function ExplorerHead() {
  return <div className="explorer-head"><h3 className="explorer-head-name"><FilesPanelTitle /></h3><FilesPanelActions /></div>;
}
