/** The first tab of the strip in Agent mode: the way back to the chat. */
import { showTerminalTabs } from '../files';
import { useI18n } from '../i18n';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { useOpenChats } from './openChats';
import { useFrame } from './rightPanelStore';

export function ChatTab() {
  const { tr } = useI18n();
  const { front, frontName, parts } = useOpenChats();
  const isInFront = useFrame((frame) => frame.surface === 'agent');
  return (
    <div data-testid="workspace-tab-chat" data-kind="chat" role="button" tabIndex={0} aria-current={isInFront ? 'page' : undefined} title={frontName ?? undefined}
      className={cx('workspace-tab ui-window-tabs__tab', isInFront && 'is-active is-selected')} onClick={showTerminalTabs}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showTerminalTabs(); } }}>
      <span data-testid="tab-type-icon" className="tab-type-icon" aria-hidden="true">
        {front !== null && parts ? <parts.Face chatKey={front} /> : <Icon name="chat" size={14} />}
      </span>
      <span data-testid="tab-label" className="workspace-tab-label">{tr('Czat')}</span>
      {frontName !== null && <span className="sr-only">{frontName}</span>}
      {front !== null && parts && !isInFront && <parts.Mark chatKey={front} />}
    </div>
  );
}
