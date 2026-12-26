/** The head of the list of agents: the project, which is also where to change it, and the plus. In the main bundle, as the panel brings them before its content. */
import { createProject, switchProject } from '../actions';
import { useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { useNeeds } from './needsFeed';
import './agentListHead.css';

export function AgentListTitle() {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  const { byProject } = useNeeds();
  const project = projects.find((p) => p.id === activeProjectId);
  if (!project) return <>{tr('Agenci')}</>;
  return (
    <Button
      variant="ghost"
      size="sm"
      iconRight="chevron-down"
      className="agent-list-title"
      testId="list-project"
      aria-haspopup="menu"
      aria-label={`${project.name}, ${tr('Wybierz projekt')}`}
      onClick={(e) => openMenuAt(e.currentTarget, [
        ...projects.map((p) => {
          const count = byProject.get(p.id) ?? 0;
          return { id: p.id, label: p.name, checked: p.id === activeProjectId, shortcut: count > 0 ? String(count) : undefined, testId: `list-project-${p.id}`, onSelect: () => switchProject(p.id) };
        }),
        { separator: true },
        { id: 'open', label: tr('Otwórz folder'), testId: 'list-project-open', onSelect: () => void createProject() },
      ])}
    >
      {project.name}
    </Button>
  );
}

export function AgentListActions() {
  const { tr } = useI18n();
  const projectId = useStore((st) => st.s.activeProjectId);
  if (projectId === null) return null;
  return (
    <IconButton
      icon="plus"
      size="sm"
      label={tr('Nowy czat')}
      testId="list-new"
      aria-haspopup="menu"
      onClick={(e) => {
        const button = e.currentTarget;
        import('./newChatMenu').then(({ openNewChatMenu }) => openNewChatMenu(button, projectId), () => toast(tr('Coś poszło nie tak'), 'error'));
      }}
    />
  );
}
