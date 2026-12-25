/** The open threads at the start of the tab strip in Agent mode. Reached only through `import()` (shell/AgentStripSlot.tsx). */
import { useEffect, useRef } from 'react';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { useI18n } from '../i18n';
import { useAgentLooks } from '../catalog/agentLooks';
import { useStore } from '../store';
import { openMenu } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { AgentAvatar } from './AgentAvatar';
import { agentStatus, moodOf } from './agentDirectory';
import { closeTab, openThread, useAgent, useAgentUi, useIsChatInFront } from './agentUi';
import { useThreads } from './threadIndex';
import { StatusMark, UnreadBadge, useThreadTitle } from './threadMarks';
import { archiveItem } from './threadMenu';

function ThreadTab({ thread, isActive }: { thread: ChatThread; isActive: boolean }) {
  const { tr } = useI18n();
  const title = useThreadTitle()(thread);
  const agent = useAgent(thread.agentRef, thread.provider);
  const tab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = tab.current;
    const strip = el?.parentElement;
    if (!isActive || !el || !strip) return;
    const reveal = () => el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    reveal();
    // The strip gets narrower with the window, a panel or its own arrows, the tab wider with its title. A tab the user scrolled out
    // of the strip stays there when only the tab changes.
    const observer = new ResizeObserver((entries) => {
      const [a, b] = [el.getBoundingClientRect(), strip.getBoundingClientRect()];
      if (entries.some((e) => e.target === strip) || (a.right > b.left && a.left < b.right)) reveal();
    });
    observer.observe(strip);
    observer.observe(el);
    return () => observer.disconnect();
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
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { id: 'close', label: tr('Zamknij kartę'), icon: 'close', testId: 'thread-menu-close', onSelect: () => closeTab(thread.id) },
          archiveItem(thread),
        ]);
      }}
      onAuxClick={(e) => { if (e.button === 1) closeTab(thread.id); }}
    >
      <span className="tab-type-icon" aria-hidden="true"><AgentAvatar agent={agent} mood={moodOf([thread], agent)} size="xs" /></span>
      <span className="workspace-tab-label">{title}</span>
      <StatusMark status={agentStatus([thread])} threads={[thread]} />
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
  useAgentLooks(shown);
  return shown.map((thread) => <ThreadTab key={thread.id} thread={thread} isActive={isChatInFront && thread.id === visible} />);
}
