import { activeProject } from '../../../shared/state';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { PanelEmpty } from './PanelEmpty';
import { ProjectExplorer } from './ProjectExplorer';
import './file-workspace.css';

/** The files of the project on screen. The head of the panel is theirs too (`FilesPanelTitle`, `FilesPanelActions`). */
export function FilesPanel() {
  const { tr } = useI18n();
  const project = useStore((st) => activeProject(st.s));
  if (!project) return <div data-testid="files-view" className="sidebar-content files-panel"><PanelEmpty><p>{tr('Wybierz folder, w którym mają pracować agenci')}</p></PanelEmpty></div>;
  return (
    <div data-testid="files-view" className="sidebar-content files-panel">
      <ProjectExplorer key={`${project.id}:${project.path}`} project={project} />
    </div>
  );
}
