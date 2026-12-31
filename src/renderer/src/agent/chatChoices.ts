/** The model and the permissions of the chat in front, as the user changes them: in its head and in the tab `Agent` beside it. */
import type { ChatResult, ChatThread, ModelChoice, PermissionLevel } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { isCustomOrEndpointKey, type ProviderId } from '../../../shared/providers';
import { tr } from '../i18n';
import { fileChoice, NO_CHOICE, rememberChoice } from '../models/choice';
import { toast } from '../store';
import { requestConfirm, type ConfirmOptions } from '../ui/ConfirmDialog';
import { BUILTIN, findAgent, type AgentSummary } from './agentDirectory';
import { permissionOfDraft, providerOfRef, useAgentUi, type DraftThread } from './agentUi';
import { chatFailure } from './chatCall';
import { failureText } from './chatErrors';
import { changeContent, contentOf, draftKey, isAdding, returnToContent, whenAdded } from './composerContent';
import { agentTransportOf } from './composerLogic';
import { asksNobody, lastTurn, levelOn } from './headerLogic';
import { chatWire } from './wire';

/** Asks before an agent gets full access. `isForFile`: its file changes too, and with it every chat and automation to come. */
export function confirmFullAccess(confirm: (o: ConfirmOptions) => Promise<boolean>, isForFile = false): Promise<boolean> {
  return confirm({
    title: tr('Pełny dostęp'),
    message: [
      tr('Pełny dostęp pozwala agentowi uruchamiać polecenia i zmieniać pliki bez pytania, także poza projektem.'),
      ...(isForFile ? [tr('Dotyczy też nowych czatów z tym agentem i jego automatyzacji.')] : []),
    ].join('\n\n'),
    confirmLabel: tr('Włącz pełny dostęp'),
    tone: 'danger',
    cautious: true,
  });
}

/** By thread the turn in which the user heard that a change waits for the next message. */
type Told = Map<string, string | null>;
const toldModel: Told = new Map();
const toldLevel: Told = new Map();
const toldGroup: Told = new Map();

/** Changes something of a thread; what the agent does right now goes on as it began, so the user hears that once in a turn. Whether it is changed. */
async function changeThread(threadId: string, call: () => Promise<ChatResult<object>>, told: Told, note: MessageKey): Promise<boolean> {
  const model = chatWire().store(threadId).get();
  const failure = await chatFailure(call);
  if (failure) {
    toast(tr(failureText(failure)), 'error');
    return false;
  }
  const turn = lastTurn(model);
  if (model.working && told.get(threadId) !== turn) {
    told.set(threadId, turn);
    toast(tr(note));
  }
  return true;
}

/** Another model for this chat alone. */
export const setThreadModel = ({ id }: ChatThread, choice: ModelChoice): Promise<boolean> =>
  changeThread(id, () => window.mc.chat.setModel(id, choice), toldModel, 'Nowy model zacznie od następnej wiadomości.');

/** Without a word a user who took full access back would think it is over. */
export const setThreadPermission = ({ id }: ChatThread, level: PermissionLevel): Promise<boolean> =>
  changeThread(id, () => window.mc.chat.setPermission(id, level), toldLevel, 'Nowe uprawnienia zaczną działać od następnej wiadomości. Aby zadziałały od razu, zatrzymaj agenta.');

/** 1.3.1: the group of accounts of this chat alone; without one the agent's holds. */
export const setThreadGroup = ({ id }: ChatThread, group: string | undefined): Promise<boolean> =>
  changeThread(id, () => window.mc.chat.setAccountGroup(id, group ?? null), toldGroup, 'Czat użyje tej grupy od następnej wiadomości.');

/** Another model for this chat and for the next ones begun by hand with its agent, as long as it is one of the agent's own provider. */
export async function chooseThreadModel(thread: ChatThread, choice: ModelChoice): Promise<void> {
  if (!await setThreadModel(thread, choice)) return;
  const agent = providerOfRef(thread.agentRef);
  if (agent?.provider === thread.provider) rememberChoice(thread.agentRef, thread.provider, choice, fileChoice(agent));
}

/** Puts a change into a draft that is still in the chat; an answer that comes after the chat went to another one must not change that one. */
export const changeDraft = (draft: DraftThread, part: Partial<DraftThread>): void =>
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

/**
 * The providers a chat that has not begun can go to. The file of a project may come from someone else's commit: it never gets one
 * that asks nobody. A provider of the user has no agent of its own: only agents they made run on it.
 */
export const mayGoTo = (agent: Pick<AgentSummary, 'builtin' | 'scope'>, provider: ProviderId): boolean =>
  (agent.builtin ? !isCustomOrEndpointKey(provider) : agent.scope !== 'project' || !asksNobody(agentTransportOf(provider)));

/** Another model, maybe of another provider, for a chat that has not begun; whether it has it now. `isForFile`: the file of its agent gets it too. */
export async function setDraftModel(draft: DraftThread, agent: AgentSummary, choice: ModelChoice, next: ProviderId, isForFile = false): Promise<boolean> {
  const provider = draft.provider ?? agent.provider;
  if (next === provider) {
    changeDraft(draft, choice);
    return true;
  }
  const level = permissionOfDraft(draft) ?? 'ask';
  const isRaised = levelOn(agentTransportOf(next), level) === 'full' && levelOn(agentTransportOf(provider), level) !== 'full';
  if (isRaised && !await confirmFullAccess(requestConfirm, isForFile)) return false;
  // A picture that is still being read would stay behind.
  if (isAdding(contentOf(draftKey(draft)))) await whenAdded(draftKey(draft));
  // The user sent it meanwhile: it goes to the one it was written to.
  if (contentOf(draftKey(draft)).starting) return false;
  moveDraft(draft, next, choice);
  return true;
}

/** `setDraftModel`, kept for the next chats too. An own agent has another provider for this chat only. */
export async function chooseDraftModel(draft: DraftThread, agent: AgentSummary, choice: ModelChoice, next: ProviderId): Promise<void> {
  if (!await setDraftModel(draft, agent, choice, next)) return;
  if (agent.builtin) rememberChoice(BUILTIN + next, next, choice, NO_CHOICE);
  else if (next === agent.provider) rememberChoice(draft.agentRef, next, choice, fileChoice(agent));
}
