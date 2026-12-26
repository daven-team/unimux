import { activeProject } from '../../../shared/state';
import { useStore } from '../store';
import { ExplorerHead } from './ExplorerHead';
import { ProjectExplorer } from './ProjectExplorer';
import './file-workspace.css';

/** The files of the project on screen. */
function Files({ hasHead = false }: { hasHead?: boolean }) {
  const project = useStore((st) => activeProject(st.s));
  if (!project) return null;
  return (
    <div data-testid="files-view" className="sidebar-content files-panel">
      {hasHead && <ExplorerHead />}
      <ProjectExplorer key={`${project.id}:${project.path}`} project={project} />
    </div>
  );
}

/** On the left the head of the panel is theirs (`FilesPanelTitle`, `FilesPanelActions`). */
export const FilesPanel = () => <Files />;

/** As a tab of the right panel, whose head names the tabs. */
export const FilesTab = () => <Files hasHead />;
