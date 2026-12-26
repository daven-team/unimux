/** The first tab of the strip in Agent mode: the way back to the chat. */
import { showTerminalTabs } from '../files';
import { useI18n } from '../i18n';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { useOpenChats } from './openChats';
import { useFrame } from './rightPanelStore';

export function ChatTab() {
  const { tr } = useI18n();
  const { front, parts } = useOpenChats();
  const isInFront = useFrame((frame) => frame.surface === 'agent');
  return (
    <div data-testid="workspace-tab-chat" data-kind="chat" aria-selected={isInFront} className={cx('workspace-tab', isInFront && 'is-active')} onClick={showTerminalTabs}>
      <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true">
        {front !== null && parts ? <parts.Face chatKey={front} /> : <Icon name="chat" size={14} />}
      </span>
      <span data-testid="tab-label" className="workspace-tab-label">{tr('Czat')}</span>
      {front !== null && parts && !isInFront && <parts.Mark chatKey={front} />}
    </div>
  );
}
