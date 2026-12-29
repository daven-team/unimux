/** The tab `Agent` of the right panel: the settings of the agent of the chat in front, or of the group whose conversation it is. */
import type { ChatThread } from '../../../../shared/chat';
import { BUILTIN } from '../../agent/agentDirectory';
import type { DraftThread } from '../../agent/agentUi';
import { useChannel } from '../../routines/memberNames';
import { AgentPanel, type Chat } from './AgentPanel';
import { GroupPanel } from './GroupPanel';
import './agentPanel.css';

/** One of the two is there while the tab shows. */
export function AgentSettingsPanel({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const channel = useChannel(thread?.channelId);
  const chat: Chat | null = thread ? { thread, draft: null } : draft && { thread: null, draft };
  if (!chat) return null;
  // The group speaks through the chat of its lead; a chat in which a member does its part is about that agent.
  if (thread && channel?.leadAgentRef === thread.agentRef) return <GroupPanel key={channel.id} thread={thread} channel={channel} />;
  const { agentRef } = chat.thread ?? chat.draft;
  // Another agent starts with all of it closed, and what was typed about the last one goes into its file. The built-in ones have
  // nothing of the kind, and an empty chat goes from one to the other while its model is picked.
  return <AgentPanel key={agentRef.startsWith(BUILTIN) ? BUILTIN : agentRef} {...chat} />;
}
