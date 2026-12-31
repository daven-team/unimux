/**
 * Agent mode (1.3.0): thread index, wire and request types shared by the bridge and the chat UI; the serde camelCase mirror
 * of Rust `unimux_chat::{adapter, thread}` (contract 5.3 and 7.2). Optional fields (`?`) may be absent; `T | null` fields
 * are always present.
 */
import { isGroupId } from './accountGroups';
import type { Answers, ContextUse, FailKind, LimitWindow, QueuedMessage, ThreadEvent, TitleSource, TokenCounts, TurnOrigin } from './chatEvents';
import type { ChatMedia, ChatMediaApi, LinkTarget } from './chatMedia';
import type { ConductorChannel, ConductorRequestView } from './conductor';
import type { RemovalAnswer, RemovalChoice, RemovalFacts, RemovalTarget } from './agentRemoval';
import type { ChatMarks, MarkPatch } from './chatMarks';
import type { TurnTrace } from './chatTrace';
import type { AutomationOrigin } from './orchestration';
import { isChatModel, isEffort, isProviderKey, type ProviderId } from './providers';
import { SPEAKERS, type SpeakerId } from './voice';

export type PermissionLevel = 'ask' | 'auto' | 'full';
export type SendMode = 'queue' | 'steer';

export type AttachmentKind = 'path' | 'image';
export interface Attachment {
  kind: AttachmentKind;
  path: string;
  mime: string | null;
  /** The copy unimux keeps of it. */
  media?: ChatMedia;
  /** The smaller copy the agent gets of a picture that is too large for it. */
  small?: ChatMedia;
  /** Only in a message that the page sends: the draft its copies lie in (`MediaOwner`). With the message they go into the thread. */
  draft?: string;
}

export interface UserInput {
  text: string;
  attachments: Attachment[];
}

/** The user's answer to an approval request. */
export interface ApprovalDecision {
  optionId: string;
  note?: string;
  answers?: Answers;
  updatedInput?: unknown;
}

export type ChatErrorCode =
  | 'capReached'
  | 'versionBlocked'
  | 'versionTooOld'
  | 'notInstalled'
  | 'signedOut'
  | 'ownedElsewhere'
  | 'folderUntrusted'
  | 'unknownThread'
  | 'busy'
  | 'refused'
  | 'processExited'
  | 'failed';

export type ThreadStatus = 'idle' | 'starting' | 'resuming' | 'working' | 'needsYou' | 'stopped' | 'error';

export interface ChatThread {
  id: string;
  agentRef: string;
  projectId: string;
  cwd: string;
  worktree?: { path: string; branch: string };
  /** It is to work in a git worktree of its own that is not made yet; `chosen`: where Git makes it. */
  worktreeDue?: { chosen?: { path: string; branch: string } };
  /** It was archived while threads may have been missing, so its worktree stayed: it goes at a later start. */
  worktreeWaits?: boolean;
  title: string;
  titleSource: TitleSource;
  provider: ProviderId;
  model: string | null;
  /** The effort the user chose for it; absent: the one the model has by itself. */
  effort?: string;
  /** 1.3.1: the group of accounts the user chose for it; absent: the one of its agent. */
  accountGroup?: string;
  /** The user took back the effort they chose, and the session of the provider still has it. */
  effortDue?: true;
  providerSessionId?: string;
  permission: PermissionLevel;
  status: ThreadStatus;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  parentThreadId?: string;
  branchFromItemId?: string;
  channelId?: string;
  spawn?: { byThreadId?: string; byCellId?: string; depth: number; at: number };
  /** The automation that started the thread. */
  automation?: AutomationOrigin;
  unread: number;
  needsYou: boolean;
  /** The questions the user has not answered and that no session waits for (the `question` items). */
  openQuestions?: number;
  /** Why the last turn failed while the user did not look at the thread; gone once they do or the next turn starts. */
  unseenFailure?: FailKind;
  /** Why `status` is `error`; an error of an earlier build has none. */
  failure?: FailKind;
  /**
   * What keeps it from going on by itself, for a thread at rest; gone once the next turn starts. `queue`: messages wait in its
   * queue until the user lets them go. `cut-off`: the end of unimux cut its last turn off. `limit`: that turn ended on a usage limit.
   */
  standstill?: 'queue' | 'cut-off' | 'limit';
  /** 1.3.1: its last work was stopped before it was done; gone once the next turn starts. */
  stopped?: true;
  /** The turns with a known price added up. */
  costUsd?: number | null;
  /** Some turns had no price, so `costUsd` is less than the thread cost. */
  costPartial?: boolean;
  tokens?: TokenCounts;
  /** How full its conversation is; absent: nobody knows. */
  context?: ContextUse;
  /** The last thing said in it, as one line of at most 160 characters, secrets masked; `kind`: a message without text. */
  lastMessage?: { from: 'user' | 'agent'; text: string; at: number; kind?: 'picture' | 'file' };
  /** What it waits for the user with, in short. Absent also when the answer is a secret; `text` is empty when the program does not say what it wants. */
  asks?: { kind: 'permission' | 'question'; text: string };
  /** What it owes to the agents that wrote to it. `to`: the chat that asked, `batch`: the turn it asked in. Rust `talk.rs` has the rest. */
  talk?: {
    owed?: readonly { to: string; batch: string; state: { kind: 'sending' | 'waiting' | 'working' | 'ended' }; /** 1.3.1: see `root`. */ root?: { threadId: string; turnId: string } }[];
    /** The turn of the user that its work goes back to, over any number of agents between. */
    root?: { threadId: string; turnId: string };
  };
  /** What ended without an answer of the user; gone once they open the chat, write in it or answer there. `text` is empty when it was about a secret or nobody knows what. */
  missed?: { text: string; at: number };
  /** The user wrote in it. */
  userWrote?: true;
  /** When it goes on by itself after a usage limit, as the user asked. */
  resumeAt?: number;
  /** The main chat of its agent in its project: at most one open one for each pair of them. */
  isMain?: true;
  /** Its first message waits until a session is free (`whenFull: 'wait'`). */
  waitsForPlace?: true;
  /** The user marked it unread from this item on. */
  unreadFrom?: string;
  /** Its session began in a terminal. */
  adopted?: true;
}

/** The message that lets an agent go on where it stopped (`CONTINUE_TEXT` in `unimux_chat::policy`). */
export const GO_ON_TEXT = 'continue';

/** One line of `<data>/chat/threads/<threadId>.jsonl`. */
export interface PersistedEvent {
  seq: number;
  at: number;
  event: ThreadEvent;
}

/** A page of a thread's events, newest last; `cursor` reads the next older page. */
export interface ThreadPage {
  threadId: string;
  events: PersistedEvent[];
  cursor: string | null;
  hasOlder: boolean;
  /** Only on the newest page: it holds everything the batches up to this `seq` brought for the thread, nothing of later ones. */
  wireSeq?: number;
}

export interface WireThread {
  threadId: string;
  events: ThreadEvent[];
  status?: ThreadStatus;
}

/** What one window receives on the `chat` port, at most once per 16 ms; `seq` grows, with gaps. */
export interface ChatWireBatch {
  seq: number;
  threads: WireThread[];
}

export interface StartThreadRequest {
  /** The id the thread gets (a new UUID), so that whoever starts it can stop it while the start still waits. */
  threadId?: string;
  agentRef?: string;
  provider?: ProviderId;
  model?: string;
  /** Belongs to `model`: a model that comes without one runs with its own default, never with the level of the agent's file. */
  effort?: string;
  /** 1.3.1: the group of accounts the user chose for it. */
  accountGroup?: string;
  projectId: string;
  cwd?: string;
  permission?: PermissionLevel;
  title?: string;
  parentThreadId?: string;
  channelId?: string;
  initialMessage?: UserInput;
  origin?: TurnOrigin;
  automation?: AutomationOrigin;
  worktree?: boolean;
  /** The agent that asks for the thread, and the depth the thread gets (`ChatThread.spawn`). */
  spawn?: { byThreadId?: string; byCellId?: string; depth: number };
  /** What it is to be; absent: a thread. A main chat becomes a thread when its agent has an open one in the project, so no message is lost. */
  place?: 'main' | 'thread';
  /** What to do when every session is busy; absent: refuse. */
  whenFull?: 'refuse' | 'wait';
}

/** A folder the user has to trust before an agent starts in it, and the files in it that can name programs. */
export interface UntrustedFolder {
  path: string;
  files: string[];
}

/** `key`: a message key that tells the user more than the code does; `folder`: what to ask about (`folderUntrusted`). */
export type ChatResult<T> = ({ ok: true } & T) | { ok: false; code: ChatErrorCode; message?: string; key?: string; folder?: UntrustedFolder };

/** A thread, or the folder of a project for a thread that has not begun. */
export type FolderPlace = { threadId: string } | { projectId: string; provider: ProviderId };

export interface ThreadFilter {
  projectId?: string;
  agentRef?: string;
  includeArchived?: boolean;
}

export interface ModelInfo {
  id: string;
  label: string;
  default?: boolean;
  hidden?: boolean;
  /** The heading it stands under in a long list. */
  group?: string;
  free?: boolean;
  /** The efforts it takes, the lowest first; absent when it takes none. */
  efforts?: string[];
  defaultEffort?: string;
}

/**
 * The models of a provider. `live`: its program told them now; `saved`: the last list it told; `known`: the names unimux has
 * for its program; `none`: no list. `problem`: why there is no live one.
 */
export interface ModelList {
  source: 'live' | 'saved' | 'known' | 'none';
  /** When the program told a saved list. */
  at?: number;
  models: ModelInfo[];
  problem?: 'notInstalled' | 'signedOut' | 'tooOld' | 'failed';
  /** The model the settings of the project asked about (`projectId`) name for its sessions. */
  projectModel?: string;
}

/** `null`: the model the program takes by itself, the effort the model has by itself. */
export interface ModelChoice {
  model: string | null;
  effort: string | null;
}

/** What "open in terminal" hands to a cell: resume `sessionId` of `provider` in `cwd`. */
export interface TerminalHandoff {
  cellCommand: 'resume';
  provider: ProviderId;
  sessionId: string;
  cwd: string;
}

/** What `chat:threads` reports: the threads that changed (whole) and the ids that are gone. */
export interface ThreadsChange {
  upserts: ChatThread[];
  removed: string[];
}

/**
 * `window.mc.chat` (contract 7.2). While the `agentMode` switch is off the reads answer empty values and every `ChatResult`
 * is `{ ok: false, code: 'refused' }`. The streaming comes over the `mc:chat-port` MessagePort (`ChatWireBatch`).
 */
export interface ChatApi {
  start(req: StartThreadRequest): Promise<ChatResult<{ thread: ChatThread }>>;
  /** `byAgent`: an agent sends it and the user only agreed to the text, so its turn is none of theirs. */
  send(threadId: string, input: UserInput, mode: SendMode, byAgent?: true): Promise<ChatResult<{}>>;
  /** Replaces the queued messages of a thread. */
  setQueue(threadId: string, items: QueuedMessage[]): Promise<ChatResult<{}>>;
  /**
   * Sends a queued message now: into the running turn, or as the next one when an automation queued it. A thread at rest
   * starts with it. It stays in the queue when that is refused; one that is no longer there went out already.
   */
  sendQueued(threadId: string, messageId: string): Promise<ChatResult<{}>>;
  /** The user edits a queued message: it and what they queued behind it stay there until `null`, or for some minutes. */
  holdQueued(threadId: string, messageId: string | null): Promise<ChatResult<{}>>;
  /** The user stops the turn or the start; what they queued waits until they send one of the messages or a new one. */
  interrupt(threadId: string): Promise<ChatResult<{}>>;
  /**
   * Goes on after a turn that failed or was stopped: `input` starts the next turn, before the queue. Nothing happens when the
   * turn is no longer the last one, so it never goes out twice.
   */
  goOn(threadId: string, turnId: string, input: UserInput): Promise<ChatResult<{}>>;
  respond(requestId: string, decision: ApprovalDecision): Promise<ChatResult<{}>>;
  /**
   * Answers an open `question` item: question and answer go to the agent as a message of the user. `null` closes it without
   * an answer. `refused` when it is not open any more.
   */
  answerQuestion(threadId: string, itemId: string, answers: Answers | null): Promise<ChatResult<{}>>;
  /** Stops the session of a thread; the next message resumes it. */
  close(threadId: string): Promise<ChatResult<{}>>;
  /** The model and the effort from the next turn on. */
  setModel(threadId: string, choice: ModelChoice): Promise<ChatResult<{}>>;
  setPermission(threadId: string, level: PermissionLevel): Promise<ChatResult<{}>>;
  /** 1.3.1: the group of accounts of the thread, from its next message on; `null`: the one of its agent. */
  setAccountGroup(threadId: string, group: string | null): Promise<ChatResult<{}>>;
  list(filter?: ThreadFilter): Promise<ChatThread[]>;
  /**
   * The threads that are not archived, also while Agent mode is off, when `list` answers none. Rejects when they cannot be read.
   */
  saved(): Promise<ChatThread[]>;
  /** The newest page, or the next older one of a `cursor`. */
  read(threadId: string, cursor?: string | null): Promise<ChatResult<{ page: ThreadPage }>>;
  rename(threadId: string, title: string): Promise<ChatResult<{}>>;
  archive(threadId: string, archived: boolean): Promise<ChatResult<{}>>;
  /** A new thread that goes on from an item of a thread, or from its end; files stay as they are now. */
  branch(threadId: string, fromItemId?: string): Promise<ChatResult<{ thread: ChatThread }>>;
  /** Stops the session of a thread and gives it up for a terminal cell; `busy` while the agent works or waits for an answer. */
  openInTerminal(threadId: string): Promise<ChatResult<{ handoff: TerminalHandoff }>>;
  /** Goes on with the conversation of a stopped cell in a thread; the next start of the cell is a new conversation. */
  adoptCell(cellId: string): Promise<ChatResult<{ thread: ChatThread }>>;
  /**
   * `refresh` asks the program of the provider again. `ifUnknown` asks it at the side when nobody knows its models for this version and account.
   * `chat:models` tells when a list changed.
   */
  models(provider: ProviderId, options?: { refresh?: boolean; ifUnknown?: boolean; projectId?: string }): Promise<ModelList>;
  /** The user saw the answers and failures of these threads without opening them. A failure only they can clear (a sign-in, a version) stays until they open the thread. */
  markRead(threadIds: string[]): Promise<ChatResult<{}>>;
  /** Every thread with a text the user has not sent. */
  draftThreads(threadIds: string[]): Promise<ChatResult<{}>>;
  /** Goes on by itself once the usage limit that ended the last turn is over (`ChatThread.resumeAt`). */
  resumeAtReset(threadId: string): Promise<ChatResult<{}>>;
  cancelResume(threadId: string): Promise<ChatResult<{}>>;
  /** The newest limit windows each provider reported. */
  limits(): Promise<Record<ProviderId, LimitWindow[]>>;
  /** Makes the conversation shorter to fit the model, as a turn of its own. `busy` while a turn runs, `refused` when the agent cannot. */
  compact(threadId: string): Promise<ChatResult<{}>>;
  /**
   * A question beside the conversation: nothing of it goes into the chat. One at a time (`busy`), at most `MAX_ASIDE` characters.
   * The earlier pairs of the thread go with it until `closeAside`.
   */
  askAside(threadId: string, question: string): Promise<ChatResult<{ answer: string }>>;
  /** The question under way answers `refused`. */
  stopAside(threadId: string): Promise<ChatResult<{}>>;
  /** Stops it and forgets all pairs. */
  closeAside(threadId: string): Promise<ChatResult<{}>>;
  /** The text of a bug report about a thread, secrets masked; empty for an unknown thread. */
  diagnostics(threadId: string): Promise<string>;
  /** The thread this window shows (`null`: none): its text streams to this window and it counts as read. */
  visible(threadId: string | null): void;
  /** Stops every agent another agent started, threads and cells (the cells also with the switch off); answers how many. */
  stopAgentStarted(): Promise<number>;
  /** The folders in which agents may start, also with the switch off; without those the user trusts in Claude Code or Codex. */
  trustedFolders(): Promise<string[]>;
  /** The folder the user has to trust before an agent works there, `null`: none. */
  folderToTrust(place: FolderPlace): Promise<UntrustedFolder | null>;
  /** The user trusts the folder `path`, as a `folderUntrusted` result named it. */
  trustFolder(path: string): Promise<ChatResult<{}>>;
  distrustFolder(path: string): Promise<ChatResult<{}>>;
  /** What the user allowed agents for good, the newest first. Only the answer to a card adds to it. */
  consents(): Promise<Consent[]>;
  /** Takes one back: agents ask again, also in chats that run. */
  removeConsent(id: string): Promise<ChatResult<{}>>;
  /** Stops the agents that work for a thread, over every level, and answers how many. The thread itself goes on. `only`: just this one of them, with those that work for it. */
  stopHelpers(threadId: string, only?: string): Promise<number>;
  /** Hands the last answer of a thread to the main chat of its agent, and answers which one that is. Makes it when there is none. */
  passOn(threadId: string): Promise<ChatResult<{ threadId: string }>>;
  /** Marks a thread unread from `itemId` on, or from its last answer. */
  markUnread(threadId: string, itemId?: string): Promise<ChatResult<{}>>;
  /** The pins and reactions of a thread; `chat:marksChanged` brings every change. */
  marks(threadId: string): Promise<ChatMarks>;
  setMark(threadId: string, itemId: string, patch: MarkPatch): Promise<ChatResult<{ marks: ChatMarks }>>;
  /** Takes a message out of the chat for good; the agent may still remember it. `busy` while the thread works. */
  deleteMessage(threadId: string, itemId: string): Promise<ChatResult<{}>>;
  /** What a turn did and how long each step took. */
  trace(threadId: string, turnId: string): Promise<ChatResult<{ trace: TurnTrace }>>;
  /** What would go with an agent or a chat. Changes nothing. */
  removalFacts(what: RemovalTarget): Promise<ChatResult<{ facts: RemovalFacts }>>;
  /** Removes it with all of that and answers what is left. */
  removeForGood(what: RemovalTarget, choice: RemovalChoice): Promise<ChatResult<{ answer: RemovalAnswer }>>;
  /** The pictures and files of the chats. */
  media: ChatMediaApi;
  /** Where a link in a message of the thread leads. Reads nothing of the file. */
  resolveLink(threadId: string, text: string): Promise<ChatResult<{ target: LinkTarget }>>;
  /** The conductor channels: a lead agent and its members on one conversation. */
  channels: {
    /** Of one project, or all. */
    list(projectId?: string): Promise<ConductorChannel[]>;
    /** Adds or replaces a channel and answers it as saved; `refused` when the project or an agent does not exist. */
    save(channel: ConductorChannel): Promise<ChatResult<{ channel: ConductorChannel }>>;
    /** Removes a channel and archives its threads; `busy` while one of them works. */
    remove(id: string): Promise<ChatResult<{}>>;
    /**
     * Sends a request of the channel to these members instead. Work a member has not begun is cancelled, work it has begun
     * goes on; `refused` when the request is finished or somebody is not a member.
     */
    reroute(channelId: string, requestId: string, memberRefs: string[]): Promise<ChatResult<{}>>;
    /** Stops what one member does or is about to begin for the request; its other tasks go on. */
    stopTask(channelId: string, requestId: string, memberRef: string): Promise<ChatResult<{}>>;
    /** The requests of a channel, the oldest first; `chat:conductor` tells when they changed. */
    requests(channelId: string): Promise<ConductorRequestView[]>;
  };
}

/** Spawn limits for agent requests (spec 5.5.14), checked by `unimux_chat::caps::decide`. */
export interface AgentModeCaps {
  perProject: number;
  maxDepth: number;
  perMinute: number;
  perDay: number;
  /** Turns of agents that one message of the user may lead to; absent: `PER_REQUEST_DEFAULT`. */
  perRequest?: number;
}

/** `caps.perRequest` while none is saved (`SpawnCaps::default` in Rust). */
export const PER_REQUEST_DEFAULT = 30;
export const perRequestOf = ({ perRequest }: AgentModeCaps): number => perRequest ?? PER_REQUEST_DEFAULT;

/** Something the user allowed for good in one project; Rust `unimux_chat::consents::Consent`. `folder`: seen from the project, `.` is its own. */
export type Consent = { id: string; projectId: string; root: string; at: number } & (
  | { kind: 'command'; command: string; shell: string; folder: string }
  /** Every call that begins with `rule`, as `npm run`. */
  | { kind: 'commands'; rule: string; folder: string }
  | { kind: 'edits' }
  | { kind: 'tool'; provider: ProviderId; tool: string; name: string }
  /** One call of a tool that runs what `input` says, with just this input. */
  | { kind: 'toolCall'; provider: ProviderId; tool: string; name: string; input: unknown }
);

/** `settings.agentMode` (contract 5.2): the only chat data in `state.json`; Rust `unimux_chat::settings::AgentModeSettings`. */
export interface AgentModeSettings {
  maxLiveSessions: number;
  idleStopMinutes: number;
  approvalTimeoutMinutes: number;
  defaultPermission: 'ask' | 'auto';
  /** The user picked `defaultPermission`. Earlier builds wrote `ask` for everybody, so without this it is nobody's choice. */
  permissionChosen?: true;
  openThreads: string[];
  /** The open threads that were in the chat, the last one first. Without the field nobody knows yet; an older version leaves it as it is. */
  shownThreads?: string[];
  archiveAfterDays: number;
  caps: AgentModeCaps;
  /** The steps of a finished turn: one row (also without the field) or all of them. An older version leaves it as it is. */
  turnSteps?: TurnSteps;
  /** Ctrl+Enter (Cmd+Enter) sends and Enter starts a new line; absent: Enter sends. */
  sendKey?: 'modEnter';
  /** What the user chose last for an agent, by its `agentRef`; the next chats begun by hand with it start so. */
  lastChoice?: Record<string, LastModelChoice>;
  /** The rows of the list of agents as the user put them: the `agentRef` of an agent, `channel:<id>` of a group. Absent until they move one. */
  listOrder?: string[];
  /** The ids of the groups that are folded there. */
  listFolded?: string[];
  /** The user turned off what a new chat offers to begin with. An older version leaves it as it is. */
  firstSteps?: false;
  /** What the user chose for one agent, by its `agentRef`, or for a group, by `channel:<id>`; at most 500. */
  agents?: Record<string, AgentPrefs>;
}

export interface AgentPrefs {
  /** Its own voice; absent: the one of the settings. */
  speaker?: SpeakerId;
  /** No alert of it, not even for a question; its state still shows in the list. */
  isQuiet?: true;
  /** It goes on by itself once the limit is over. */
  onLimit?: 'resume';
  /** The main chat does not show how the threads the user started ended. */
  hidesResults?: true;
  /** 1.3.1: the group of accounts its new chats and cells work with (shared/accountGroups.ts). */
  accountGroup?: string;
}

/** `base`: what the file of the agent said when the user chose. The choice ends once the file says something else. */
export interface LastModelChoice extends ModelChoice {
  provider: ProviderId;
  /** When the user chose, in ms: past the limit the oldest choices go. The order of the keys does not tell, a changed one keeps its place. */
  at: number;
  base?: ModelChoice;
}

export type TurnSteps = 'folded' | 'open';

export const AGENT_MODE_DEFAULTS: AgentModeSettings = {
  maxLiveSessions: 6,
  idleStopMinutes: 10,
  approvalTimeoutMinutes: 30,
  defaultPermission: 'auto',
  openThreads: [],
  archiveAfterDays: 14,
  caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 60 },
};

const MAX_OPEN_THREADS = 20;
const MAX_LAST_CHOICES = 100;
/** At most so many rows of the list of agents are remembered. */
export const MAX_LIST_ROWS = 500;

export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A finite number floored and clamped to `[min, max]`; anything else is `fallback`. */
export const clampInt = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback;

/** Texts, each once; undefined without any. */
function normalizeRowIds(v: unknown): string[] | undefined {
  const ids = [...new Set((Array.isArray(v) ? v : []).filter((id): id is string => typeof id === 'string' && id !== ''))].slice(0, MAX_LIST_ROWS);
  return ids.length > 0 ? ids : undefined;
}

/** The choices with an agent (`<source>:<name>`), a provider and a model that can be one; the newest 100 by `at`, undefined without any. */
function normalizeLastChoice(v: unknown): Record<string, LastModelChoice> | undefined {
  if (!isRecord(v)) return undefined;
  const out: [string, LastModelChoice][] = [];
  for (const [agentRef, raw] of Object.entries(v)) {
    if (!agentRef.includes(':') || !isRecord(raw) || !isProviderKey(raw.provider)) continue;
    const model = raw.model ?? null;
    if (model !== null && !isChatModel(model)) continue;
    const at = clampInt(raw.at, 0, Number.MAX_SAFE_INTEGER, 0);
    const choice: LastModelChoice = { provider: raw.provider, model, effort: isEffort(raw.effort) ? raw.effort : null, at };
    if (isRecord(raw.base)) {
      choice.base = { model: isChatModel(raw.base.model) ? raw.base.model : null, effort: isEffort(raw.base.effort) ? raw.base.effort : null };
    }
    out.push([agentRef, choice]);
  }
  const newest = new Set([...out].sort(([, a], [, b]) => a.at - b.at).slice(-MAX_LAST_CHOICES));
  return out.length ? Object.fromEntries(out.filter((entry) => newest.has(entry))) : undefined;
}

/** What was chosen for an agent or a group: every value that can be one; the first 500, undefined without any. */
function normalizeAgentPrefs(v: unknown): Record<string, AgentPrefs> | undefined {
  if (!isRecord(v)) return undefined;
  const out: [string, AgentPrefs][] = [];
  for (const [ref, raw] of Object.entries(v)) {
    if (out.length >= MAX_LIST_ROWS) break;
    if (!ref.includes(':') || !isRecord(raw)) continue;
    const prefs: AgentPrefs = {
      ...(SPEAKERS.includes(raw.speaker as SpeakerId) ? { speaker: raw.speaker as SpeakerId } : {}),
      ...(raw.isQuiet === true ? { isQuiet: true } : {}),
      ...(raw.onLimit === 'resume' ? { onLimit: 'resume' } : {}),
      ...(raw.hidesResults === true ? { hidesResults: true } : {}),
      ...(isGroupId(raw.accountGroup) ? { accountGroup: raw.accountGroup } : {}),
    };
    if (Object.keys(prefs).length > 0) out.push([ref, prefs]);
  }
  return out.length ? Object.fromEntries(out) : undefined;
}

/**
 * `settings.agentMode` as saved (the same rules as Rust `normalize::agent_mode::normalize_agent_mode`): numbers floored and
 * clamped, `defaultPermission` is `ask` only where the user chose that (`permissionChosen`), else `auto` (never `full`),
 * `openThreads` unique strings in order (at most 20), `sendKey` only `modEnter`, `listOrder` and `listFolded` unique texts (at
 * most 500), `agents` only what can be chosen for one (at most 500), `caps.perRequest` only a number. Unknown keys survive, also
 * inside `caps`.
 */
export function normalizeAgentModeSettings(v: unknown): AgentModeSettings {
  const { sendKey, lastChoice: rawChoice, listOrder: rawOrder, listFolded: rawFolded, agents: rawAgents, ...raw } = isRecord(v) ? v : {};
  const lastChoice = normalizeLastChoice(rawChoice);
  const listOrder = normalizeRowIds(rawOrder);
  const listFolded = normalizeRowIds(rawFolded);
  const agents = normalizeAgentPrefs(rawAgents);
  const { perRequest, ...rawCaps } = isRecord(raw.caps) ? raw.caps : {};
  const d = AGENT_MODE_DEFAULTS;
  const openThreads: string[] = [];
  for (const id of Array.isArray(raw.openThreads) ? raw.openThreads : []) {
    if (openThreads.length >= MAX_OPEN_THREADS) break;
    if (typeof id === 'string' && !openThreads.includes(id)) openThreads.push(id);
  }
  return {
    ...raw,
    maxLiveSessions: clampInt(raw.maxLiveSessions, 1, 16, d.maxLiveSessions),
    idleStopMinutes: clampInt(raw.idleStopMinutes, 1, 120, d.idleStopMinutes),
    approvalTimeoutMinutes: clampInt(raw.approvalTimeoutMinutes, 1, 240, d.approvalTimeoutMinutes),
    defaultPermission: raw.defaultPermission === 'ask' && raw.permissionChosen === true ? 'ask' : 'auto',
    openThreads,
    archiveAfterDays: clampInt(raw.archiveAfterDays, 0, 365, d.archiveAfterDays),
    caps: {
      ...rawCaps,
      perProject: clampInt(rawCaps.perProject, 1, 32, d.caps.perProject),
      maxDepth: clampInt(rawCaps.maxDepth, 0, 2, d.caps.maxDepth),
      perMinute: clampInt(rawCaps.perMinute, 1, 60, d.caps.perMinute),
      perDay: clampInt(rawCaps.perDay, 1, 1000, d.caps.perDay),
      ...(Number.isFinite(perRequest) ? { perRequest: clampInt(perRequest, 1, 200, PER_REQUEST_DEFAULT) } : {}),
    },
    ...(sendKey === 'modEnter' ? { sendKey } : {}),
    ...(lastChoice ? { lastChoice } : {}),
    ...(listOrder ? { listOrder } : {}),
    ...(listFolded ? { listFolded } : {}),
    ...(agents ? { agents } : {}),
  };
}

/** Read without the normalizer: the chat asks with every change of the state. */
export const turnStepsOf = ({ agentMode }: { agentMode?: unknown }): TurnSteps => (isRecord(agentMode) && agentMode.turnSteps === 'open' ? 'open' : 'folded');

/** Whether a new chat offers what to begin with; also without the field. */
export const firstStepsOf = ({ agentMode }: { agentMode?: unknown }): boolean => !(isRecord(agentMode) && agentMode.firstSteps === false);

/** `shownThreads` as saved, only its texts. */
export const shownThreadsOf = ({ shownThreads }: { shownThreads?: unknown }): string[] =>
  (Array.isArray(shownThreads) ? shownThreads.filter((id) => typeof id === 'string') : []);

/** The agent-mode settings of a state's settings, the defaults while none are saved. */
export function agentModeSettingsOf(settings: { agentMode?: unknown }): AgentModeSettings {
  return normalizeAgentModeSettings(settings.agentMode);
}
