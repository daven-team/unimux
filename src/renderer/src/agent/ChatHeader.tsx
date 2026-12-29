/** The head of a chat: whose it is, what it is called, the model it runs, and behind one button what else can be done with it. */
import { useEffect, useState, type JSX, type ReactNode } from 'react';
import type { ChatThread, ModelChoice, PermissionLevel } from '../../../shared/chat';
import { makerOf } from '../../../shared/chatList';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { rememberOwnDefault } from '../models/choice';
import { ModelPicker } from '../models/ModelPicker';
import { isTabShown, toggleRightTab, useFrame } from '../shell/rightPanelStore';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import type { MenuItem } from '../ui/types';
import { AgentAvatar } from './AgentAvatar';
import { moodOf } from './agentDirectory';
import { archiveThread, openThread, renameThread, useAgent, useDraftChoice, useDraftPermission, type DraftThread } from './agentUi';
import { changeDraft, chooseDraftModel, chooseThreadModel, confirmFullAccess, mayGoTo, setThreadPermission } from './chatChoices';
import { draftKey, useComposerContent } from './composerContent';
import { composerField } from './composerField';
import { agentTransportOf } from './composerLogic';
import { canHandOver, openInTerminal } from './handover';
import { asksNobody, levelOn, PERMISSION_LABELS, permissionChoices, permissionNote } from './headerLogic';
import { shownTitle } from './machineLine';
import { RenameField } from './RenameField';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';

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
    <Button
      size="sm"
      className="chat-head__full"
      disabled={disabled}
      aria-haspopup="menu"
      aria-label={tr('Uprawnienia: {level}', { level: tr('Pełny dostęp') })}
      testId="chat-full-access"
      onClick={(e) => openMenuAt(e.currentTarget, items)}
    >
      {tr('Pełny dostęp')}
    </Button>
  );
}

function MoreButton({ items }: { items: () => MenuItem[] }) {
  const { tr } = useI18n();
  return <IconButton icon="more-horizontal" label={tr('Więcej')} aria-haspopup="menu" testId="chat-header-menu" onClick={(e) => openMenuAt(e.currentTarget, items())} />;
}

/** The way back to the chat that started this one. */
function ParentLink({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const parent = useThread(threadId);
  const { name } = useAgent(parent?.agentRef ?? '', parent?.provider);
  if (!parent) return null;
  return (
    <Button variant="ghost" size="sm" icon="chevron-left" className="chat-head__parent" aria-label={tr('Wróć do czatu: {name}', { name })} title={shownTitle(parent) || name} testId="chat-parent" onClick={() => openThread(parent.id)}>
      {name}
    </Button>
  );
}

interface HeadProps {
  agentRef: string;
  provider?: ProviderId;
  thread?: ChatThread;
  /** The title, or the field to change it; nothing while there is none, or while it only says the name of the agent once more (the chat of a member of a group). */
  title: ReactNode;
  chip: ReactNode;
  model: ReactNode;
  menu: ReactNode;
  isCompact: boolean;
}

/** One rule for every agent: its face, its name, behind it the title of the chat in grey. A click on the agent tells more in the right panel. */
function Head({ agentRef, provider, thread, title, chip, model, menu, isCompact }: HeadProps) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef, provider);
  const isOpen = useFrame((frame) => isTabShown(frame, 'agent'));
  const maker = useThread(thread?.spawn?.byThreadId ?? null);
  const back = maker && <ParentLink threadId={maker.id} />;
  // A copy of an agent is a part of the chat that started it until the user writes in it. Any other chat is its own: it begins with who that is.
  const isPart = thread !== undefined && makerOf(thread, () => maker ?? undefined) !== undefined;
  const who = (
    <>
      {isPart && back}
      <Button variant="ghost" size="sm" className="chat-head__who" testId="chat-agent" aria-label={tr('{name}: ustawienia i szczegóły', { name: agent.name })} aria-pressed={isOpen}
        title={agent.name} onClick={(e) => toggleRightTab('agent', e.detail === 0)}>
        <AgentAvatar agent={agent} mood={moodOf(thread ? [thread] : [], agent)} />
        <span className="chat-head__agent">{agent.name}</span>
      </Button>
    </>
  );
  // In a small window the agent and what can be done stand over the chat and its model.
  return (
    <header className={cx('chat-head', isCompact && 'chat-head--compact')} data-testid="chat-header">
      {isCompact ? <><div className="chat-head__line">{who}{!isPart && back}{chip}{menu}</div><div className="chat-head__line">{title}{model}</div></> : <>{who}{title}<span className="chat-head__space" />{!isPart && back}{chip}{model}{menu}</>}
    </header>
  );
}

interface ModelProps {
  form: 'pill' | 'field';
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

function ThreadHeader({ thread, actions, isCompact }: { thread: ChatThread; actions?: ReactNode; isCompact: boolean }) {
  const { tr } = useI18n();
  const reported = useThreadValue(thread.id, (m) => m.model);
  const isOwnModel = useStore((st) => st.s.settings.providers?.[thread.provider]?.defaultModel) === undefined && thread.model === null;
  useEffect(() => {
    if (isOwnModel && reported) rememberOwnDefault(thread.provider, reported, thread.updatedAt);
  }, [thread.provider, isOwnModel, reported]); // eslint-disable-line react-hooks/exhaustive-deps
  const [isRenaming, setRenaming] = useState(false);
  const { name } = useAgent(thread.agentRef, thread.provider);
  const title = shownTitle(thread);
  const permission = usePermission(thread.provider, thread.permission, (level) => void setThreadPermission(thread, level));
  const items = (): MenuItem[] => [
    { id: 'rename', label: tr('Zmień nazwę czatu'), icon: 'edit', testId: 'chat-rename', onSelect: () => setRenaming(true) },
    permission.entry,
    ...(canHandOver(thread.provider)
      ? [{ id: 'terminal', label: tr('Otwórz w terminalu'), icon: 'terminal' as const, disabled: !thread.providerSessionId, testId: 'chat-open-terminal', onSelect: () => void openInTerminal(thread) }]
      : []),
    {
      id: 'archive', label: tr(thread.archived ? 'Przywróć z archiwum' : 'Archiwizuj'), icon: 'archive', testId: 'chat-archive',
      onSelect: () => void archiveThread(thread.id, !thread.archived),
    },
  ];

  return (
    <Head
      agentRef={thread.agentRef}
      provider={thread.provider}
      thread={thread}
      isCompact={isCompact}
      title={isRenaming
        ? (
          <RenameField
            className="chat-head__rename"
            title={title}
            testId="chat-rename-field"
            onDone={(next, isByKey) => {
              setRenaming(false);
              if (next !== null) void renameThread(thread.id, next);
              if (isByKey) composerField()?.focus();
            }}
          />
        )
        : title && title !== name && <h2 className="chat-head__title" title={title}>{title}</h2>}
      chip={<FullAccessChip permission={permission} />}
      model={<ThreadModel form="pill" thread={thread} openKey={thread.id} onChange={(choice) => void chooseThreadModel(thread, choice)} />}
      menu={<>{actions}<MoreButton items={items} /></>}
    />
  );
}

function DraftHeader({ draft, actions, isCompact }: { draft: DraftThread; actions?: ReactNode; isCompact: boolean }) {
  const agent = useAgent(draft.agentRef);
  const provider = draft.provider ?? agent.provider;
  const level = useDraftPermission(draft);
  const { starting = false } = useComposerContent(draftKey(draft));
  const permission = usePermission(provider, level ?? 'ask', (next) => changeDraft(draft, { permission: next }));

  return (
    <Head
      agentRef={draft.agentRef}
      isCompact={isCompact}
      title={null}
      chip={level && <FullAccessChip permission={permission} disabled={starting} />}
      model={<DraftModel form="pill" draft={draft} onChange={(choice, next) => void chooseDraftModel(draft, agent, choice, next)} />}
      menu={<>{actions}{level && !starting && <MoreButton items={() => [permission.entry]} />}</>}
    />
  );
}

export interface ChatHeaderProps {
  /** One of the two is set. */
  thread: ChatThread | null;
  draft: DraftThread | null;
  /** Buttons of the window the chat is in, before "...". */
  actions?: ReactNode;
  /** The two lines of a small window. */
  isCompact?: boolean;
}

export function ChatHeader({ thread, draft, actions, isCompact = false }: ChatHeaderProps): JSX.Element | null {
  if (thread) return <ThreadHeader key={thread.id} thread={thread} actions={actions} isCompact={isCompact} />;
  return draft && <DraftHeader draft={draft} actions={actions} isCompact={isCompact} />;
}
