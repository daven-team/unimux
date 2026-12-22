/** The open threads at the start of the tab strip in Agent mode. Reached only through `import()` (shell/AgentStripSlot.tsx). */
import { useEffect, useRef } from 'react';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { agentStatus } from './agentDirectory';
import { closeTab, openThread, useAgent, useAgentUi, useIsChatInFront } from './agentUi';
import { useThreads } from './threadIndex';
import { StatusMark, UnreadBadge, useThreadTitle } from './threadMarks';

function ThreadTab({ thread, isActive }: { thread: ChatThread; isActive: boolean }) {
  const { tr } = useI18n();
  const title = useThreadTitle()(thread);
  const agent = useAgent(thread.agentRef, thread.provider);
  const tab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isActive) tab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [isActive]);
  return (
    <div
      ref={tab}
      data-testid={`thread-tab-${thread.id}`}
      data-kind="thread"
      aria-selected={isActive}
      className={cx('workspace-tab', isActive && 'is-active')}
      title={`${title}\n${agent.name}`}
      onClick={() => openThread(thread.id)}
      onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
      onAuxClick={(e) => { if (e.button === 1) closeTab(thread.id); }}
    >
      <span className="tab-type-icon" aria-hidden="true"><ProviderIcon provider={thread.provider} size={14} /></span>
      <span className="workspace-tab-label">{title}</span>
      <StatusMark status={agentStatus([thread])} />
      <UnreadBadge count={thread.unread} />
      <IconButton
        icon="close"
        size="sm"
        className="workspace-tab-close"
        testId={`thread-tab-close-${thread.id}`}
        label={tr('Zamknij kartę')}
        onClick={(e) => {
          e.stopPropagation();
          closeTab(thread.id);
        }}
      />
    </div>
  );
}

export function AgentStripTabs() {
  const settings = useStore((st) => st.s.settings);
  const projectId = useStore((st) => st.s.activeProjectId);
  const threads = useThreads({ includeArchived: true });
  const visible = useAgentUi((ui) => ui.visibleThreadId);
  const isChatInFront = useIsChatInFront();
  const shown = agentModeSettingsOf(settings).openThreads.flatMap((id) => threads.find((t) => t.id === id) ?? [])
    .filter((t) => settings.stripScope !== 'project' || t.projectId === projectId);
  return shown.map((thread) => <ThreadTab key={thread.id} thread={thread} isActive={isChatInFront && thread.id === visible} />);
}
