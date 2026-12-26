/** The head of the list of agents: the project, which is also where to change it, and the plus. In the main bundle, as the panel brings them before its content. */
import { useEffect, useRef } from 'react';
import { createProject, switchProject } from '../actions';
import { useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { useNeeds } from './needsFeed';
import { forgetNewChat, useNewChatWanted } from './wantedNewChat';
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
  const isWanted = useNewChatWanted();
  const plus = useRef<HTMLButtonElement>(null);
  const open = (button: HTMLElement, id: string) => {
    import('./newChatMenu').then(({ openNewChatMenu }) => openNewChatMenu(button, id), () => toast(tr('Coś poszło nie tak'), 'error'));
  };
  useEffect(() => {
    const button = plus.current;
    // A panel that stepped aside is no place for a menu.
    if (!isWanted || !button || projectId === null || button.closest('[inert]')) return;
    forgetNewChat();
    open(button, projectId);
  });
  if (projectId === null) return null;
  return (
    <IconButton
      ref={plus}
      icon="plus"
      size="sm"
      label={tr('Nowy czat')}
      testId="list-new"
      aria-haspopup="menu"
      onClick={(e) => open(e.currentTarget, projectId)}
    />
  );
}
