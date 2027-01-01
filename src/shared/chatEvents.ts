/**
 * The normalized chat event model of Agent mode (1.3.0): the TS mirror of Rust `unimux_chat::event`. Type and field names
 * are the same on both sides; `test/fixtures/chat-events/all-variants.json` pins the JSON (Rust round-trips it, vitest
 * checks it with `isThreadEvent`). Fields typed `T | null` are always present; fields marked `?` may be absent.
 */
import type { Attachment, PermissionLevel } from './chat';
import type { ChatMedia } from './chatMedia';
import type { ProviderId } from './providers';
import type { LimitWindow } from './usage';

export type { LimitWindow } from './usage';

/** Token counts of one request or turn (Rust `unimux_core::usage::TokenCounts`); `null` = not reported (not zero). */
export interface TokenCounts {
  inputUncached: number | null;
  inputCached: number | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  output: number | null;
  reasoning: number | null;
}

export interface AdapterCaps {
  steer: boolean;
  interrupt: boolean;
  resume: boolean;
  fork: boolean;
  models: boolean;
  approvals: boolean;
  usage: boolean;
  limits: boolean;
  setMode: boolean;
  /** Whether the agent takes pictures. Missing: nobody knows, as in what an earlier build wrote. */
  images?: boolean;
  /** Whether it makes the conversation shorter when it is told to. Missing: what its kind can do decides (`canCompact`). */
  compact?: boolean;
  /** Whether it answers a question beside the conversation. Missing: as above (`canAskAside`). */
  side?: boolean;
}

/** How much of what the model can read at once the conversation takes, in tokens as the provider counts them. */
export interface ContextUse {
  used: number;
  window: number;
  /** Where the provider compacts by itself; missing: it does not say. */
  compactAt?: number;
}

export type TurnOrigin = 'user' | 'queue' | 'routine' | 'workflow' | 'agent' | 'conductor' | 'wait';
export type FailKind = 'process-exited' | 'limit' | 'auth' | 'version' | 'protocol' | 'provider';
export type TurnStatus = { status: 'completed' } | { status: 'interrupted' } | { status: 'failed'; kind: FailKind; message: string; modelRefused?: true };
export type UsageEventSource = 'provider-event' | 'result' | 'estimate';
/** Who priced a turn: the provider, or unimux from its price table. */
export type CostSource = 'reported' | 'estimate';
export type NoticeLevel = 'info' | 'warning' | 'error';
export type TitleSource = 'auto' | 'agent' | 'user';
export type SessionEndReason = 'idle-stop' | 'cap' | 'exit' | 'closed' | 'crashed';

export type FileChangeKind = 'add' | 'edit' | 'delete' | 'rename';
export interface FileStats {
  added: number;
  removed: number;
}
export interface FileChangeEntry {
  path: string;
  kind: FileChangeKind;
  oldPath?: string;
  /** At most 200 KB; `truncated` beyond. */
  unifiedDiff: string;
  stats: FileStats;
  truncated: boolean;
}
export type PlanStepStatus = 'pending' | 'inProgress' | 'done';
export interface PlanStep {
  text: string;
  status: PlanStepStatus;
}
export type SubagentStatus = 'running' | 'done' | 'failed';
export interface WebSearchResult {
  title: string;
  url: string;
}

/** What a call of an ACP agent does, whose `name` is only its title: `read`, `edit`, `delete`, `move`, `search`, `other` and so on. */
export interface ToolAction {
  kind: string;
  /** The one file or folder it is about. */
  path?: string;
}

export type ItemBody =
  | { kind: 'agentMessage'; text: string; media?: ChatMedia[] }
  | { kind: 'reasoning'; text: string }
  | { kind: 'command'; command: string; cwd: string; exitCode: number | null; outputTail: string; durationMs: number | null; /** The provider calls it failed, also when no exit code says so. */ isError?: boolean; media?: ChatMedia[] }
  | { kind: 'fileChange'; changes: FileChangeEntry[] }
  | { kind: 'toolCall'; server: string | null; name: string; inputSummary: string; resultSummary: string | null; isError: boolean; action?: ToolAction; media?: ChatMedia[] }
  | { kind: 'webSearch'; query: string; results: WebSearchResult[] | null }
  | { kind: 'plan'; steps: PlanStep[] }
  | { kind: 'subagent'; name: string; description: string; status: SubagentStatus }
  | { kind: 'media'; items: ChatMedia[]; caption?: string }
  /** Questions the agent no longer waits for: the answer goes to it as the next message. Never secret ones. */
  | { kind: 'question'; questions: ApprovalQuestion[]; state: QuestionState; answers?: Answers };

export type ChatItem = { id: string; turnId: string; startedAt: number; endedAt: number | null } & ItemBody;

export type ApprovalKind = 'command' | 'fileChange' | 'tool' | 'plan' | 'question' | 'permissions';
export type OptionKind = 'allowOnce' | 'allowSession' | 'allowAlways' | 'deny' | 'cancel' | 'answer';
export interface ApprovalOption {
  id: string;
  label: string;
  kind: OptionKind;
  /** The parameters of a label that is a message key. */
  labelParams?: Record<string, string>;
}
export interface ApprovalQuestion {
  id: string;
  text: string;
  choices?: string[];
  /** What a choice means, by its text; the choices without a description are left out. */
  choiceDescriptions?: Record<string, string>;
  /** A word or two that name it. */
  header?: string;
  /** Whether several choices are an answer (absent: one). */
  multiSelect?: boolean;
  /** Whether the user can answer beside the choices (absent: yes). */
  allowOther?: boolean;
  /** Whether it may stay without an answer although it has choices (absent: no). */
  optional?: boolean;
  /** The answer is a password or a key: nothing shows or keeps it. */
  secret?: boolean;
}
/** The answers by the id of their question; a list for one that takes several choices. */
export type Answers = Record<string, string | string[]>;
/** `closed`: the user wrote something else, or said that it needs no answer. */
export type QuestionState = 'open' | 'answered' | 'closed';
export interface AppAskLine {
  key: string;
  params: Record<string, string>;
}
export interface AppAskFile {
  path: string;
  /** Its start when `truncated`, nothing when `binary`. */
  text: string;
  /** The size of the whole file. */
  bytes: number;
  truncated: boolean;
  binary: boolean;
}
/** One agent of a team that an agent proposes (`agents team`), as its file will be. */
export interface AppAskAgent {
  /** What the user will call it, and the name of its file. */
  name: string;
  file: string;
  /** Its job in a few words, and the whole description. */
  title?: string;
  description: string;
  provider: string;
  model?: string;
  effort?: string;
  /** Absent: the level the user chose for all. */
  permission?: PermissionLevel;
  skills?: string[];
  mcpServers?: string[];
  tools?: string[];
  icon?: string;
  color?: string;
  instructions: string;
}
/** A picture of a question, in Base64. */
export interface AppAskPicture {
  data: string;
  mimeType: string;
  width: number;
  height: number;
}
/** A question of unimux itself: message keys and their values, never finished text. */
export interface AppAsk {
  titleKey: string;
  params: Record<string, string>;
  /** More questions about the same act. */
  lines: AppAskLine[];
  /** What the user has to know beside the questions, a sentence each. */
  notes?: AppAskLine[];
  /** The files that would run, with what is in them. */
  files?: AppAskFile[];
  /** The button that refuses has the focus. */
  cancelFirst: boolean;
  /** The words of the buttons, where the usual ones do not fit; `options` of the request have them. */
  allowKey?: string;
  denyKey?: string;
  /** The words of a third button: yes to all of the same until the turn ends. */
  turnKey?: string;
  /** The change as a unified diff. */
  diff?: string;
  /** What another agent will be told. */
  prompt?: string;
  /** What the agent called the tool with. */
  input?: Record<string, unknown>;
  /** The agents that would be made. */
  agents?: AppAskAgent[];
  /** The part of the window of another program that would be used, only while the question is open. */
  picture?: AppAskPicture;
}
export interface ApprovalRequest {
  requestId: string;
  kind: ApprovalKind;
  summary: string;
  details: unknown;
  options: ApprovalOption[];
  questions?: ApprovalQuestion[];
  /** Unimux asks, not the agent; no agent can set it. */
  app?: AppAsk;
}
export type ApprovedBy = 'user' | 'timeout' | 'closed';
export interface ApprovalOutcome {
  optionId: string;
  kind: OptionKind;
  by: ApprovedBy;
  /** What the user answered to the questions of the request; absent when one of them is secret, and in older logs. */
  answers?: Answers;
  /** Why the user refused, in their own words; absent when they only pressed the button. */
  note?: string;
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: Attachment[];
  createdAt: number;
  /** The ids of the pictures that keep it in the queue: its agent sees none, and the user has not said what to do with them. */
  unseen?: string[];
  /** It waits until the user lets it go, however many turns end meanwhile: they stopped the turn before it, or an earlier run of unimux left it. */
  parked?: boolean;
}

/** Work of the provider that no item shows: a failed request that is sent again (`nextAt`: when), or a conversation made shorter. */
export type Activity =
  | { kind: 'retry'; attempt: number; max?: number; nextAt?: number }
  | { kind: 'compacting' }
  | { kind: 'none' };

export type ThreadEvent =
  | { type: 'sessionReady'; providerSessionId: string; model: string | null; cwd: string; capabilities: AdapterCaps }
  | { type: 'turnStarted'; turnId: string; origin: TurnOrigin }
  | { type: 'userMessage'; itemId: string; text: string; attachments: Attachment[] }
  | { type: 'textDelta'; itemId: string; text: string }
  | { type: 'reasoningDelta'; itemId: string; text: string }
  | { type: 'itemStarted'; item: ChatItem }
  | { type: 'itemDelta'; itemId: string; outputTail: string }
  | { type: 'itemCompleted'; item: ChatItem }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'approvalDone'; requestId: string; decision: ApprovalOutcome }
  | {
      type: 'usage'; turnId: string; model: string; tokens: TokenCounts; reportedCostUsd: number | null; source: UsageEventSource;
      /** What the service makes the turn cost: the reported cost, else its estimate. Absent when nobody knows a price. */
      costUsd?: number | null;
      costSource?: CostSource;
    }
  | { type: 'limits'; provider: ProviderId; windows: LimitWindow[] }
  | { type: 'turnEnded'; turnId: string; status: TurnStatus; durationMs: number }
  | { type: 'queueChanged'; items: QueuedMessage[] }
  /** The message whose session starts first, which the queue does not have; `null` once it is somewhere else. Never in the log.
   *  `origin`: who sent it, when it was not the user. */
  | { type: 'starting'; message: QueuedMessage | null; origin?: TurnOrigin }
  /** What the provider does between its items. The next item and the end of the turn end it too. Never in the log. */
  | { type: 'activity'; activity: Activity }
  /** How full the conversation is; `null`: not known any more. The thread keeps the last one (`ChatThread.context`). Never in the log. */
  | { type: 'context'; context: ContextUse | null }
  | { type: 'titleChanged'; title: string; source: TitleSource }
  | { type: 'notice'; level: NoticeLevel; key: string; params: Record<string, string> }
  | { type: 'sessionEnded'; reason: SessionEndReason };

export type ThreadEventType = ThreadEvent['type'];

/** What each field must be: s string, n number, a array, o object, sn string or null, nn number or null, on object or null. */
type FieldCheck = 's' | 'n' | 'a' | 'o' | 'sn' | 'nn' | 'on';

const EVENT_FIELDS: Record<ThreadEventType, Record<string, FieldCheck>> = {
  sessionReady: { providerSessionId: 's', model: 'sn', cwd: 's', capabilities: 'o' },
  turnStarted: { turnId: 's', origin: 's' },
  userMessage: { itemId: 's', text: 's', attachments: 'a' },
  textDelta: { itemId: 's', text: 's' },
  reasoningDelta: { itemId: 's', text: 's' },
  itemStarted: { item: 'o' },
  itemDelta: { itemId: 's', outputTail: 's' },
  itemCompleted: { item: 'o' },
  approval: { request: 'o' },
  approvalDone: { requestId: 's', decision: 'o' },
  usage: { turnId: 's', model: 's', tokens: 'o', reportedCostUsd: 'nn', source: 's' },
  limits: { provider: 's', windows: 'a' },
  turnEnded: { turnId: 's', status: 'o', durationMs: 'n' },
  queueChanged: { items: 'a' },
  starting: { message: 'on' },
  activity: { activity: 'o' },
  context: { context: 'on' },
  titleChanged: { title: 's', source: 's' },
  notice: { level: 's', key: 's', params: 'o' },
  sessionEnded: { reason: 's' },
};

/** Every event type, in the contract's order. */
export const THREAD_EVENT_TYPES: readonly ThreadEventType[] = Object.keys(EVENT_FIELDS) as ThreadEventType[];

export const ITEM_KINDS: readonly ItemBody['kind'][] = ['agentMessage', 'reasoning', 'command', 'fileChange', 'toolCall', 'webSearch', 'plan', 'subagent', 'media', 'question'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function fieldOk(v: unknown, check: FieldCheck): boolean {
  switch (check) {
    case 's': return typeof v === 'string';
    case 'n': return typeof v === 'number';
    case 'a': return Array.isArray(v);
    case 'o': return isObject(v);
    case 'sn': return v === null || typeof v === 'string';
    case 'nn': return v === null || typeof v === 'number';
    case 'on': return v === null || isObject(v);
  }
}

function itemOk(item: Record<string, unknown>): boolean {
  return typeof item.id === 'string' && typeof item.turnId === 'string' && typeof item.startedAt === 'number'
    && (item.endedAt === null || typeof item.endedAt === 'number') && ITEM_KINDS.includes(item.kind as ItemBody['kind']);
}

/**
 * Whether `v` is a `ThreadEvent`: a known `type` with its required fields of the right shape. Item bodies are checked
 * only for a known `kind`, approval requests and turn statuses only for their tags.
 */
export function isThreadEvent(v: unknown): v is ThreadEvent {
  if (!isObject(v) || typeof v.type !== 'string' || !Object.hasOwn(EVENT_FIELDS, v.type)) return false;
  const fields = EVENT_FIELDS[v.type as ThreadEventType];
  for (const [name, check] of Object.entries(fields)) {
    if (!fieldOk(v[name], check)) return false;
  }
  switch (v.type) {
    case 'itemStarted':
    case 'itemCompleted':
      return itemOk(v.item as Record<string, unknown>);
    case 'approval': {
      const r = v.request as Record<string, unknown>;
      return typeof r.requestId === 'string' && typeof r.kind === 'string' && Array.isArray(r.options);
    }
    case 'activity':
      return typeof (v.activity as Record<string, unknown>).kind === 'string';
    case 'context': {
      const c = v.context as Record<string, unknown> | null;
      return c === null || (typeof c.used === 'number' && typeof c.window === 'number');
    }
    case 'turnEnded':
      return typeof (v.status as Record<string, unknown>).status === 'string';
    default:
      return true;
  }
}
