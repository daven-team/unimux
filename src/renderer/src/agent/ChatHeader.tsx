/** The head of a chat: whose it is, what it is called, the model it runs, and behind one button what else can be done with it. */
import { useEffect, useState, type JSX, type ReactNode } from 'react';
import type { Life } from '../../../shared/agentFaces';
import type { ChatThread, ModelChoice, PermissionLevel } from '../../../shared/chat';
import { makerOf } from '../../../shared/chatList';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { lifeOf } from '../../../shared/voiceTalk';
import { useI18n } from '../i18n';
import { rememberOwnDefault } from '../models/choice';
import { ModelPicker } from '../models/ModelPicker';
import { isTabShown, toggleRightTab, useFrame } from '../shell/rightPanelStore';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenuAt } from '../ui/ContextMenu';
import type { MenuItem } from '../ui/types';
import { useIsNarrow } from '../ui/useIsNarrow';
import { WorkHead, type HeadStep } from '../ui/WorkHead';
import { AgentAvatar } from './AgentAvatar';
import { moodOf } from './agentDirectory';
import { archiveThread, openThread, renameThread, useAgent, useDraftChoice, useDraftPermission, type DraftThread } from './agentUi';
import { changeDraft, chooseDraftModel, chooseThreadModel, confirmFullAccess, mayGoTo, setThreadGroup, setThreadPermission } from './chatChoices';
import { agentGroup, groupMenu } from '../usage/groupMenu';
import { draftKey, useComposerContent } from './composerContent';
import { composerField } from './composerField';
import { agentTransportOf } from './composerLogic';
import { canHandOver, openInTerminal } from './handover';
import { asksNobody, levelOn, PERMISSION_LABELS, permissionChoices, permissionNote } from './headerLogic';
import { shownTitle } from './machineLine';
import { PinsButton } from './message/PinsButton';
import { askNewChat, newChatLabel } from './newChat';
import { PageWay, usePageStep } from './PageWay';
import { useToldProject } from './ProjectChip';
import { RenameField } from './RenameField';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';
import { passOnItems, removeItem } from './threadMenu';
import { ThreadSwitch } from './ThreadSwitch';
import { useTalk } from './voice/talkState';
import { useVoice } from './voice/voiceState';

interface Permission {
  level: PermissionLevel;
  items: MenuItem[];
  /** Its row in the menu "..." of a chat. */
  entry: MenuItem;
}

interface PermissionOptions {
  /** Fewer than the three to choose from; the level the chat has is always among them. */
  levels?: readonly PermissionLevel[];
  /** The level of the agent's file, which `onChange` changes too: the one of the chat can be chosen for it. */
  saved?: PermissionLevel;
}

/** The level of a chat and the three to choose from. A yes to full access counts for this chat only, unless the file of the agent changes too. */
export function usePermission(provider: ProviderId, wanted: PermissionLevel, onChange: (level: PermissionLevel) => void, { levels, saved }: PermissionOptions = {}): Permission {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const settings = useStore((st) => st.s.settings);
  const transport = agentTransportOf(provider);
  const level = levelOn(transport, wanted);

  async function choose(next: PermissionLevel): Promise<void> {
    if (next === level && (saved === undefined || saved === next || asksNobody(transport))) return;
    if (next !== 'full' || await confirmFullAccess(confirm, saved !== undefined)) onChange(next);
  }

  const choices = permissionChoices().filter(({ value }) => value === level || !levels || levels.includes(value)).map(({ value, label }): MenuItem => ({
    id: value,
    label: tr(label),
    description: tr(permissionNote(transport, value), { provider: providerDisplayName(provider, settings) }),
    checked: value === level,
    disabled: value !== level && asksNobody(transport),
    testId: `chat-permission-${value}`,
    onSelect: () => void choose(value),
  }));
  const items: MenuItem[] = [{ header: tr('Co agent może zrobić bez pytania') }, ...choices];
  return { level, items, entry: { id: 'permission', label: tr('Uprawnienia: {level}', { level: tr(PERMISSION_LABELS[level]) }), icon: 'shield', submenu: items, testId: 'chat-permission' } };
}

/** The one level that has to be seen all the time. */
function FullAccessChip({ permission: { level, items }, disabled }: { permission: Permission; disabled?: boolean }) {
  const { tr } = useI18n();
  if (level !== 'full') return null;
  return (
    <Chip
      tone="warning"
      className="chat-head__full"
      disabled={disabled}
      aria-haspopup="menu"
      aria-label={tr('Uprawnienia: {level}', { level: tr('Pełny dostęp') })}
      testId="chat-full-access"
      onClick={(e) => openMenuAt(e.currentTarget, items)}
    >
      {tr('Pełny dostęp')}
    </Chip>
  );
}

/** What the face does while the user talks to this chat, or dictates to it. */
function useTalkLife(key: string | null): Life | null {
  const inTalk = useTalk((talk) => (talk.key === key && talk.state ? lifeOf(talk.state) : null));
  const isDictated = useVoice((voice) => key !== null && voice.dictation === key);
  return isDictated ? 'listening' : inTalk;
}

interface HeadProps {
  agentRef: string;
  provider?: ProviderId;
  thread?: ChatThread;
  draft?: DraftThread;
  /** The title, or the field to change it; nothing while there is none, or while it only says the name of the agent once more (the chat of a member of a group). */
  title?: ReactNode;
  chip: ReactNode;
  model: ReactNode;
  menu?: MenuItem[];
}

/** One rule for every agent: its face, its name, behind it in grey the title of the chat and the project it works in. A click on the agent tells more in the right panel. */
function Head({ agentRef, provider, thread, draft, title, chip, model, menu }: HeadProps) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef, provider);
  const isOpen = useFrame((frame) => isTabShown(frame, 'agent'));
  const life = useTalkLife(thread?.id ?? (draft ? draftKey(draft) : null));
  // The chat that started this one, and the way back to it.
  const maker = useThread(thread?.spawn?.byThreadId ?? null);
  const { name: makerName } = useAgent(maker?.agentRef ?? '', maker?.provider);
  // A narrow head keeps its words for the title; the project stands in the tooltip of the name then.
  const [head, isNarrow] = useIsNarrow<HTMLDivElement>();
  const project = useToldProject(thread, draft);
  const pageStep = usePageStep();
  // The agents of a group have no main chat there.
  const isSwitched = thread?.channelId === undefined;
  // A copy of an agent is a part of the chat that started it until the user writes in it. Any other chat is its own: it begins with who that is.
  const isPart = maker !== undefined && thread !== undefined && makerOf(thread, () => maker) !== undefined;
  const wayBack = maker && { label: tr('Wróć do czatu: {name}', { name: makerName }), title: shownTitle(maker) || makerName, run: () => openThread(maker.id) };
  const who: HeadStep = {
    label: agent.name,
    title: [agent.name, project].filter(Boolean).join(' · '),
    ariaLabel: tr('{name}: ustawienia i szczegóły', { name: agent.name }),
    media: <AgentAvatar agent={agent} mood={moodOf(thread ? [thread] : [], agent)} life={life} />,
    pressed: isOpen,
    testId: 'chat-agent',
    onClick: (e) => toggleRightTab('agent', e.detail === 0),
  };
  return (
    <WorkHead
      ref={head}
      className="chat-head"
      testId="chat-header"
      path={isPart && wayBack ? [{ label: makerName, ariaLabel: wayBack.label, title: wayBack.title, stays: true, testId: 'chat-parent', onClick: wayBack.run }, who] : [...pageStep, who]}
      detail={title && typeof title !== 'string' ? title
        : isSwitched ? <ThreadSwitch thread={thread} draft={draft} project={isNarrow ? null : project} /> : [title, !isNarrow && project].filter(Boolean).join(' · ')}
      more={menu}
      moreTestId="chat-header-menu"
    >
      {!isPart && wayBack && <Button variant="ghost" icon="chevron-left" className="chat-head__parent" aria-label={wayBack.label} title={wayBack.title} testId="chat-parent" onClick={wayBack.run}>{makerName}</Button>}
      {chip}
      {model}
      <PageWay />
    </WorkHead>
  );
}

interface ModelProps {
  form: 'pill' | 'row';
  testId?: string;
  onChange: (choice: ModelChoice, provider: ProviderId) => void;
}

/** What a chat runs, the same in its head and in the tab `Agent`. It stays with its provider: `offers` are others for what comes after it. */
export function ThreadModel({ thread, form, testId, openKey, offers, onChange }: ModelProps & { thread: ChatThread; openKey?: string; offers?: (provider: ProviderId) => boolean }) {
  const isReady = useThreadValue(thread.id, (m) => m.caps !== null);
  const reported = useThreadValue(thread.id, (m) => m.model);
  return (
    <ModelPicker
      form={form}
      provider={thread.provider}
      choice={{ model: thread.model, effort: thread.effort ?? null }}
      reported={reported}
      isReady={isReady}
      isNew={!thread.providerSessionId}
      projectId={thread.projectId}
      offers={offers}
      disabled={thread.archived || isStarting(thread)}
      openKey={openKey}
      testId={testId}
      onChange={onChange}
    />
  );
}

/** The same of a chat that has not begun. */
export function DraftModel({ draft, form, testId, onChange }: ModelProps & { draft: DraftThread }) {
  const agent = useAgent(draft.agentRef);
  const { model, effort } = useDraftChoice(draft);
  // The thread that is being made has its model and level already.
  const { starting = false, due = false } = useComposerContent(draftKey(draft));
  return (
    <ModelPicker
      form={form}
      provider={draft.provider ?? agent.provider}
      choice={{ model, effort }}
      isNew
      projectId={draft.projectId}
      chatKey={draftKey(draft)}
      offers={(provider) => mayGoTo(agent, provider)}
      disabled={starting || due}
      testId={testId}
      onChange={onChange}
    />
  );
}

function ThreadHeader({ thread }: { thread: ChatThread }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const reported = useThreadValue(thread.id, (m) => m.model);
  const isOwnModel = useStore((st) => st.s.settings.providers?.[thread.provider]?.defaultModel) === undefined && thread.model === null;
  useEffect(() => {
    if (isOwnModel && reported) rememberOwnDefault(thread.provider, reported, thread.updatedAt);
  }, [thread.provider, isOwnModel, reported]); // eslint-disable-line react-hooks/exhaustive-deps
  const [isRenaming, setRenaming] = useState(false);
  const { name } = useAgent(thread.agentRef, thread.provider);
  const title = shownTitle(thread);
  const permission = usePermission(thread.provider, thread.permission, (level) => void setThreadPermission(thread, level));
  const menu: MenuItem[] = [
    // In a group the agent is one of several.
    ...(thread.channelId === undefined ? [{ id: 'new', label: newChatLabel(thread), icon: 'chat-plus' as const, testId: 'chat-new', onSelect: () => void askNewChat(thread.id) }] : []),
    { id: 'rename', label: tr('Zmień nazwę czatu'), icon: 'edit', testId: 'chat-rename', onSelect: () => setRenaming(true) },
    ...passOnItems(thread),
    permission.entry,
    ...groupMenu(settings, thread.provider, thread.accountGroup, 'chat-account-group', (group) => void setThreadGroup(thread, group), agentGroup(settings, thread.provider, thread.agentRef)),
    ...(canHandOver(thread.provider)
      ? [{ id: 'terminal', label: tr('Otwórz w terminalu'), icon: 'terminal' as const, disabled: !thread.providerSessionId, testId: 'chat-open-terminal', onSelect: () => void openInTerminal(thread) }]
      : []),
    {
      id: 'archive', label: tr(thread.archived ? 'Przywróć z archiwum' : 'Archiwizuj'), icon: 'archive', testId: 'chat-archive',
      onSelect: () => void archiveThread(thread.id, !thread.archived),
    },
    removeItem(thread),
  ];

  return (
    <Head
      agentRef={thread.agentRef}
      provider={thread.provider}
      thread={thread}
      title={isRenaming
        ? (
          <RenameField
            title={title}
            testId="chat-rename-field"
            onDone={(next, isByKey) => {
              setRenaming(false);
              if (next !== null) void renameThread(thread.id, next);
              if (isByKey) composerField()?.focus();
            }}
          />
        )
        : title !== name && title}
      chip={<><PinsButton threadId={thread.id} /><FullAccessChip permission={permission} /></>}
      model={<ThreadModel form="pill" thread={thread} openKey={thread.id} onChange={(choice) => void chooseThreadModel(thread, choice)} />}
      menu={menu}
    />
  );
}

function DraftHeader({ draft }: { draft: DraftThread }) {
  const settings = useStore((st) => st.s.settings);
  const agent = useAgent(draft.agentRef);
  const provider = draft.provider ?? agent.provider;
  const level = useDraftPermission(draft);
  const { starting = false } = useComposerContent(draftKey(draft));
  const permission = usePermission(provider, level ?? 'ask', (next) => changeDraft(draft, { permission: next }));

  return (
    <Head
      agentRef={draft.agentRef}
      draft={draft}
      chip={level && <FullAccessChip permission={permission} disabled={starting} />}
      model={<DraftModel form="pill" draft={draft} onChange={(choice, next) => void chooseDraftModel(draft, agent, choice, next)} />}
      menu={level && !starting ? [permission.entry, ...groupMenu(settings, provider, draft.accountGroup, 'chat-account-group', (accountGroup) => changeDraft(draft, { accountGroup }), agentGroup(settings, provider, draft.agentRef))] : undefined}
    />
  );
}

export interface ChatHeaderProps {
  /** One of the two is set. */
  thread: ChatThread | null;
  draft: DraftThread | null;
}

export function ChatHeader({ thread, draft }: ChatHeaderProps): JSX.Element | null {
  if (thread) return <ThreadHeader key={thread.id} thread={thread} />;
  return draft && <DraftHeader draft={draft} />;
}
