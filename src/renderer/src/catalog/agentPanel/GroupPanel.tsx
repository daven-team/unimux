/** The settings of a group beside its conversation: who is in it, who leads, how many work at the same time. Each choice saves by itself, as in the list of agents. */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { agentLabel } from '../../../../shared/agentNames';
import type { ChatThread } from '../../../../shared/chat';
import { agentsOf, CHANNEL_LIMITS, type ConductorChannel } from '../../../../shared/conductor';
import { AgentAvatar, AgentAvatarPair } from '../../agent/AgentAvatar';
import { agentRefSlug, nameOfAgent, useAllAgents } from '../../agent/agentDirectory';
import { addToGroup, canLead, dissolveGroup, MAX_NAME, renameGroup, rowsNow, setAtOnce, setLead, takeOut } from '../../agent/agentGroups';
import { useAgent } from '../../agent/agentUi';
import { listChannels } from '../../agent/channelIndex';
import { openAgentSettings } from '../../agent/openAgentSettings';
import { useI18n } from '../../i18n';
import { useConfirm } from '../../ui/ConfirmDialog';
import { openMenu, openMenuAt } from '../../ui/ContextMenu';
import { Field } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { Input } from '../../ui/Input';
import { Item, ItemButton } from '../../ui/Item';
import { PanelList } from '../../ui/Panel';
import { RowCard } from '../../ui/RowCard';
import type { MenuItem } from '../../ui/types';
import { groupKey } from './agentPrefs';
import { ChatFacts, hasFacts } from './ChatFacts';
import { BellRow, OpenRow } from './DailyRows';
import { fieldKeys } from './fileParts';
import { MorePage } from './MorePage';
import { usePages } from './pages';
import { PanelHead } from './PanelHead';
import { PanelPage } from './PanelPage';
import { rowsOf, type RowId } from './rows';

const [LEAST, MOST] = CHANNEL_LIMITS.maxParallel;
const COUNTS = Array.from({ length: MOST - LEAST + 1 }, (_, i) => LEAST + i);

function Member({ agentRef, channel }: { agentRef: string; channel: ConductorChannel }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const agent = useAgent(agentRef);
  const all = useAllAgents();
  const isLead = agentRef === channel.leadAgentRef;
  const name = agentLabel(agent, all, tr);
  const menu: MenuItem[] = [
    ...(isLead ? [] : [{ id: 'lead', label: tr('Niech prowadzi'), disabled: !canLead(agentRef), testId: 'group-member-lead', onSelect: () => void setLead(channel, agentRef) } satisfies MenuItem]),
    { id: 'out', label: tr('Wyjmij z grupy'), testId: 'group-member-out', onSelect: () => void takeOut(rowsNow(), agentRef, confirm) },
  ];
  return (
    <Item
      density="row" swapsMeta media={<AgentAvatar agent={agent} size="sm" />} title={name} meta={isLead ? tr('Prowadzi') : undefined} testId={`group-member-${agentRefSlug(agentRef)}`}
      onClick={() => openAgentSettings(agentRef, channel.projectId)}
      onContextMenu={(e: MouseEvent) => { e.preventDefault(); openMenu(e.clientX, e.clientY, menu); }}
      actions={<IconButton icon="more-horizontal" size="xs" label={`${tr('Więcej')}: ${name}`} aria-haspopup="menu" testId={`group-member-menu-${agentRefSlug(agentRef)}`} onClick={(e) => openMenuAt(e.currentTarget, menu)} />}
    />
  );
}

function GroupNamePage({ channel, onBack }: { channel: ConductorChannel; onBack: () => void }) {
  const { tr } = useI18n();
  const [name, setName] = useState(channel.name);
  useEffect(() => setName(channel.name), [channel.name]);
  // An empty name is no name: the old one stays.
  const save = () => { if (name.trim()) renameGroup(channel, name); else setName(channel.name); };
  const drop = () => { setName(channel.name); return name !== channel.name; };
  const latest = useRef(save);
  latest.current = save;
  // Another chat came in front. A group that is gone is not made anew by its name.
  useEffect(() => () => { if (listChannels().some(({ id }) => id === channel.id)) latest.current(); }, [channel.id]);
  return (
    <PanelPage title={tr('Nazwa')} onBack={onBack}>
      <Field label={tr('Nazwa')}><Input value={name} maxLength={MAX_NAME} onChange={setName} testId="group-name" data-first-focus onBlur={save} onKeyDown={fieldKeys(save, drop)} /></Field>
    </PanelPage>
  );
}

export function GroupPanel({ thread, channel }: { thread: ChatThread; channel: ConductorChannel }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const all = useAllAgents();
  const inside = agentsOf(channel);
  const { leadAgentRef } = channel;
  const [lead, member] = [useAgent(leadAgentRef), useAgent(inside[1] ?? leadAgentRef)];
  const { page, open, back, panel } = usePages<'name' | 'advanced'>();
  if (page === 'name') return <GroupNamePage channel={channel} onBack={back} />;
  if (page === 'advanced') return <MorePage thread={thread} onBack={back} />;

  const others = all.filter((agent) => !agent.broken && !inside.includes(agent.agentRef));
  const add = (): MenuItem[] => others.map((agent) => ({
    id: agent.agentRef, label: agentLabel(agent, others, tr), media: <AgentAvatar agent={agent} size="sm" />, testId: `group-add-${agentRefSlug(agent.agentRef)}`,
    onSelect: () => void addToGroup(rowsNow(), channel, agent.agentRef, confirm),
  }));
  const counts = (): MenuItem[] => COUNTS.map((count) => ({ id: String(count), label: String(count), checked: count === channel.maxParallel, testId: `group-parallel-${count}`, onSelect: () => { if (count !== channel.maxParallel) void setAtOnce(channel, count); } }));

  function row(id: RowId): ReactNode {
    switch (id) {
      case 'members': return <PanelList key={id} ariaLabel={tr('Agenci')}>{inside.map((ref) => <Member key={ref} agentRef={ref} channel={channel} />)}</PanelList>;
      case 'addMember': return <ItemButton key={id} density="row" iconRight={null} aria-haspopup="menu" disabled={others.length === 0} media={<Icon name="plus" size={16} />} title={tr('Dodaj agenta')} testId="group-add" onClick={(e) => openMenuAt(e.currentTarget, add())} />;
      case 'groupName': return <OpenRow key={id} name="edit" title={tr('Nazwa')} value={channel.name} testId="agent-panel-name-row" onOpen={(el) => open('name', el)} />;
      case 'parallel': return <ItemButton key={id} density="row" iconRight="chevron-down" aria-haspopup="menu" media={<Icon name="users" size={16} />} title={tr('Ilu naraz')} value={channel.maxParallel} testId="group-parallel" onClick={(e) => openMenuAt(e.currentTarget, counts(), { label: tr('Ilu naraz') })} />;
      case 'bell': return <BellRow key={id} of={groupKey(channel.id)} />;
      case 'facts': return <ChatFacts key={id} thread={thread} />;
      case 'more': return <OpenRow key={id} name="more-horizontal" title={tr('Więcej')} testId="agent-panel-advanced" onOpen={(el) => open('advanced', el)} />;
      default: return null;
    }
  }
  return (
    <div ref={panel} className="agent-panel ui-scroll-edges ui-scroll-edges--top" data-testid="agent-panel" data-kind="group">
      <PanelHead
        face={<AgentAvatarPair agents={[lead, member].slice(0, inside.length)} size="lg" />}
        name={channel.name}
        line={inside.length > 1 ? tr('{count} agentów, prowadzi {name}', { count: inside.length, name: nameOfAgent(leadAgentRef) }) : tr('Prowadzi: {name}', { name: nameOfAgent(leadAgentRef) })}
        menu={() => [{ id: 'remove', label: tr('Rozwiąż grupę'), testId: 'group-remove', onSelect: () => void dissolveGroup(rowsNow(), channel, confirm) }]}
      />
      {rowsOf('group', thread, { accounts: false, limit: false, voice: false, usage: false }, hasFacts(thread)).map(({ label, rows }) => (
        <RowCard key={rows[0]} as="h4" label={label && tr(label)}>{rows.map(row)}</RowCard>
      ))}
    </div>
  );
}
