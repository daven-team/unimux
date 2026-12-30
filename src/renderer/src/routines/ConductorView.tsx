/** The head of the chats of a group: who is in it. Who works on what stands in the conversation (`GroupRequests.tsx`). */
import type { JSX } from 'react';
import { agentRefSlug } from '../../../shared/catalog';
import type { ChatThread } from '../../../shared/chat';
import { isGroupChat, type ConductorChannel } from '../../../shared/conductor';
import { AgentAvatar } from '../agent/AgentAvatar';
import { agentStatus, moodOf } from '../agent/agentDirectory';
import { openThread } from '../agent/agentUi';
import { StatusMark } from '../agent/threadMarks';
import { useI18n } from '../i18n';
import { Button } from '../ui';
import { openChannel, useChannel, useChannelThreads, useMemberAgent, useMemberName } from './conductorStore';
import './routines.css';

function MemberBadge({ member, name, thread }: { member: string; name: string; thread: ChatThread | undefined }) {
  const agent = useMemberAgent(member);
  const threads = thread ? [thread] : [];
  const face = (
    <span className="conductor-member">
      {agent && <AgentAvatar agent={agent} mood={moodOf(threads, agent)} />}
      <span className="conductor-member__name" title={name}>{name}</span>
      <StatusMark status={agentStatus(threads)} threads={threads} />
    </span>
  );
  // The first message to the group gives the members their chats.
  return thread
    ? <Button className="conductor-member__open" variant="ghost" size="sm" testId={`conductor-open-${agentRefSlug(member)}`} onClick={() => openThread(thread.id)}>{face}</Button>
    : face;
}

function LeadHeader({ channel }: { channel: ConductorChannel }) {
  const { tr } = useI18n();
  const nameOf = useMemberName();
  const threads = useChannelThreads(channel);
  return (
    <section className="conductor-head" aria-label={tr('Grupa: {name}', { name: channel.name })} data-testid={`conductor-header-${channel.id}`}>
      <ul className="conductor-head__members" aria-label={tr('Agenci')} data-testid="conductor-members">
        {channel.memberAgentRefs.map((ref) => <li key={ref}><MemberBadge member={ref} name={nameOf(ref)} thread={threads.find((t) => t.agentRef === ref)} /></li>)}
      </ul>
    </section>
  );
}

function MemberHeader({ channel }: { channel: ConductorChannel }) {
  const { tr } = useI18n();
  return (
    <div className="conductor-head conductor-head--member" data-testid={`conductor-header-${channel.id}`}>
      <span className="conductor-head__line">{tr('Grupa: {name}', { name: channel.name })}</span>
      <Button size="sm" variant="ghost" testId="conductor-open" onClick={() => void openChannel(channel)}>{tr('Pokaż grupę')}</Button>
    </div>
  );
}

/** For a thread with a `channelId`; nothing once the channel is gone. */
export function ConductorHeader({ thread }: { thread: ChatThread }): JSX.Element | null {
  const channel = useChannel(thread.channelId);
  if (!channel) return null;
  return isGroupChat(thread, channel) ? <LeadHeader key={channel.id} channel={channel} /> : <MemberHeader channel={channel} />;
}
