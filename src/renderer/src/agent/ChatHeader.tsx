/** The head of a chat: whose it is, what it is called, the model it runs, and behind one button what else can be done with it. */
import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { type ChatResult, type ChatThread, type ModelChoice, type PermissionLevel } from '../../../shared/chat';
import { isCustomOrEndpointKey, providerDisplayName, type ProviderId } from '../../../shared/providers';
import { tr as say, useI18n } from '../i18n';
import { fileChoice, NO_CHOICE, rememberChoice, rememberOwnDefault } from '../models/choice';
import { ModelPicker } from '../models/ModelPicker';
import { isTabShown, toggleRightTab, useFrame } from '../shell/rightPanelStore';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { requestConfirm, useConfirm, type ConfirmOptions } from '../ui/ConfirmDialog';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import type { MenuItem } from '../ui/types';
import { AgentAvatar } from './AgentAvatar';
import { BUILTIN, findAgent, moodOf } from './agentDirectory';
import { archiveThread, openThread, providerOfRef, renameThread, useAgent, useAgentUi, useDraftChoice, useDraftPermission, type DraftThread } from './agentUi';
import { chatFailure } from './chatCall';
import { failureText } from './chatErrors';
import { changeContent, contentOf, draftKey, isAdding, returnToContent, useComposerContent, whenAdded } from './composerContent';
import { composerField } from './composerField';
import { agentTransportOf } from './composerLogic';
import { canHandOver, openInTerminal } from './handover';
import { asksNobody, lastTurn, levelOn, PERMISSION_LABELS, permissionChoices, permissionNote } from './headerLogic';
import { RenameField } from './RenameField';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';

/** Asks before an agent gets full access. */
export function confirmFullAccess(confirm: (o: ConfirmOptions) => Promise<boolean>): Promise<boolean> {
  return confirm({
    title: say('Pełny dostęp'),
    message: say('Pełny dostęp pozwala agentowi uruchamiać polecenia i zmieniać pliki bez pytania, także poza projektem.'),
    confirmLabel: say('Włącz pełny dostęp'),
    tone: 'danger',
    cautious: true,
  });
}

interface Permission {
  level: PermissionLevel;
  items: MenuItem[];
  /** Its row in the menu "..." of a chat. */
  entry: MenuItem;
}

/** The level of a chat and the three to choose from. A yes to full access counts for this chat only. */
function usePermission(provider: ProviderId, wanted: PermissionLevel, onChange: (level: PermissionLevel) => void): Permission {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const settings = useStore((st) => st.s.settings);
  const transport = agentTransportOf(provider);
  const level = levelOn(transport, wanted);

  async function choose(next: PermissionLevel): Promise<void> {
    if (next === level) return;
    if (next !== 'full' || await confirmFullAccess(confirm)) onChange(next);
  }

  const choices = permissionChoices().map(({ value, label }): MenuItem => ({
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

/** The chat of the agent that started this one. */
function ParentLink({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const parent = useThread(threadId);
  const { name } = useAgent(parent?.agentRef ?? '', parent?.provider);
  if (!parent) return null;
  return (
    <Button variant="ghost" size="sm" icon="chevron-left" className="chat-head__parent" aria-label={tr('Wróć do czatu: {name}', { name })} title={parent.title || name} testId="chat-parent" onClick={() => openThread(parent.id)}>
      {name}
    </Button>
  );
}

interface HeadProps {
  agentRef: string;
  provider?: ProviderId;
  thread?: ChatThread;
  /** The title, or the field to change it; nothing while there is none. */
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
  const parentId = thread?.spawn?.byThreadId;
  const who = (
    <>
      {parentId && <ParentLink threadId={parentId} />}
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
      {isCompact ? <><div className="chat-head__line">{who}{chip}{menu}</div><div className="chat-head__line">{title}{model}</div></> : <>{who}{title}<span className="chat-head__space" />{chip}{model}{menu}</>}
    </header>
  );
}

function ThreadHeader({ thread, actions, isCompact }: { thread: ChatThread; actions?: ReactNode; isCompact: boolean }) {
  const { tr } = useI18n();
  const isReady = useThreadValue(thread.id, (m) => m.caps !== null);
  const reported = useThreadValue(thread.id, (m) => m.model);
  const isOwnModel = useStore((st) => st.s.settings.providers?.[thread.provider]?.defaultModel) === undefined && thread.model === null;
  useEffect(() => {
    if (isOwnModel && reported) rememberOwnDefault(thread.provider, reported, thread.updatedAt);
  }, [thread.provider, isOwnModel, reported]); // eslint-disable-line react-hooks/exhaustive-deps
  const [isRenaming, setRenaming] = useState(false);
  /** The turn in which the user heard that a new model waits for the next message. */
  const told = useRef<string | null | undefined>(undefined);
  /** The same of new permissions. */
  const toldLevel = useRef<string | null | undefined>(undefined);

  async function run(call: () => Promise<ChatResult<object>>): Promise<boolean> {
    const failure = await chatFailure(call);
    if (failure) toast(say(failureText(failure)), 'error');
    return failure === null;
  }

  async function changeModel(choice: ModelChoice): Promise<void> {
    const model = chatWire().store(thread.id).get();
    if (!await run(() => window.mc.chat.setModel(thread.id, choice))) return;
    const agent = providerOfRef(thread.agentRef);
    // The next chat begun by hand with the agent starts with it, as long as it is a choice among the models of its own provider.
    if (agent?.provider === thread.provider) rememberChoice(thread.agentRef, thread.provider, choice, fileChoice(agent));
    const turn = lastTurn(model);
    if (!model.working || told.current === turn) return;
    told.current = turn;
    toast(say('Nowy model zacznie od następnej wiadomości.'));
  }

  async function changePermission(level: PermissionLevel): Promise<void> {
    const model = chatWire().store(thread.id).get();
    if (!await run(() => window.mc.chat.setPermission(thread.id, level))) return;
    const turn = lastTurn(model);
    // The agent goes on with what it had: without a word a user who took full access back would think it is over.
    if (!model.working || toldLevel.current === turn) return;
    toldLevel.current = turn;
    toast(say('Nowe uprawnienia zaczną działać od następnej wiadomości. Aby zadziałały od razu, zatrzymaj agenta.'));
  }

  const permission = usePermission(thread.provider, thread.permission, (level) => void changePermission(level));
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
            title={thread.title}
            testId="chat-rename-field"
            onDone={(next, isByKey) => {
              setRenaming(false);
              if (next !== null) void renameThread(thread.id, next);
              if (isByKey) composerField()?.focus();
            }}
          />
        )
        : thread.title && <h2 className="chat-head__title" title={thread.title}>{thread.title}</h2>}
      chip={<FullAccessChip permission={permission} />}
      model={(
        <ModelPicker
          form="pill"
          provider={thread.provider}
          choice={{ model: thread.model, effort: thread.effort ?? null }}
          reported={reported}
          isReady={isReady}
          disabled={thread.archived || isStarting(thread)}
          openKey={thread.id}
          onChange={(choice) => void changeModel(choice)}
        />
      )}
      menu={<>{actions}<MoreButton items={items} /></>}
    />
  );
}

/** Puts a change into a draft that is still in the chat; an answer that comes after the chat went to another one must not change that one. */
const changeDraft = (draft: DraftThread, part: Partial<DraftThread>): void =>
  useAgentUi.setState((ui) => (ui.draft && draftKey(ui.draft) === draftKey(draft) ? { draft: { ...ui.draft, ...part } } : ui));

/** Another provider for a chat that has not begun: a built-in agent becomes the one of that provider, an own agent keeps its face and its instructions. */
function moveDraft(draft: DraftThread, provider: ProviderId, choice: ModelChoice): void {
  const agent = findAgent(draft.agentRef);
  if (!draft.agentRef.startsWith(BUILTIN)) return changeDraft(draft, { ...choice, provider: provider === agent?.provider ? undefined : provider });
  const now = useAgentUi.getState().draft;
  if (!now || draftKey(now) !== draftKey(draft)) return;
  const next: DraftThread = { ...now, ...choice, agentRef: BUILTIN + provider };
  // What was written goes along.
  returnToContent(draftKey(next), contentOf(draftKey(draft)));
  changeContent(draftKey(draft), { text: '', attachments: [], quotes: undefined });
  useAgentUi.setState({ draft: next, selectedAgentRef: next.agentRef });
}

function DraftHeader({ draft, actions, isCompact }: { draft: DraftThread; actions?: ReactNode; isCompact: boolean }) {
  const agent = useAgent(draft.agentRef);
  const provider = draft.provider ?? agent.provider;
  const level = useDraftPermission(draft);
  const { model, effort } = useDraftChoice(draft);
  // The thread that is being made has its model and level already.
  const { starting = false, due = false } = useComposerContent(draftKey(draft));
  const permission = usePermission(provider, level ?? 'ask', (next) => changeDraft(draft, { permission: next }));
  // The file of a project may come from someone else's commit: it never gets a provider that asks nobody.
  // A provider of the user has no agent of its own: only agents they made run on it.
  const offers = (id: ProviderId): boolean => (agent.builtin ? !isCustomOrEndpointKey(id) : agent.scope !== 'project' || !asksNobody(agentTransportOf(id)));

  async function changeModel(choice: ModelChoice, next: ProviderId): Promise<void> {
    if (next === provider) {
      changeDraft(draft, choice);
    } else {
      const before = levelOn(agentTransportOf(provider), level ?? 'ask');
      const isRaised = levelOn(agentTransportOf(next), level ?? 'ask') === 'full' && before !== 'full';
      if (isRaised && !await confirmFullAccess(requestConfirm)) return;
      // A picture that is still being read would stay behind.
      if (isAdding(contentOf(draftKey(draft)))) await whenAdded(draftKey(draft));
      // The user sent it meanwhile: it goes to the one it was written to.
      if (contentOf(draftKey(draft)).starting) return;
      moveDraft(draft, next, choice);
    }
    // An own agent has another provider for this chat only.
    const ref = agent.builtin ? BUILTIN + next : draft.agentRef;
    if (agent.builtin || next === agent.provider) rememberChoice(ref, next, choice, agent.builtin ? NO_CHOICE : fileChoice(agent));
  }

  return (
    <Head
      agentRef={draft.agentRef}
      isCompact={isCompact}
      title={null}
      chip={level && <FullAccessChip permission={permission} disabled={starting} />}
      model={<ModelPicker form="pill" provider={provider} choice={{ model, effort }} offers={offers} disabled={starting || due} onChange={(choice, next) => void changeModel(choice, next)} />}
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
