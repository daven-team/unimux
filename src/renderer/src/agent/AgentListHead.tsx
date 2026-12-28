/** The head of the list of agents: its name and the plus. In the main bundle, as the panel brings them before its content. */
import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { useConfirm } from '../ui/ConfirmDialog';
import { IconButton } from '../ui/IconButton';
import { forgetNewChat, useNewChatWanted, type WantedNew } from './wantedNewChat';

export function AgentListTitle() {
  const { tr } = useI18n();
  return <>{tr('Agenci')}</>;
}

export function AgentListActions() {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const projectId = useStore((st) => st.s.activeProjectId);
  const wanted = useNewChatWanted();
  const plus = useRef<HTMLButtonElement>(null);
  const open = (button: HTMLElement, id: string, what: WantedNew) => {
    import('./newChatMenu').then((menus) => (what === 'group' ? menus.openNewGroupMenu(button, confirm) : menus.openNewChatMenu(button, id, confirm)), () => toast(tr('Coś poszło nie tak'), 'error'));
  };
  useEffect(() => {
    const button = plus.current;
    // A panel that stepped aside is no place for a menu.
    if (!wanted || !button || projectId === null || button.closest('[inert]')) return;
    forgetNewChat();
    open(button, projectId, wanted);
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
      onClick={(e) => open(e.currentTarget, projectId, 'chat')}
    />
  );
}
