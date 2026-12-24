/** The head of a chat: whose it is, what it is called, the model and the permission level it runs with, and its actions. */
import { useEffect, useReducer, useRef, useState, type CSSProperties, type JSX, type KeyboardEvent, type ReactNode } from 'react';
import type { ChatResult, ChatThread, ModelInfo, PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { tr as say, useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { useConfirm, type ConfirmOptions } from '../ui/ConfirmDialog';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { AgentAvatar, useAgentJob } from './AgentAvatar';
import { archiveThread, branchThread, useAgent, useAgentUi, useDraftPermission, type DraftThread } from './agentUi';
import { chatFailure } from './chatCall';
import { failureText } from './chatErrors';
import { draftKey, isEmptyContent, useComposerContent } from './composerContent';
import { composerField } from './composerField';
import { hasMessages, hasUnimuxTools, lastTurn, modelChoices, PERMISSION_LABELS, permissionChoices } from './headerLogic';
import { canHandOver, openInTerminal } from './handover';
import { deleteMedia } from './mediaSpace';
import { ThreadCost } from './ThreadCost';
import { REQUESTS, seedRequest } from './chatRequests';
import type { ThreadModel } from './threadModel';
import { useThreadTitle } from './threadMarks';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';

/** The lists as last read, so going from one thread to another does not make the picker blink. */
const modelLists = new Map<ProviderId, readonly ModelInfo[]>();
const NO_MODELS: readonly ModelInfo[] = [];

/** The models `provider` lists; some know them only once a session runs, so `isReady` reads them again. */
export function useModels(provider: ProviderId, isReady: boolean): readonly ModelInfo[] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let isCurrent = true;
    window.mc.chat.models(provider).then((list) => {
      modelLists.set(provider, list);
      if (isCurrent) redraw();
    }, () => undefined);
    return () => { isCurrent = false; };
  }, [provider, isReady]);
  return modelLists.get(provider) ?? NO_MODELS;
}

interface ModelPickerProps {
  provider: ProviderId;
  model: string | null;
  isReady?: boolean;
  disabled?: boolean;
  onChange: (model: string | null) => void;
}

/** Nothing for a provider that lists no models: there is nothing to choose. */
function ModelPicker({ provider, model, isReady = false, disabled, onChange }: ModelPickerProps) {
  const { tr } = useI18n();
  const hidden = useStore((st) => st.s.settings.providers?.[provider]?.hiddenModels);
  const choices = modelChoices(useModels(provider, isReady), hidden, model);
  if (choices.length === 0) return null;
  return (
    <Select
      className="chat-head__model"
      value={model ?? ''}
      disabled={disabled}
      aria-label={tr('Model')}
      testId="chat-model"
      onChange={(e) => { if (e.target.value !== (model ?? '')) onChange(e.target.value || null); }}
    >
      <option value="">{tr('Domyślny')}</option>
      {choices.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
    </Select>
  );
}

/** Asks before an agent gets full access. */
export function confirmFullAccess(confirm: (o: ConfirmOptions) => Promise<boolean>): Promise<boolean> {
  return confirm({
    title: say('Pełny dostęp'),
    message: say('Pełny dostęp pozwala agentowi uruchamiać polecenia i zmieniać pliki bez pytania, także poza projektem.'),
    confirmLabel: say('Włącz pełny dostęp'),
    tone: 'danger',
  });
}

function PermissionPicker({ level, disabled, onChange }: { level: PermissionLevel; disabled?: boolean; onChange: (level: PermissionLevel) => void }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const label = tr(PERMISSION_LABELS[level]);

  async function choose(next: PermissionLevel): Promise<void> {
    if (next === level) return;
    if (next !== 'full' || await confirmFullAccess(confirm)) onChange(next);
  }

  return (
    <Button
      className="chat-head__permission"
      iconRight="chevron-down"
      disabled={disabled}
      title={tr('Uprawnienia')}
      aria-label={`${tr('Uprawnienia')}: ${label}`}
      aria-haspopup="menu"
      testId="chat-permission"
      onClick={(e) => openMenuAt(e.currentTarget, permissionChoices().map(({ value, label: name }) => ({
        id: value, label: tr(name), checked: value === level, testId: `chat-permission-${value}`, onSelect: () => void choose(value),
      })))}
    >
      {label}
    </Button>
  );
}

/** The title as a field: Enter or leaving it saves, Esc does not. */
function RenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const { tr } = useI18n();
  const [text, setText] = useState(title);
  // Closing the field also takes the focus from it.
  const isDone = useRef(false);

  function finish(next: string | null): void {
    if (isDone.current) return;
    isDone.current = true;
    const wanted = next?.trim();
    onDone(wanted && wanted !== title ? wanted : null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    finish(e.key === 'Enter' ? text : null);
    composerField()?.focus();
  }

  return (
    <Input
      className="chat-head__rename"
      value={text}
      autoFocus
      aria-label={tr('Zmień nazwę')}
      testId="chat-rename-field"
      onChange={setText}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={onKeyDown}
      onBlur={() => finish(text)}
    />
  );
}

async function copyDiagnostics(threadId: string): Promise<void> {
  try {
    window.mc.clipboardWrite(await window.mc.chat.diagnostics(threadId));
    toast(say('Skopiowano diagnostykę'));
  } catch {
    toast(say('Nie udało się odczytać diagnostyki.'), 'error');
  }
}

/** Says that a change made during the turn `changedIn` waits for the next one. */
function NextTurnNote({ threadId, changedIn }: { threadId: string; changedIn: string | null }) {
  const { tr } = useI18n();
  const isWaiting = useThreadValue(threadId, (m) => lastTurn(m) === changedIn);
  return isWaiting ? <span className="chat-head__note" role="status" data-testid="chat-next-turn">{tr('Zmiana od następnej tury')}</span> : null;
}

/** What both heads share: the agent, the title, the controls and the switch of the panel beside the chat. */
function Head({ agentRef, provider, hasJob = false, title, children }: { agentRef: string; provider?: ProviderId; hasJob?: boolean; title: ReactNode; children: ReactNode }) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef, provider);
  const job = useAgentJob(agent);
  const settings = useStore((st) => st.s.settings);
  const isPanelOpen = useAgentUi((ui) => ui.rightPanel !== null);
  return (
    <header className="chat-head" data-testid="chat-header">
      <AgentAvatar agent={agent} />
      <span className="chat-head__agent" title={job ? `${agent.name}\n${job}` : agent.name} style={{ '--agent-color': agent.color } as CSSProperties}>{agent.name}</span>
      {hasJob && !agent.builtin && job && <span className="chat-head__job" data-testid="chat-agent-job">{job}</span>}
      {/* A built-in agent has the name of its provider. */}
      {!agent.builtin && <Chip provider={agent.provider}>{providerDisplayName(agent.provider, settings)}</Chip>}
      {title}
      {children}
      <IconButton
        icon="panel-right"
        label={tr('Szczegóły')}
        pressed={isPanelOpen}
        testId="chat-panel-toggle"
        onClick={() => useAgentUi.setState({ rightPanel: isPanelOpen ? null : 'details' })}
      />
    </header>
  );
}

function ThreadHeader({ thread, actions }: { thread: ChatThread; actions?: ReactNode }) {
  const { tr } = useI18n();
  const title = useThreadTitle()(thread);
  const isReady = useThreadValue(thread.id, (m) => m.caps !== null);
  const canBranch = useThreadValue(thread.id, hasMessages);
  const [isRenaming, setRenaming] = useState(false);
  /** The turn during which a change was made that the running session does not take. */
  const [changed, setChanged] = useState<{ in: string | null } | null>(null);

  async function run(call: () => Promise<ChatResult<object>>): Promise<boolean> {
    const failure = await chatFailure(call);
    if (failure) toast(say(failureText(failure)), 'error');
    return failure === null;
  }

  async function change(call: () => Promise<ChatResult<object>>, isLate: (m: ThreadModel) => boolean): Promise<void> {
    const before = chatWire().store(thread.id).get();
    if (await run(call) && isLate(before)) setChanged({ in: lastTurn(before) });
  }

  // A stopped session starts again with the choices as they are then.
  const isLive = ({ caps }: ThreadModel) => caps !== null && thread.status !== 'stopped';

  return (
    <Head
      agentRef={thread.agentRef}
      provider={thread.provider}
      hasJob
      title={isRenaming
        ? (
          <RenameField
            title={title}
            onDone={(next) => {
              setRenaming(false);
              if (next !== null) void run(() => window.mc.chat.rename(thread.id, next));
            }}
          />
        )
        : <h2 className="chat-head__title" title={title}>{title}</h2>}
    >
      {changed && <NextTurnNote threadId={thread.id} changedIn={changed.in} />}
      <ThreadCost thread={thread} />
      <ModelPicker
        provider={thread.provider}
        model={thread.model}
        isReady={isReady}
        // A session that can switch does so before its next turn, one that cannot is started again for it.
        onChange={(model) => void change(() => window.mc.chat.setModel(thread.id, model), (m) => m.working || isLive(m) && !m.caps?.models)}
      />
      <PermissionPicker level={thread.permission} onChange={(level) => void change(() => window.mc.chat.setPermission(thread.id, level), isLive)} />
      {actions}
      {canHandOver(thread.provider) && (
        <IconButton
          icon="terminal"
          label={tr('Otwórz w terminalu')}
          disabled={!thread.providerSessionId}
          testId="chat-open-terminal"
          onClick={() => void openInTerminal(thread)}
        />
      )}
      <IconButton
        icon="more-horizontal"
        label={tr('Więcej')}
        aria-haspopup="menu"
        testId="chat-header-menu"
        onClick={(e) => openMenuAt(e.currentTarget, [
          { id: 'rename', label: tr('Zmień nazwę'), icon: 'edit', testId: 'chat-rename', onSelect: () => setRenaming(true) },
          { id: 'branch', label: tr('Rozgałęź'), icon: 'branch', disabled: !canBranch, testId: 'chat-branch', onSelect: () => void branchThread(thread.id) },
          // The request goes into the composer: never over what the user began there.
          ...(hasUnimuxTools(thread.provider) ? REQUESTS : []).map(({ id, label, icon, text }) => ({
            id, label: tr(label), icon, disabled: !canBranch || thread.archived || !isEmptyContent(thread.id), testId: `chat-${id}`,
            onSelect: () => seedRequest(thread.id, tr(text)),
          })),
          {
            id: 'archive', label: tr(thread.archived ? 'Przywróć z archiwum' : 'Archiwizuj'), icon: 'archive', testId: 'chat-archive',
            onSelect: () => void archiveThread(thread.id, !thread.archived),
          },
          { id: 'diagnostics', label: tr('Kopiuj diagnostykę'), icon: 'copy', testId: 'chat-diagnostics', onSelect: () => void copyDiagnostics(thread.id) },
          { id: 'deleteMedia', label: tr('Usuń obrazy i pliki tego czatu'), icon: 'trash', danger: true, testId: 'chat-delete-media', onSelect: () => void deleteMedia(thread.id) },
        ])}
      />
    </Head>
  );
}

function DraftHeader({ draft }: { draft: DraftThread }) {
  const { tr } = useI18n();
  const { provider } = useAgent(draft.agentRef);
  const permission = useDraftPermission(draft);
  // The thread that is being made has its model and level already.
  const { starting } = useComposerContent(draftKey(draft));
  // An answer that comes after the chat went to another draft must not change that one.
  const change = (part: Partial<DraftThread>) => useAgentUi.setState((ui) => (ui.draft && draftKey(ui.draft) === draftKey(draft) ? { draft: { ...ui.draft, ...part } } : ui));
  return (
    <Head agentRef={draft.agentRef} title={<h2 className="chat-head__title">{tr('Nowy wątek')}</h2>}>
      <ModelPicker provider={provider} model={draft.model} disabled={starting} onChange={(model) => change({ model })} />
      {permission && <PermissionPicker level={permission} disabled={starting} onChange={(level) => change({ permission: level })} />}
    </Head>
  );
}

export interface ChatHeaderProps {
  /** One of the two is set. */
  thread: ChatThread | null;
  draft: DraftThread | null;
  /** Buttons of what else can be done with the thread. */
  actions?: ReactNode;
}

export function ChatHeader({ thread, draft, actions }: ChatHeaderProps): JSX.Element | null {
  if (thread) return <ThreadHeader key={thread.id} thread={thread} actions={actions} />;
  return draft && <DraftHeader draft={draft} />;
}
