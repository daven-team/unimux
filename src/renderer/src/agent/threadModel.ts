/**
 * What the chat shows of one thread, folded from its events (streamed or read back in pages). Models are immutable: every
 * change answers a new one that shares each untouched `Entry` object, so a row redraws only when its own entries changed.
 */
import type { Attachment, PersistedEvent, ThreadPage } from '../../../shared/chat';
import type { ChatMedia } from '../../../shared/chatMedia';
import type {
  Activity, AdapterCaps, ApprovalOutcome, ApprovalRequest, ChatItem, ContextUse, NoticeLevel, QueuedMessage, ThreadEvent, TokenCounts, TurnOrigin, TurnStatus,
  UsageEventSource,
} from '../../../shared/chatEvents';
import { isSummaryTurn } from '../../../shared/contextUse';
import { machineTextOf } from '../../../shared/machineText';
import { sentToThread } from '../../../shared/agentTalk';
import { madeAgentRefs } from '../../../shared/madeAgent';
import { noticeKey } from '../../../shared/oldNotices';
import type { ChatFailure } from './chatErrors';
import { partsOf } from './quotes';

/** Entries kept while the list follows the newest message. */
export const MAX_HELD_ITEMS = 300;
/** With the steps of the newest turn, which stand behind one line: they do not push away the message that began it. */
const MAX_TAIL_ITEMS = 1200;
/** Entries kept while the user browses older messages, without the steps of finished turns: those stand in one row of their turn. */
export const MAX_BROWSE_ITEMS = 900;

/** The service ends a turn with this message when the process went away in the middle of it (`Actor::session_died`); right behind it comes `CRASHED_KEY`. */
export const PROCESS_GONE = 'the provider process ended during the turn';
/** The service sends this notice after a crash in the middle of a turn (`CRASHED` in `unimux_chat::notices`). */
const CRASHED_KEY = 'Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.';
/** The same after a few crashes in a row (`CRASH_LOOP`). */
const CRASH_LOOP_KEY = 'Proces dostawcy padł 3 razy w ciągu minuty. Sprawdź diagnostykę i wyślij wiadomość, aby spróbować ponownie.';

/** The notice of a start without a sign-in (`SIGN_IN`). */
export const SIGN_IN_KEY = 'Zaloguj się do {provider}, aby kontynuować.';
/** The notice of a request nobody answered (`APPROVAL_EXPIRED`): the request has a row of its own. */
const EXPIRED_KEY = 'Prośba o zgodę wygasła bez odpowiedzi i została odrzucona.';

export interface UsageInfo {
  model: string;
  tokens: TokenCounts;
  reportedCostUsd: number | null;
  costUsd?: number | null;
  costSource?: 'reported' | 'estimate';
  source: UsageEventSource;
}

export type Entry =
  | { kind: 'user'; id: string; turnId: string | null; text: string; attachments: Attachment[]; at: number; /** No words of the user: a routine, a workflow or another agent wrote it. */ isAutomatic?: true }
  | { kind: 'item'; item: ChatItem; streaming: boolean; /** A subagent that ended after its turn. */ isLate?: true; /** When the request that held it was answered. */ resumedAt?: number; /** It ended with its turn, which was interrupted, and nothing says that it failed. */ isStopped?: true }
  | { kind: 'approval'; request: ApprovalRequest; outcome: ApprovalOutcome | null }
  | { kind: 'turnEnd'; turnId: string; status: TurnStatus; durationMs: number; usage: UsageInfo | null; /** When it ended. */ at?: number; /** The end of unimux stopped it, not the user. */ isCutOff?: true }
  | { kind: 'notice'; id: string; level: NoticeLevel; key: string; params: Record<string, string>; at?: number };

/** The message whose session starts; `isAutomatic` as in an entry of the user. */
export type StartingMessage = QueuedMessage & { isAutomatic?: true };

/** What the provider does between its items, since `at`. */
export type LiveActivity = Exclude<Activity, { kind: 'none' }> & { at: number };

export interface ThreadModel {
  threadId: string;
  /** The newest page was read: without entries the thread really has none. */
  loaded: boolean;
  /** The keys of the shown entries, oldest first. */
  order: readonly string[];
  /** Every entry of `order`, and any unanswered approval or question outside the held part (it must still reach the user). */
  entries: ReadonlyMap<string, Entry>;
  queue: readonly QueuedMessage[];
  /** The message whose session starts first: in no queue, and no entry before its turn begins. */
  starting: StartingMessage | null;
  caps: AdapterCaps | null;
  /** How full the conversation is, as the session said; `undefined`: it said nothing here yet, so `ChatThread.context` counts. */
  context: ContextUse | null | undefined;
  model: string | null;
  working: boolean;
  activity: LiveActivity | null;
  /** When the agent went on in this turn: a request was answered, a retry or a compaction was over. */
  resumedAt: number | null;
  /** Streamed text was dropped while the thread was in the background: read the newest page before showing it. */
  stale: boolean;
  hasOlder: boolean;
  /**
   * Reads the next older page. `null` with `hasOlder` means "start from the newest page": such pages overlap what is held,
   * so one may add nothing. Keep reading until `order[0]` changes.
   */
  cursor: string | null;
  /** The newest entries were dropped while browsing; new ones wait for `applyPage(m, newestPage, 'newer')`. */
  hasNewer: boolean;
  /** Why the last read of the newest page failed; `null` once one succeeded. */
  readFailure: ChatFailure | null;
  version: number;
}

export type RowKind =
  | 'user' | 'assistant' | 'plan' | 'subagent' | 'media' | 'approval' | 'question' | 'error' | 'notice'
  /** What unimux, an automation or another agent wrote to the agent: no words of the user. */
  | 'automatic'
  /** Steps that follow each other, a line for each. */
  | 'steps'
  /** The one row of the steps of a finished turn (`Folding`). */
  | 'work'
  /** The end of a turn that was stopped. One that came to its end has no row. */
  | 'stopped'
  /** The requests nobody answered in time, until the user writes again. */
  | 'missed'
  /** The agents a turn started (`helpers.ts`). */
  | 'helpers'
  /** What threads of the same agent ended with, in its main chat (`threadResults.ts`). */
  | 'results'
  /** An agent that a step made: it stands behind the step, also while that is folded away. */
  | 'madeAgent';

export interface WorkOf { turnId: string; isOpen: boolean }

/** One row of the list; `version` differs whenever the entries behind the same `key` do. */
export interface ChatRow {
  key: string;
  kind: RowKind;
  entryIds: readonly string[];
  version: number;
  /** The pictures and files its entries show, in their order: they tell how high the row will be (`rowHeights.ts`). */
  media?: readonly ChatMedia[];
  /** What a message of the user quotes: that tells its height too. */
  quotes?: readonly string[];
  /** The first thing of the agent after a message of the user: its name stands above it. */
  isReply?: boolean;
  /** Of a `work` row: whose steps it has, and whether they stand in the list. */
  work?: WorkOf;
  /** A message of the user that begins the conversation or comes after a pause: when it was written stands above it. */
  stamp?: number;
  /** Of a `helpers` row: the threads of the agents; of a `results` row: the threads, the last answer last. */
  threads?: readonly string[];
}

/** Whether two rows draw the same: they are drawn from the entries behind their version. */
export const isSameRow = (a: ChatRow, b: ChatRow): boolean => a === b || a.key === b.key && a.kind === b.kind && a.version === b.version
  && a.isReply === b.isReply && a.stamp === b.stamp && a.threads?.join() === b.threads?.join();

/** `open` by a click, `kept` because the user was reading there as the turn ended. */
export type FoldState = 'open' | 'kept' | 'folded';

/** Which turns show their steps, the running one too. Immutable: another choice is another object. */
export interface Folding {
  isOpenByDefault: boolean;
  /** By turn. */
  chosen: ReadonlyMap<string, FoldState>;
}

export const isUnfolded = ({ isOpenByDefault, chosen }: Folding, turnId: string): boolean => (chosen.has(turnId) ? chosen.get(turnId) !== 'folded' : isOpenByDefault);

/** What the model remembers beyond the entries it holds, so events that belong together may arrive in different pages. */
interface Memory {
  openTurn: string | null;
  /** An automation began the turn, and its message comes next. */
  isAutomatic: boolean;
  /** Per turn, added up over every `usage` event counted so far. */
  usage: ReadonlyMap<string, UsageInfo>;
  outcomes: ReadonlyMap<string, ApprovalOutcome>;
  /** Notices numbered so far (their keys). */
  notices: number;
  /** Page starts, oldest first: `cursor` reads what came before the entry `key`. */
  marks: readonly { key: string; cursor: string }[];
  /** The oldest event read from a page; the usage of everything after it is counted, even if trimmed since. */
  firstSeq: number | null;
  /** The next older page ends right before the oldest held entry; after a trim it may overlap what is held. */
  joined: boolean;
  /**
   * Items whose end lies in a later page than their start (or came live after it), so reading the start again does not
   * lose the end; `null` for one that was trimmed while it ran.
   */
  spanning: ReadonlyMap<string, Entry | null>;
  /** Items first seen by their end, so they stand where they ended (until a page brings their start, if there is one). */
  byEnd: ReadonlySet<string>;
  /** While `hasNewer`: the first dropped entry. */
  nextKey: string | null;
}

const isByProgram = (origin: TurnOrigin): boolean => origin !== 'user' && origin !== 'queue';

type Model = ThreadModel & { readonly memory: Memory };

/** The turn that runs, as far as the thread is known here. */
export const openTurnOf = (m: ThreadModel): string | null => (m as Model).memory.openTurn;

type Where = 'tail' | 'older' | 'newer';

const NO_MEMORY: Memory = {
  openTurn: null, isAutomatic: false, usage: new Map(), outcomes: new Map(), notices: 0, marks: [], firstSeq: null, joined: false, spanning: new Map(),
  byEnd: new Set(), nextKey: null,
};

/** The model version that produced an entry object (entries never change in place). */
const madeIn = new WeakMap<Entry, number>();

function made<E extends Entry>(entry: E, version: number): E {
  madeIn.set(entry, version);
  return entry;
}

const approvalKey = (requestId: string): string => `approval:${requestId}`;
const turnKey = (turnId: string): string => `turn:${turnId}`;
const isNotice = (key: string): boolean => key.startsWith('notice:');
const isFinished = (e: Entry | undefined): boolean => e?.kind === 'item' && e.item.endedAt !== null;
const isOpenQuestion = (e: Entry | undefined): boolean => e?.kind === 'item' && e.item.kind === 'question' && e.item.state === 'open';
/** Nobody answered the request in time, so the agent did without. A question stays open below the chat after its time, and can still be answered; only one for a secret has to be asked again. */
const isUnanswered = (e: Entry | undefined): boolean => e?.kind === 'approval' && e.outcome?.by === 'timeout'
  && (e.request.kind !== 'question' || !!e.request.questions?.some(({ secret }) => secret));
/** No words of the user: who began the turn says so, or the words of unimux themselves. */
export const isMachineEntry = ({ text, isAutomatic }: { text: string; isAutomatic?: true }): boolean => isAutomatic === true || machineTextOf(text) !== null;

const isPending = (e: Entry | undefined): boolean => e?.kind === 'approval' && e.outcome === null || isOpenQuestion(e);

/** The turn in an item id the service made (`<threadId>:<seq>:<n>`); `null` for a provider's own id. */
function turnOfItemId(threadId: string, itemId: string): string | null {
  const end = itemId.lastIndexOf(':');
  return itemId.startsWith(`${threadId}:`) && end > threadId.length ? itemId.slice(0, end) : null;
}

/** Marks a part of a streamed text this window never got. */
const GAP = '\n\n[...]\n\n';
const MIN_OVERLAP = 256;

/**
 * A text that still streams, from what is held and what the service sends as "the text so far". The service keeps only the
 * end of a long one, so what it sends may miss the start that is held.
 */
function joinStreamed(held: string, soFar: string): string {
  if (soFar.startsWith(held) || held.startsWith(soFar)) return soFar;
  // The first place in `held` from which it goes on like `soFar`, or the longest end of it `soFar` starts with: a page may also
  // be a little behind what is held, the parts after it are folded again. One pass (KMP): the text is the agent's.
  const back = new Int32Array(soFar.length);
  for (let i = 1, n = 0; i < soFar.length; i++) {
    while (n > 0 && soFar.charCodeAt(i) !== soFar.charCodeAt(n)) n = back[n - 1];
    if (soFar.charCodeAt(i) === soFar.charCodeAt(n)) n++;
    back[i] = n;
  }
  let same = 0;
  for (let i = 0; i < held.length; i++) {
    while (same > 0 && held.charCodeAt(i) !== soFar.charCodeAt(same)) same = back[same - 1];
    if (held.charCodeAt(i) === soFar.charCodeAt(same)) same++;
    if (same === soFar.length) return held.slice(0, i + 1 - same) + soFar;
  }
  // A short overlap may be chance.
  return same >= MIN_OVERLAP ? held.slice(0, held.length - same) + soFar : held + GAP + soFar;
}

/** `item` with the start of its text that only `before` has, while it streams. */
function joinedItem(before: Entry | undefined, item: ChatItem): ChatItem {
  if (item.endedAt !== null || before?.kind !== 'item' || !before.streaming) return item;
  if (item.kind !== 'agentMessage' && item.kind !== 'reasoning') return item;
  const held = before.item;
  return held.kind === item.kind ? { ...item, text: joinStreamed(held.text, item.text) } : item;
}

/** The same for an entry of a page. */
function joinedEntry(before: Entry | undefined, entry: Entry, version: number): Entry {
  if (entry.kind !== 'item' || !entry.streaming) return entry;
  const item = joinedItem(before, entry.item);
  const resumedAt = entry.resumedAt ?? (before?.kind === 'item' ? before.resumedAt : undefined);
  return item === entry.item && resumedAt === entry.resumedAt ? entry : made({ ...entry, item, resumedAt }, version);
}

/** A step that ended this shortly before its turn ended with it. A hidden window hears of both up to half a second later. */
const WITH_TURN_MS = 1000;

/** Whether a step ended as failed without a word about why. */
function endedUntold(item: ChatItem): boolean {
  if (item.endedAt === null) return false;
  switch (item.kind) {
    case 'toolCall': return item.isError && item.resultSummary === null;
    case 'command': return item.isError === true && item.exitCode === null && item.outputTail === '';
    case 'subagent': return item.status === 'failed';
    default: return false;
  }
}

const plus = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

/** Two usage reports of one turn as one; `last` names the model. One unpriced part leaves the price unknown. */
function addUsage(first: UsageInfo | undefined, last: UsageInfo): UsageInfo {
  if (!first) return last;
  const a = first.tokens;
  const b = last.tokens;
  const sum: UsageInfo = {
    ...last,
    tokens: {
      inputUncached: plus(a.inputUncached, b.inputUncached),
      inputCached: plus(a.inputCached, b.inputCached),
      cacheWrite5m: plus(a.cacheWrite5m, b.cacheWrite5m),
      cacheWrite1h: plus(a.cacheWrite1h, b.cacheWrite1h),
      output: plus(a.output, b.output),
      reasoning: plus(a.reasoning, b.reasoning),
    },
    reportedCostUsd: plus(first.reportedCostUsd, last.reportedCostUsd),
  };
  if (first.costUsd !== undefined || last.costUsd !== undefined) {
    sum.costUsd = first.costUsd == null || last.costUsd == null ? null : first.costUsd + last.costUsd;
    if (first.costSource === 'estimate') sum.costSource = 'estimate';
  }
  return sum;
}

/** The provider goes on, or stopped. */
const ENDS_ACTIVITY: ReadonlySet<ThreadEvent['type']> = new Set(['turnStarted', 'itemStarted', 'itemCompleted', 'turnEnded', 'sessionEnded']);

/** What a request can hold. A subagent works on beside the call it asks for. */
const STEP_KINDS: ReadonlySet<ChatItem['kind']> = new Set(['command', 'fileChange', 'toolCall', 'webSearch']);

/** A mutable copy of a model that events are folded into. */
class Draft {
  readonly version: number;
  order: string[];
  entries: Map<string, Entry>;
  usage: Map<string, UsageInfo>;
  outcomes: Map<string, ApprovalOutcome>;
  spanning: Map<string, Entry | null>;
  byEnd: Set<string>;
  notices: number;
  openTurn: string | null;
  /** An automation began the turn, and its message comes next. */
  isAutomatic: boolean;
  queue: readonly QueuedMessage[];
  starting: StartingMessage | null;
  caps: AdapterCaps | null;
  context: ContextUse | null | undefined;
  model: string | null;
  working: boolean;
  activity: LiveActivity | null;
  resumedAt: number | null;
  stale: boolean;
  changed = false;
  private rowsChanged = false;

  constructor(private readonly base: Model) {
    this.version = base.version + 1;
    this.order = [...base.order];
    this.entries = new Map(base.entries);
    this.usage = new Map(base.memory.usage);
    this.outcomes = new Map(base.memory.outcomes);
    this.spanning = new Map(base.memory.spanning);
    this.byEnd = new Set(base.memory.byEnd);
    this.notices = base.memory.notices;
    this.openTurn = base.memory.openTurn;
    this.isAutomatic = base.memory.isAutomatic;
    this.queue = base.queue;
    this.starting = base.starting;
    this.caps = base.caps;
    this.context = base.context;
    this.model = base.model;
    this.working = base.working;
    this.activity = base.activity;
    this.resumedAt = base.resumedAt;
    this.stale = base.stale;
  }

  done(): Model {
    if (!this.changed) return this.base;
    const { usage, outcomes, spanning, byEnd, notices, openTurn, isAutomatic } = this;
    return {
      ...this.base,
      order: this.rowsChanged ? this.order : this.base.order,
      entries: this.rowsChanged ? this.entries : this.base.entries,
      queue: this.queue,
      starting: this.starting,
      caps: this.caps,
      context: this.context,
      model: this.model,
      working: this.working,
      activity: this.activity,
      resumedAt: this.resumedAt,
      stale: this.stale,
      version: this.version,
      memory: { ...this.base.memory, usage, outcomes, spanning, byEnd, notices, openTurn, isAutomatic },
    };
  }

  /** `at` is the time of the event; `visible`: this window gets the streaming deltas of the thread. */
  fold(e: ThreadEvent, at: number, visible: boolean): void {
    // The user settles a question, and the provider still does what it did.
    if (ENDS_ACTIVITY.has(e.type) && !('item' in e && e.item.kind === 'question')) this.endActivity(at);
    switch (e.type) {
      case 'sessionReady':
        this.caps = e.capabilities;
        this.model = e.model;
        break;
      case 'turnStarted':
        this.closeStreaming(null);
        this.working = true;
        this.resumedAt = null;
        this.openTurn = e.turnId;
        this.isAutomatic = isByProgram(e.origin);
        break;
      case 'userMessage': {
        const turnId = turnOfItemId(this.base.threadId, e.itemId) ?? this.openTurn;
        // An automation writes only the message that begins its turn, and an agent may begin one without any: the next is of the user.
        const isAutomatic = this.isAutomatic && e.itemId === `${this.openTurn}:0`;
        this.put(e.itemId, { kind: 'user', id: e.itemId, turnId, text: e.text, attachments: e.attachments, at, ...(isAutomatic && { isAutomatic: true as const }) });
        // Its turn begins; the service says so with the next event.
        if (this.starting?.text === e.text) this.starting = null;
        this.isAutomatic = false;
        break;
      }
      case 'textDelta':
      case 'reasoningDelta':
      case 'itemDelta':
        this.foldDelta(e, visible);
        return;
      case 'itemStarted': {
        const before = this.entries.get(e.item.id);
        const resumedAt = before?.kind === 'item' ? before.resumedAt : undefined;
        this.put(e.item.id, { kind: 'item', item: joinedItem(before, e.item), streaming: e.item.kind !== 'question' && !this.entries.has(turnKey(e.item.turnId)), ...(resumedAt !== undefined && { resumedAt }) });
        break;
      }
      case 'itemCompleted':
        this.foldEnd(e.item);
        break;
      case 'approval': {
        const outcome = this.outcomes.get(e.request.requestId) ?? null;
        this.put(approvalKey(e.request.requestId), { kind: 'approval', request: e.request, outcome });
        break;
      }
      case 'approvalDone': {
        this.outcomes.set(e.requestId, e.decision);
        this.resumedAt = at;
        const key = approvalKey(e.requestId);
        const entry = this.entries.get(key);
        if (entry?.kind !== 'approval') break;
        this.resumeHeld(entry.request, at);
        this.put(key, { ...entry, outcome: e.decision });
        if (!this.order.includes(key)) this.entries.delete(key);
        break;
      }
      case 'usage': {
        const { type: _type, turnId, ...info } = e;
        const usage = addUsage(this.usage.get(turnId), info);
        this.usage.set(turnId, usage);
        const entry = this.entries.get(turnKey(turnId));
        if (entry?.kind === 'turnEnd') this.put(turnKey(turnId), { ...entry, usage });
        break;
      }
      case 'turnEnded': {
        const { turnId, status, durationMs } = e;
        this.closeStreaming(turnId);
        if (status.status === 'interrupted') this.markStopped(turnId, at);
        this.isAutomatic = false;
        this.working = false;
        this.openTurn = null;
        // The last turn of the conversation stays the last one: what it left to do goes on after the summary.
        if (isSummaryTurn(turnId)) break;
        this.put(turnKey(turnId), { kind: 'turnEnd', turnId, status, durationMs, usage: this.usage.get(turnId) ?? null, at });
        break;
      }
      case 'queueChanged':
        this.queue = e.items;
        break;
      case 'starting':
        this.starting = e.message && e.origin && isByProgram(e.origin) ? { ...e.message, isAutomatic: true } : e.message;
        break;
      case 'activity':
        if (e.activity.kind === 'none') this.endActivity(at);
        else this.activity = { ...e.activity, at };
        break;
      case 'context':
        this.context = e.context;
        break;
      case 'notice': {
        if (e.key === CRASHED_KEY && this.tellsCrash()) return;
        const last = this.last();
        // The process crashed at rest, after a turn the user had stopped: unimux went on, and says so.
        if ((e.key === CRASHED_KEY || e.key === CRASH_LOOP_KEY) && last?.kind === 'turnEnd' && last.isCutOff) {
          const { isCutOff: _, ...end } = last;
          this.put(turnKey(last.turnId), end);
        }
        this.addNotice(e.level, e.key, e.params, at);
        break;
      }
      case 'sessionEnded':
        // The service sends its own notice for the planned ends (idle, session limit, account change).
        this.closeStreaming(null);
        this.closeApprovals();
        this.isAutomatic = false;
        this.working = false;
        this.openTurn = null;
        if (e.reason === 'crashed') this.foldCrash(at);
        break;
      default:
        // `limits` and `titleChanged` live in the thread index; types of a newer version are skipped.
        return;
    }
    this.changed = true;
  }

  private last(): Entry | undefined {
    return this.entries.get(this.order[this.order.length - 1]);
  }

  /** Whether the last row tells of the crash already: the end of its turn (`ErrorRow`), or the notice of `sessionEnded`, which the service explains again. */
  private tellsCrash(): boolean {
    const last = this.last();
    return last?.kind === 'notice' && last.key === CRASHED_KEY || last?.kind === 'turnEnd' && last.status.status === 'failed' && last.status.kind === 'process-exited';
  }

  /** Right after a turn that was interrupted it is the end of unimux, which writes the two together. */
  private foldCrash(at: number): void {
    const last = this.last();
    if (last?.kind === 'turnEnd' && last.status.status === 'interrupted') this.put(turnKey(last.turnId), { ...last, isCutOff: true });
    else if (!this.tellsCrash()) this.addNotice('error', CRASHED_KEY, {}, at);
  }

  private foldEnd(item: ChatItem): void {
    const key = item.id;
    const before = this.entries.get(key);
    if (!before) this.byEnd.add(key);
    const isLate = item.kind === 'subagent' && this.entries.has(turnKey(item.turnId));
    const entry: Entry = { kind: 'item', item, streaming: false, ...(isLate && { isLate }) };
    this.put(key, entry);
    // An open question outside the held part was there only for the user to answer.
    if (isOpenQuestion(before) && !this.order.includes(key)) this.entries.delete(key);
    if (before?.kind !== 'item' || isFinished(before) || !isFinished(entry)) return;
    // A page that starts after this item can be cut at, and the next older page then brings only the start of the item.
    // Without such a page a trim reads from the newest page again, so the end needs no keeping.
    const lastMark = this.base.memory.marks.at(-1);
    if (!lastMark) return;
    const at = this.order.indexOf(lastMark.key); // -1: dropped from the newest end while browsing
    if (at < 0 || this.order.indexOf(key) < at) this.spanning.set(key, entry);
  }

  private foldDelta(e: Extract<ThreadEvent, { type: 'textDelta' | 'reasoningDelta' | 'itemDelta' }>, visible: boolean): void {
    if (!visible) {
      if (!this.stale) this.changed = true;
      this.stale = true;
      return;
    }
    const entry = this.entries.get(e.itemId);
    if (entry?.kind !== 'item' || !entry.streaming) return;
    const { item } = entry;
    if (e.type === 'itemDelta') {
      if (item.kind !== 'command') return;
      this.put(e.itemId, { ...entry, item: { ...item, outputTail: e.outputTail } });
    } else {
      if (item.kind !== 'agentMessage' && item.kind !== 'reasoning') return;
      this.put(e.itemId, { ...entry, item: { ...item, text: item.text + e.text } });
    }
    this.changed = true;
  }

  /** Nobody waits for the answers any more. A hard stop leaves its requests without an `approvalDone` in the log. */
  private closeApprovals(): void {
    for (const [key, entry] of [...this.entries]) {
      if (entry.kind !== 'approval' || entry.outcome) continue;
      const outcome: ApprovalOutcome = { optionId: 'deny', kind: 'deny', by: 'closed' };
      this.outcomes.set(entry.request.requestId, outcome);
      if (this.order.includes(key)) this.put(key, { ...entry, outcome });
      else this.entries.delete(key);
    }
  }

  /**
   * The step that waited for the answer goes on `at`; the others ran meanwhile. A request does not name its step: it is the one
   * with the same command, else the newest that stood when the request came and is of its kind.
   */
  private resumeHeld({ requestId, kind, details }: ApprovalRequest, at: number): void {
    const command = kind === 'command' ? (details as { command?: unknown } | null)?.command : undefined;
    const asked = this.order.indexOf(approvalKey(requestId));
    let held: string | undefined;
    let same: string | undefined;
    for (const [i, key] of this.order.entries()) {
      const entry = this.entries.get(key);
      if (entry?.kind !== 'item' || !entry.streaming || entry.item.endedAt !== null) continue;
      const { item } = entry;
      if (item.kind === 'command' && item.command === command) same = key;
      const isOfKind = kind === 'permissions' || (item.kind === 'command') === (kind === 'command');
      if ((asked < 0 || i < asked) && isOfKind && STEP_KINDS.has(item.kind)) held = key;
    }
    const key = same ?? held;
    const entry = key === undefined ? undefined : this.entries.get(key);
    if (entry?.kind === 'item') this.put(key!, { ...entry, resumedAt: at });
  }

  private endActivity(at: number): void {
    if (this.activity) this.resumedAt = at;
    this.activity = null;
  }

  private addNotice(level: NoticeLevel, key: string, params: Record<string, string>, at: number): void {
    const id = `notice:${this.notices++}`;
    this.put(id, { kind: 'notice', id, level, key: noticeKey(key), params, at });
  }

  /** Replaces an entry in place or adds it at the end; past a gap (`hasNewer`) only an unanswered approval is kept. */
  private put(key: string, entry: Entry): void {
    if (!this.entries.has(key)) {
      if (this.spanning.has(key)) {
        // Trimmed while it ran: it stays where it started, for when that page is read again.
        if (isFinished(entry)) this.spanning.set(key, entry);
        return;
      }
      if (!this.base.hasNewer) this.order.push(key);
      else if (!isPending(entry)) return;
    }
    this.entries.set(key, made(entry, this.version));
    this.rowsChanged = true;
  }

  /** The service ends the open steps of a turn as failed, right before the end of that turn: here the user knows better. */
  private markStopped(turnId: string, at: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.kind !== 'item' || entry.item.turnId !== turnId || !endedUntold(entry.item)) continue;
      if (at - entry.item.endedAt! < WITH_TURN_MS) this.put(key, { ...entry, isStopped: true });
    }
  }

  /** Ends the streaming items of a turn (`null`: of every turn). */
  private closeStreaming(turnId: string | null): void {
    for (const [key, entry] of this.entries) {
      if (entry.kind === 'item' && entry.streaming && (turnId === null || entry.item.turnId === turnId)) {
        this.put(key, { ...entry, streaming: false });
      }
    }
  }
}

export function createThreadModel(threadId: string): ThreadModel {
  const m: Model = {
    threadId, loaded: false, order: [], entries: new Map(), queue: [], starting: null, caps: null, context: undefined, model: null, working: false, activity: null, resumedAt: null, stale: false, hasOlder: false,
    cursor: null, hasNewer: false, readFailure: null, version: 0, memory: NO_MEMORY,
  };
  return m;
}

/** Nothing was ever said in the thread and nothing is on its way: the lead of a new channel has such a one. */
export const isBlank = (m: ThreadModel): boolean =>
  m.loaded && m.order.length === 0 && m.entries.size === 0 && m.queue.length === 0 && !m.starting && !m.working && !m.hasOlder && !m.hasNewer && !m.stale;

/** The model after a read of the newest page that failed: what it holds stays. */
export function withReadFailure(m: ThreadModel, { code, message }: ChatFailure): ThreadModel {
  return { ...m, readFailure: { code, message }, version: m.version + 1 };
}

/** Folds streamed events in order. Answers `m` itself when none of them changes anything. */
export function applyEvents(m: ThreadModel, events: readonly ThreadEvent[], opts: { visible: boolean }): ThreadModel {
  const draft = new Draft(m as Model);
  const now = Date.now();
  for (const e of events) draft.fold(e, now, opts.visible);
  return draft.done();
}

/**
 * Folds a page read from the log. `tail` (the newest page) replaces what is held; `older` goes in front, dropping the newest
 * entries beyond `MAX_BROWSE_ITEMS`; `newer` takes the newest page while `hasNewer` and joins it to the held entries, or
 * replaces them when the page starts after a gap.
 */
export function applyPage(m: ThreadModel, page: ThreadPage, where: Where): ThreadModel {
  const model = m as Model;
  if (where === 'older') return addOlder(model, page);
  if (where === 'newer') return addNewest(model, page);
  return replaceWithTail(model, page);
}

/** Drops the oldest entries beyond what the tail holds (`tailOf`). A model with `hasNewer` is not at the tail and stays as it is. */
export function trimToTail(m: ThreadModel): ThreadModel {
  return m.hasNewer ? m : dropOldest(m as Model, tailOf(m).from);
}

/** Whether the list holds all it may hold at its end. */
export const isTailFull = (m: ThreadModel): boolean => tailOf(m).isFull;

/**
 * The newest turn when its steps are not counted: one that runs, and after its end while the message that began it is held. Else
 * that message would go in the middle of the work, and with it everything the user sees of a turn that only works.
 */
function uncountedTurn(m: ThreadModel): string | null {
  const live = liveTurnOf(m);
  if (live !== null) return live;
  for (let i = m.order.length - 1; i >= 0; i--) {
    const entry = m.entries.get(m.order[i]);
    if (entry?.kind === 'turnEnd') return m.entries.has(`${entry.turnId}:0`) ? entry.turnId : null;
    if (entry?.kind === 'user') return null;
  }
  return null;
}

/** The first of the newest `MAX_HELD_ITEMS` entries, without the steps of the newest turn. */
function tailOf(m: ThreadModel): { from: number; isFull: boolean } {
  const { length } = m.order;
  if (length < MAX_HELD_ITEMS) return { from: 0, isFull: false };
  const turnId = uncountedTurn(m);
  if (turnId === null) return { from: length - MAX_HELD_ITEMS, isFull: true };
  const { steps } = foldedSteps(m, liveTurnOf(m));
  let from = length;
  let shown = 0;
  for (; from > 0 && shown < MAX_HELD_ITEMS && length - from < MAX_TAIL_ITEMS; from--) if (steps.get(m.order[from - 1]) !== turnId) shown++;
  return { from, isFull: shown >= MAX_HELD_ITEMS || length - from >= MAX_TAIL_ITEMS };
}

/** While the user reads older messages: drops the newest entries beyond `MAX_BROWSE_ITEMS`, for `newer` to read again. */
export function trimWhileBrowsing(m: ThreadModel): ThreadModel {
  return dropNewest(m as Model);
}

/** A draft for folding one page on its own, on top of the session state of `m`. */
function pageDraft(m: Model): Draft {
  return new Draft({ ...m, order: [], entries: new Map(), hasNewer: false, memory: { ...NO_MEMORY, notices: m.memory.notices } });
}

const foldPage = (draft: Draft, events: readonly PersistedEvent[]): void => {
  for (const { event, at } of events) draft.fold(event, at, true);
};

/** The newest page folded on its own, with the session state it leaves. */
function newestDraft(m: Model, { events }: ThreadPage): Draft {
  const draft = pageDraft(m);
  // The page has the message that waits for its session, if one does, and what the provider does right now.
  draft.starting = null;
  draft.activity = null;
  if (!events.some(({ event: { type } }) => type === 'turnStarted' || type === 'turnEnded' || type === 'sessionEnded')) {
    // A page without a turn boundary lies inside one turn, and the newest page inside a running one.
    draft.openTurn = m.memory.openTurn;
    for (const { event } of events) {
      if (event.type !== 'itemStarted' && event.type !== 'itemCompleted') continue;
      // A question opens and closes also while no turn runs.
      if (event.item.kind === 'question') continue;
      draft.working = true;
      draft.openTurn = event.item.turnId;
    }
  }
  foldPage(draft, events);
  return draft;
}

/**
 * When the agent went on, after a read of the newest page: no page tells that a retry or a compaction is over, so what is held
 * counts too while the turn is the same.
 */
function resumedAfter(m: Model, draft: Draft): number | null {
  if (draft.openTurn === null || draft.openTurn !== m.memory.openTurn) return draft.resumedAt;
  if (m.activity && !draft.activity) return Date.now();
  return m.resumedAt === null ? draft.resumedAt : Math.max(m.resumedAt, draft.resumedAt ?? 0);
}

function replaceWithTail(m: Model, page: ThreadPage): Model {
  const draft = newestDraft(m, page);
  const { events, cursor } = page;
  const { order, entries, usage, outcomes, byEnd, notices, openTurn, isAutomatic } = draft;
  for (const [key, entry] of entries) entries.set(key, joinedEntry(m.entries.get(key), entry, draft.version));
  for (const [key, entry] of m.entries) {
    if (entry.kind === 'approval' && isPending(entry) && !entries.has(key) && !outcomes.has(entry.request.requestId)) entries.set(key, entry);
  }
  return {
    ...m,
    loaded: true,
    order,
    entries,
    queue: draft.queue,
    starting: draft.starting,
    caps: draft.caps,
    model: draft.model,
    working: draft.working,
    activity: draft.activity,
    resumedAt: resumedAfter(m, draft),
    stale: false,
    hasOlder: page.hasOlder,
    cursor,
    hasNewer: false,
    readFailure: null,
    version: draft.version,
    memory: {
      ...NO_MEMORY, usage, outcomes, byEnd, notices, openTurn, isAutomatic, marks: withMark([], order[0], cursor), firstSeq: events[0]?.seq ?? null,
      joined: true,
    },
  };
}

function withMark(marks: Memory['marks'], key: string | undefined, cursor: string | null): Memory['marks'] {
  return key === undefined || cursor === null ? marks : [{ key, cursor }, ...marks];
}

function addOlder(m: Model, page: ThreadPage): Model {
  if (page.cursor !== null && page.cursor === m.cursor) return m; // the same page twice
  const { memory } = m;
  const { events } = page;
  const draft = pageDraft(m);
  const { version } = draft;

  const counted = events.findIndex((e) => memory.firstSeq === null || e.seq >= memory.firstSeq);
  const split = counted < 0 ? events.length : counted;
  foldPage(draft, events.slice(0, split));
  const olderUsage = new Map(draft.usage);
  foldPage(draft, events.slice(split));

  // An overlapping page adds what comes before the oldest held entry, or nothing when it lies inside the held part.
  // The position decides, not the keys: a notice has no id of its own.
  const held = new Set(m.order);
  const [oldest] = m.order;
  // An oldest entry that stands at its start is not found by its end: the page with the start still overlaps.
  const at = memory.joined || draft.byEnd.has(oldest) !== memory.byEnd.has(oldest) ? -1 : draft.order.indexOf(oldest);
  const inside = !memory.joined && at < 0 && draft.order.some((key) => held.has(key));
  const added = inside ? [] : at < 0 ? draft.order : draft.order.slice(0, at);
  const front = new Set(added);

  const spanning = new Map(memory.spanning);
  // The newest page may be ahead of the stream: what comes after the newest held entry is still on its way.
  let known = draft.order.length;
  if (!m.hasNewer) while (known > added.length && !held.has(draft.order[known - 1])) known--;
  for (const key of draft.order.slice(0, known)) {
    const entry = held.has(key) ? m.entries.get(key) : draft.entries.get(key);
    if (held.has(key) === front.has(key) && isFinished(entry)) spanning.set(key, entry!);
  }
  const byEnd = new Set(memory.byEnd);
  for (const key of added) {
    if (draft.byEnd.has(key)) byEnd.add(key);
    else byEnd.delete(key);
  }

  const usage = new Map(memory.usage);
  for (const [turnId, info] of olderUsage) {
    const later = usage.get(turnId);
    usage.set(turnId, later ? addUsage(info, later) : info);
  }
  const outcomes = new Map([...draft.outcomes, ...memory.outcomes]);

  // What is held is newer than the page, so it wins; an item without an end runs only if its turn still does.
  const entries = new Map(m.entries);
  for (const key of added) {
    const known = entries.get(key);
    if (known) {
      // The page has the end of the turn, and the subagent went on after it.
      const isLate = known.kind === 'item' && known.item.kind === 'subagent' && isFinished(known) && !isFinished(draft.entries.get(key))
        && draft.entries.has(turnKey(known.item.turnId));
      if (isLate) entries.set(key, made({ ...known, isLate }, version));
      continue;
    }
    const entry = noLongerOpen(settled(memory.spanning.get(key) ?? draft.entries.get(key)!, usage, outcomes, version), version);
    const runs = entry.kind === 'item' && entry.streaming && m.working && entry.item.turnId === memory.openTurn;
    entries.set(key, entry.kind === 'item' && entry.streaming && !runs ? made({ ...entry, streaming: false }, version) : entry);
  }
  for (const turnId of olderUsage.keys()) {
    const entry = entries.get(turnKey(turnId));
    if (entry) entries.set(turnKey(turnId), settled(entry, usage, outcomes, version));
  }

  const rest = m.order.filter((key) => !front.has(key));
  // A page start that moved to the front no longer marks its page: the entry after it does.
  const marks = memory.marks.flatMap((mark) => {
    if (!front.has(mark.key)) return [mark];
    const key = m.order.slice(m.order.indexOf(mark.key)).find((k) => !front.has(k));
    return held.has(mark.key) && key !== undefined ? [{ ...mark, key }] : [];
  });
  const firstSeq = events.length === 0 ? memory.firstSeq : Math.min(events[0].seq, memory.firstSeq ?? Infinity);
  return dropNewest({
    ...m,
    order: [...added, ...rest],
    entries,
    caps: m.caps ?? draft.caps,
    model: m.model ?? draft.model,
    hasOlder: page.hasOlder,
    cursor: page.cursor,
    version,
    memory: {
      ...memory, usage, outcomes, spanning, byEnd, notices: draft.notices, marks: withMark(marks, added[0], page.cursor), firstSeq,
      joined: !inside,
    },
  });
}

/**
 * The items the service puts in front of the newest page because they still run (`fold_running`): each has the `seq` of the
 * event after it. They started anywhere before the page, so they do not tell that it goes on from the held entries.
 */
function carriedKeys({ events }: ThreadPage): Set<string> {
  const keys = new Set<string>();
  for (let i = 0; i + 1 < events.length && events[i].seq === events[i + 1].seq; i++) {
    const { event } = events[i];
    if (event.type === 'itemStarted') keys.add(event.item.id);
  }
  return keys;
}

function addNewest(m: Model, page: ThreadPage): Model {
  if (!m.hasNewer) return m;
  const { memory } = m;
  const draft = newestDraft(m, page);
  const { nextKey } = memory;
  let from = nextKey === null || carriedKeys(page).has(nextKey) ? -1 : draft.order.indexOf(nextKey);
  if (from < 0) return replaceWithTail(m, page);
  // `dropNewest` leaves no notice at the end, so those right before the first dropped entry are missing too.
  while (from > 0 && isNotice(draft.order[from - 1])) from--;
  const held = new Set(m.order);
  const added = draft.order.slice(from).filter((key) => !held.has(key));
  const outcomes = new Map([...memory.outcomes, ...draft.outcomes]);
  const { version } = draft;
  const entries = new Map(m.entries);
  // The page may know more about the held entries than the stream told so far: an end, an answer.
  for (const [key, entry] of m.entries) {
    if (isPending(entry) && entry.kind === 'approval' && outcomes.has(entry.request.requestId)) {
      if (held.has(key)) entries.set(key, settled(entry, memory.usage, outcomes, version));
      else entries.delete(key);
    } else if (isOpenQuestion(entry)) {
      const newer = draft.entries.get(key) ?? noLongerOpen(entry, version);
      if (held.has(key) || isPending(newer)) entries.set(key, newer);
      else entries.delete(key);
    } else if (entry.kind === 'item' && entry.streaming) {
      const runs = draft.working && draft.openTurn === entry.item.turnId;
      const newer = draft.entries.get(key);
      entries.set(key, newer ? joinedEntry(entry, newer, version) : runs ? entry : made({ ...entry, streaming: false }, version));
    }
  }
  for (const key of added) entries.set(key, settled(draft.entries.get(key)!, memory.usage, outcomes, version));
  const joined: Model = {
    ...m,
    order: [...m.order, ...added],
    entries,
    queue: draft.queue,
    starting: draft.starting,
    caps: draft.caps,
    model: draft.model,
    working: draft.working,
    activity: draft.activity,
    resumedAt: resumedAfter(m, draft),
    hasNewer: false,
    readFailure: null,
    version,
    memory: { ...memory, outcomes, openTurn: draft.openTurn, isAutomatic: draft.isAutomatic, byEnd: new Set([...memory.byEnd, ...added.filter((key) => draft.byEnd.has(key))]), notices: draft.notices, nextKey: null },
  };
  return dropOldest(joined, oldestBrowsed(joined));
}

/** The newest page has every open question of the thread, so one that only an older page calls open was settled since. */
function noLongerOpen(entry: Entry, version: number): Entry {
  if (entry.kind !== 'item' || entry.item.kind !== 'question' || entry.item.state !== 'open') return entry;
  return made({ ...entry, item: { ...entry.item, state: 'closed' as const } }, version);
}

/** An entry of a page with what the rest of the thread knows about it: the usage of its turn, the answer it got. */
function settled(entry: Entry, usage: Memory['usage'], outcomes: Memory['outcomes'], version: number): Entry {
  if (entry.kind === 'turnEnd') return made({ ...entry, usage: usage.get(entry.turnId) ?? entry.usage }, version);
  if (entry.kind === 'approval') return made({ ...entry, outcome: outcomes.get(entry.request.requestId) ?? entry.outcome }, version);
  return entry;
}

/** The entries without `dropped`, except approvals and questions that still wait for an answer. */
function without(entries: Model['entries'], dropped: readonly string[]): Map<string, Entry> {
  const kept = new Map(entries);
  for (const key of dropped) if (!isPending(kept.get(key))) kept.delete(key);
  return kept;
}

/** The model without a message that was deleted for good. */
export function withoutItem(m: ThreadModel, itemId: string): ThreadModel {
  const { memory } = m as Model;
  if (!m.entries.has(itemId)) return m;
  const entries = new Map(m.entries);
  entries.delete(itemId);
  const spanning = new Map(memory.spanning);
  spanning.delete(itemId);
  // A page that began with it begins with what follows it: `cursor` reads what came before both.
  const next = m.order[m.order.indexOf(itemId) + 1];
  const marks = memory.marks.flatMap((mark) => (mark.key !== itemId ? [mark] : next === undefined || memory.marks.some(({ key }) => key === next) ? [] : [{ ...mark, key: next }]));
  return { ...m, order: m.order.filter((key) => key !== itemId), entries, version: m.version + 1, memory: { ...memory, spanning, marks } } as Model;
}

/** Whether the turn is over and has steps that can be folded. */
export function hasSteps(m: ThreadModel, turnId: string): boolean {
  if (!m.entries.has(`turn:${turnId}`)) return false;
  return [...foldedSteps(m).steps.values()].includes(turnId);
}

/** The finished turn whose fold the entry `key` is in; `null` for one that stands in the list by itself. */
export const foldedIn = (m: ThreadModel, key: string): string | null => foldedSteps(m).steps.get(key) || null;

/** The first of the newest `MAX_BROWSE_ITEMS` entries. */
function oldestBrowsed(m: Model): number {
  if (m.order.length <= MAX_BROWSE_ITEMS) return 0;
  const { steps } = foldedSteps(m);
  let from = m.order.length;
  for (let shown = 0; from > 0 && shown < MAX_BROWSE_ITEMS; from--) if (!steps.has(m.order[from - 1])) shown++;
  return from;
}

/** How many entries the oldest `MAX_BROWSE_ITEMS` are. A finished turn is not cut: without its end its steps would stand in the list again. */
function newestBrowsed(m: Model): number {
  const { order, entries } = m;
  if (order.length <= MAX_BROWSE_ITEMS) return order.length;
  const { steps } = foldedSteps(m);
  const begun = new Set<string>();
  let to = 0;
  for (let shown = 0; to < order.length && shown < MAX_BROWSE_ITEMS; to++) {
    const turnId = steps.get(order[to]);
    if (turnId === undefined) shown++;
    else begun.add(turnId);
  }
  for (let i = order.length - 1; i >= to; i--) {
    const entry = entries.get(order[i]);
    if (entry?.kind === 'turnEnd' && begun.has(entry.turnId)) return i + 1;
  }
  return to;
}

/** Drops the `cut` oldest entries. */
function dropOldest(m: Model, cut: number): Model {
  if (cut <= 0) return m;
  // The oldest held entry must be recognizable when its page is read again.
  while (cut < m.order.length - 1 && isNotice(m.order[cut])) cut++;
  const dropped = m.order.slice(0, cut);
  const gone = new Set(dropped);
  let marks = m.memory.marks;
  while (marks.some((mark) => gone.has(mark.key))) marks = marks.slice(1);
  const spanning = new Map(m.memory.spanning);
  for (const key of dropped) {
    const entry = m.entries.get(key);
    if (entry?.kind !== 'item') continue;
    if (entry.streaming) spanning.set(key, null);
    else if (spanning.has(key)) spanning.set(key, isFinished(entry) ? entry : null);
  }
  return {
    ...m,
    order: m.order.slice(cut),
    entries: without(m.entries, dropped),
    hasOlder: true,
    cursor: marks[0]?.cursor ?? null,
    version: m.version + 1,
    memory: { ...m.memory, marks, spanning, joined: marks[0]?.key === m.order[cut] },
  };
}

function dropNewest(m: Model): Model {
  let cut = newestBrowsed(m);
  if (cut === m.order.length) return m;
  while (cut > 1 && isNotice(m.order[cut - 1])) cut--;
  const dropped = m.order.slice(cut);
  const nextKey = dropped.find((key) => !isNotice(key)) ?? m.memory.nextKey;
  return { ...m, order: m.order.slice(0, cut), entries: without(m.entries, dropped), hasNewer: true, memory: { ...m.memory, nextKey } };
}

const ITEM_ROWS: Record<ChatItem['kind'], RowKind> = {
  agentMessage: 'assistant', reasoning: 'steps', toolCall: 'steps', webSearch: 'steps', command: 'steps',
  fileChange: 'steps', plan: 'plan', subagent: 'subagent', media: 'media', question: 'question',
};

/** Whether the agent holds a request until the user answers it. An open question holds nobody: the agent goes on without its answer. */
export const isHeldByRequest = (m: ThreadModel): boolean => [...m.entries.values()].some((entry) => entry.kind === 'approval' && entry.outcome === null);

/** Whether the agent reads what the user writes into its turn only after a request is answered: `sent` once they wrote since it asked.
 *  Words answer only an open question, which is an item: a request that asks questions holds the turn like any other. */
export function heldMessage(m: ThreadModel): 'sent' | 'open' | null {
  if (!m.working || !m.caps?.steer) return null;
  let isSent = false;
  let isHeld = false;
  for (const key of m.order) {
    const entry = m.entries.get(key);
    if (entry?.kind === 'approval' && entry.outcome === null) isHeld = true;
    else if (entry?.kind === 'user' && isHeld) isSent = true;
  }
  return isHeld ? isSent ? 'sent' : 'open' : null;
}

/** Whether the agent said anything in the chat. What is not read yet (`hasOlder`) holds an answer too. */
export const hasAnswered = (m: ThreadModel): boolean =>
  m.hasOlder || [...m.entries.values()].some((entry) => entry.kind === 'item' && entry.item.kind === 'agentMessage');

/** The keys of the approvals and open questions that wait for an answer, also of those outside the held part. */
export function pendingApprovalKeys(m: ThreadModel): string[] {
  return [...m.entries].flatMap(([key, entry]) => (isPending(entry) ? [key] : []));
}

/** The pictures and files an entry shows. */
function mediaOf(entry: Entry): readonly ChatMedia[] {
  if (entry.kind === 'user') return entry.attachments.flatMap((a) => a.media ?? []);
  if (entry.kind !== 'item') return [];
  return entry.item.kind === 'media' ? entry.item.items : ('media' in entry.item && entry.item.media) || [];
}

const quotesCache = new WeakMap<Entry, readonly string[]>();

/** The quotes an entry shows; read once, as the rows are made anew with every change. */
function quotesOf(entry: Entry): readonly string[] {
  if (entry.kind !== 'user') return [];
  let quotes = quotesCache.get(entry);
  if (!quotes) quotesCache.set(entry, quotes = partsOf(entry.text).flatMap(({ isQuote, text }) => (isQuote ? [text] : [])));
  return quotes;
}

/** What the messages of a model got after their end, by their keys, and the rows that brought it. */
interface LateMedia {
  ofMessage: ReadonlyMap<string, { media: readonly ChatMedia[]; version: number }>;
  drawn: ReadonlySet<string>;
}

/**
 * The pictures of an answer whose copies took long come in an item of their own (`Cmd::LateMedia` of the service). While the
 * message that names them is held, it draws them, and the item gets no row.
 */
function lateMedia(m: ThreadModel): LateMedia {
  const messages = new Map<string, { key: string; item: Extract<ChatItem, { kind: 'agentMessage' }> }[]>();
  const ofMessage = new Map<string, { media: ChatMedia[]; version: number }>();
  const drawn = new Set<string>();
  for (const key of m.order) {
    const entry = m.entries.get(key);
    if (entry?.kind !== 'item') continue;
    const { item } = entry;
    let inTurn = messages.get(item.turnId);
    if (!inTurn) messages.set(item.turnId, inTurn = []);
    if (item.kind === 'agentMessage') inTurn.push({ key, item });
    if (item.kind !== 'media' || item.items.length === 0) continue;
    const places = item.items.map(({ src }) => (!src ? [] : inTurn
      .filter((message) => message.item.text.includes(src) && !message.item.media?.some((one) => one.src === src))));
    if (places.some((found) => found.length === 0)) continue;
    drawn.add(key);
    places.forEach((found, i) => found.forEach((message) => {
      ofMessage.set(message.key, { media: [...ofMessage.get(message.key)?.media ?? [], item.items[i]], version: madeIn.get(entry) ?? 0 });
    }));
  }
  return { ofMessage, drawn };
}

/** An answered request; a question stays in sight, as the user told the agent something there. */
const isAnswered = (entry: Entry): boolean => entry.kind === 'approval' && entry.outcome !== null && entry.request.kind !== 'question';

/**
 * The entry is a step of the work. A subagent that goes on after its turn, or ended after it, stays the card it was: the turn was
 * folded long before, maybe far above what the user reads by then. While the turn runs, the live line tells of it.
 */
function isStep(entry: Entry, isLive: boolean): boolean {
  if (entry.kind !== 'item') return false;
  const { item } = entry;
  switch (item.kind) {
    case 'reasoning': case 'toolCall': case 'webSearch': case 'command': case 'fileChange': return true;
    case 'subagent': return isLive || item.status !== 'running' && !entry.isLate;
    default: return false;
  }
}

/** The turn whose steps stand behind the live line: that line is drawn only with the newest messages. */
const liveTurnOf = (m: ThreadModel): string | null => (m.working && !m.hasNewer ? openTurnOf(m) : null);

/** The place of the last message the user wrote; -1 without one. What a routine or another agent sends is none. */
function lastUserAt(m: ThreadModel): number {
  for (let at = m.order.length - 1; at >= 0; at--) {
    const entry = m.entries.get(m.order[at]);
    if (entry?.kind === 'user' && !entry.isAutomatic) return at;
  }
  return -1;
}

/** When the user wrote last; 0 when nothing of theirs is held. */
export function userWroteAt(m: ThreadModel): number {
  const entry = m.entries.get(m.order[lastUserAt(m)]);
  return entry?.kind === 'user' ? entry.at : 0;
}

interface FoldedSteps {
  /** The steps by their keys, each with its turn. */
  steps: ReadonlyMap<string, string>;
  /** The last step of a turn that failed or was stopped, when the agent said nothing after it: it stays in sight. */
  lastSteps: ReadonlySet<string>;
}

/** The steps of the finished turns, and of `live`, the one that runs. */
function foldedSteps(m: ThreadModel, live: string | null = null): FoldedSteps {
  const ends = new Map<string, number>();
  // The message that began a turn: the later ones of the same turn have higher numbers.
  const starts = new Map<string, number>();
  m.order.forEach((key, i) => {
    const entry = m.entries.get(key);
    if (entry?.kind === 'turnEnd') ends.set(entry.turnId, i);
    if (entry?.kind === 'user' && entry.id === `${entry.turnId}:0`) starts.set(entry.turnId!, i);
  });
  const lastUser = lastUserAt(m);
  const isFolded = (turnId: string): boolean => turnId === live || ends.has(turnId);
  // The turn each item stands in. What ran on in the background ends with the id of the turn that runs by then, and stays where it
  // began: in the turn whose end comes next, or in none that is held (`''`) when it stands before the message of its own.
  const turns: string[] = [];
  let next: string | null = live;
  for (let i = m.order.length - 1; i >= 0; i--) {
    const entry = m.entries.get(m.order[i]);
    if (entry?.kind === 'turnEnd') next = entry.turnId;
    else if (entry?.kind === 'user') {
      if (entry.turnId !== next || starts.get(next!) === i) next = null;
      else turns[i] = next!;
    } else if (entry?.kind === 'item') {
      const { turnId } = entry.item;
      if (next !== null && (ends.get(turnId) ?? Infinity) > i) turns[i] = next;
      else turns[i] = (starts.get(turnId) ?? -1) > i ? '' : turnId;
    }
  }
  const steps = new Map<string, string>();
  const lastSteps = new Set<string>();
  // A request names no turn: it belongs to the steps around it.
  let turnId: string | null = null;
  let hasStep = false;
  let waiting: string[] = [];
  /** The last item of the turn, when it is a step. */
  let lastStep: string | null = null;
  for (const [i, key] of m.order.entries()) {
    const entry = m.entries.get(key);
    if (!entry) continue;
    if (entry.kind === 'turnEnd' && entry.status.status !== 'completed' && lastStep !== null && steps.get(lastStep) === entry.turnId) lastSteps.add(lastStep);
    if (entry.kind === 'turnEnd' || entry.kind === 'user') {
      turnId = null;
      waiting = [];
      lastStep = null;
    } else if (entry.kind === 'item' && turns[i] !== turnId) {
      if (turnId !== null) waiting = [];
      turnId = turns[i];
      hasStep = false;
    }
    if (turnId !== null && !isFolded(turnId)) continue;
    // The calls of such a subagent stay the steps they were.
    const isLate = entry.kind === 'item' && entry.item.kind === 'subagent' && entry.item.turnId !== turnId;
    if (turnId !== null && isStep(entry, turnId === live) && !isLate) {
      for (const early of waiting) steps.set(early, turnId);
      waiting = [];
      hasStep = true;
      lastStep = key;
      steps.set(key, turnId);
    } else if (isAnswered(entry) && !(isUnanswered(entry) && i > lastUser)) {
      if (turnId !== null && hasStep) steps.set(key, turnId);
      else waiting.push(key);
    } else if (entry.kind === 'item' && entry.item.kind !== 'question') lastStep = null;
  }
  // The step the user just allowed comes in a moment.
  if (live !== null && (turnId === null || turnId === live)) for (const key of waiting) steps.set(key, live);
  return { steps, lastSteps };
}

const KEPT_COPY_KEY = 'Kopia plików {path} ma niezapisane lub niescalone zmiany, więc zostaje.';

/** The notices that say again what another row says: a sign-in after a turn that failed for want of it, and one that comes once more. */
function repeatedNotices(m: ThreadModel): ReadonlySet<string> {
  const repeated = new Set<string>();
  let needsSignIn = false;
  let hasExpired = false;
  /** Those since the last other entry, by what they say. */
  let told = new Map<string, string>();
  for (const key of m.order) {
    const entry = m.entries.get(key);
    if (entry?.kind !== 'notice') {
      told = new Map();
      needsSignIn = entry?.kind === 'turnEnd' && entry.status.status === 'failed' && entry.status.kind === 'auth';
      hasExpired ||= isUnanswered(entry);
      continue;
    }
    if (needsSignIn && entry.key === SIGN_IN_KEY || hasExpired && entry.key === EXPIRED_KEY) repeated.add(key);
    // The card of the archived chat says it, with what to do about it (`WorktreeCard`).
    if (entry.key === KEPT_COPY_KEY) {
      repeated.add(key);
      continue;
    }
    const says = JSON.stringify([entry.key, entry.params]);
    const before = told.get(says);
    if (before !== undefined) repeated.add(before);
    told.set(says, key);
  }
  return repeated;
}

/** Whether no later notice held here says the same as the notice `id`. */
export function isNewestNotice(m: ThreadModel, id: string): boolean {
  const keyOf = (at: string) => { const entry = m.entries.get(at); return entry?.kind === 'notice' ? entry.key : null; };
  return !m.order.slice(m.order.indexOf(id) + 1).some((at) => keyOf(at) === keyOf(id));
}

const ROUTED_KEY = 'Przekazuję do: {names}';

/** The requests of a group the notice `id` tells of; an earlier build did not say which they are. */
function requestsAt(m: ThreadModel, id: string): string[] {
  const entry = m.entries.get(id);
  return entry?.kind === 'notice' && entry.key === ROUTED_KEY ? entry.params?.requests?.split(',').filter(Boolean) ?? [] : [];
}

/** The requests of a group whose rows stand at the notice `id`: at the newest one that says to whom they went. */
export function routedHere(m: ThreadModel, id: string): string {
  const ids = requestsAt(m, id);
  if (ids.length === 0) return '';
  const later = new Set(m.order.slice(m.order.indexOf(id) + 1).flatMap((key) => requestsAt(m, key)));
  return ids.filter((request) => !later.has(request)).join(',');
}

/** Those of `open` no notice held here tells of: it stands further up or in another chat, or an earlier build wrote it. */
export function looseRequests(m: ThreadModel, open: readonly string[]): string {
  if (open.length === 0 || !m.loaded || m.hasNewer) return '';
  const told = new Set(m.order.flatMap((key) => requestsAt(m, key)));
  return open.filter((id) => !told.has(id)).join(',');
}

/** A pause this long before a message of the user is worth a word. */
const PAUSE_MS = 60 * 60_000;

interface Rows { folding: Folding | undefined; live: string | null; hasLiveSteps: boolean; liveMedia: readonly ChatMedia[]; hasOlder: boolean; rows: readonly ChatRow[] }

/**
 * The rows of an entries map; every change of what is shown makes a new map, a change of the queue does not. With what they were
 * made for.
 */
const rowsCache = new WeakMap<Model['entries'], Rows>();

/**
 * The rows of a model: steps in a row of one turn share one `steps` row. With a `folding` all steps of a finished turn have one
 * `work` row where the first of them stands, and lines of their own only while it is open; those of the running turn stand
 * behind the live line (`liveSteps`).
 */
export function rowsOf(m: ThreadModel, folding?: Folding): readonly ChatRow[] {
  return builtRows(m, folding).rows;
}

/** The turn that runs, when it has steps the live line can show or hide, whether they are in sight, and the pictures and files of
 *  those that are not. */
export function liveSteps(m: ThreadModel, folding: Folding): { turnId: string; isOpen: boolean; media: readonly ChatMedia[] } | null {
  const { live, hasLiveSteps, liveMedia } = builtRows(m, folding);
  return live !== null && hasLiveSteps ? { turnId: live, isOpen: isUnfolded(folding, live), media: liveMedia } : null;
}

function builtRows(m: ThreadModel, folding: Folding | undefined): Rows {
  const live = folding ? liveTurnOf(m) : null;
  const { hasOlder } = m;
  const cached = rowsCache.get(m.entries);
  if (cached && cached.folding === folding && cached.live === live && cached.hasOlder === hasOlder) return cached;
  const rows: ChatRow[] = [];
  const { ofMessage, drawn } = lateMedia(m);
  const { steps, lastSteps }: FoldedSteps = folding ? foldedSteps(m, live) : { steps: new Map(), lastSteps: new Set() };
  const works = new Map<string, { newest: number; row: ChatRow & { entryIds: string[]; work: WorkOf } }>();
  let group: { turnId: string; newest: number; row: ChatRow & { entryIds: string[] } } | null = null;
  let isAsked = false;
  let hasLiveSteps = false;
  const liveMedia: ChatMedia[] = [];
  /** When the last thing before the entry happened. */
  let before: number | null = null;
  const lastUser = lastUserAt(m);
  /** One row for all of them: one message asks for them again. */
  const missed = m.order.filter((key, i) => i > lastUser && isUnanswered(m.entries.get(key)));
  const repeated = repeatedNotices(m);
  const add = (row: ChatRow): void => {
    if (row.kind === 'user' || row.kind === 'automatic') isAsked = true;
    else if (isAsked && row.kind !== 'notice') {
      row.isReply = true;
      isAsked = false;
    }
    rows.push(row);
  };
  /** Counts a step to the row of its turn; answers whether it has a line of its own too. */
  const addToWork = (turnId: string, key: string, version: number, media: readonly ChatMedia[]): boolean => {
    if (turnId === live) {
      hasLiveSteps = true;
      if (isUnfolded(folding!, turnId)) return true;
      liveMedia.push(...media);
      return false;
    }
    let work = works.get(turnId);
    if (!work) {
      // The one step of a turn that was cut short stands for itself.
      if (lastSteps.has(key)) return true;
      work = { newest: 0, row: { key: `work:${turnId}`, kind: 'work', entryIds: [], version: 0, work: { turnId, isOpen: isUnfolded(folding!, turnId) } } };
      works.set(turnId, work);
      add(work.row);
    }
    const { row } = work;
    const { isOpen } = row.work;
    if (lastSteps.has(key) && !isOpen) return true;
    row.entryIds.push(key);
    work.newest = Math.max(work.newest, version);
    if (media.length > 0 && !isOpen) row.media = [...row.media ?? [], ...media];
    row.version = (work.newest * 1000 + row.entryIds.length) * 2 + Number(isOpen);
    return isOpen;
  };
  for (const key of m.order) {
    const entry = m.entries.get(key);
    if (!entry) continue;
    let stamp: number | undefined;
    if (entry.kind === 'user') {
      if (before === null ? !hasOlder : entry.at - before > PAUSE_MS) stamp = entry.at;
      before = Math.max(before ?? 0, entry.at);
    } else if (entry.kind === 'item') before = Math.max(before ?? 0, entry.item.endedAt ?? entry.item.startedAt);
    if (drawn.has(key) || repeated.has(key)) continue;
    const late = ofMessage.get(key);
    const ownVersion = madeIn.get(entry) ?? 0;
    // As for the steps below, the count is part of it.
    const version = late ? Math.max(ownVersion, late.version) * 1000 + late.media.length : ownVersion;
    const media = [...mediaOf(entry), ...late?.media ?? []];
    const turnId = steps.get(key);
    const isMaker = entry.kind === 'item' && madeAgentRefs(entry.item).length > 0;
    const sentTo = entry.kind === 'item' ? sentToThread(entry.item) : null;
    const addSent = (): void => { if (sentTo !== null) add({ key: `sent:${key}`, kind: 'helpers', entryIds: [], version, threads: [sentTo] }); };
    if (turnId !== undefined && !addToWork(turnId, key, version, media)) {
      group = null;
      if (isMaker) add({ key: `made:${key}`, kind: 'madeAgent', entryIds: [key], version });
      addSent();
      continue;
    }
    if (turnId !== undefined || entry.kind === 'item' && ITEM_ROWS[entry.item.kind] === 'steps') {
      const of = turnId ?? (entry.kind === 'item' ? entry.item.turnId : '');
      if (group === null || group.turnId !== of) {
        group = { turnId: of, newest: 0, row: { key: `steps:${key}`, kind: 'steps', entryIds: [], version: 0 } };
        add(group.row);
      }
      group.row.entryIds.push(key);
      group.newest = Math.max(group.newest, version);
      if (media.length > 0) group.row.media = [...group.row.media ?? [], ...media];
      // The count is part of the version: a group also changes when it only loses an entry.
      group.row.version = group.newest * 1000 + group.row.entryIds.length;
      if (isMaker) {
        group = null;
        add({ key: `made:${key}`, kind: 'madeAgent', entryIds: [key], version });
      }
      if (sentTo !== null) group = null;
      addSent();
      continue;
    }
    if (missed.includes(key) && key !== missed.at(-1)) continue;
    group = null;
    if (entry.kind === 'turnEnd') {
      isAsked = false;
      // The row of the steps says how long the turn took.
      if (works.has(entry.turnId)) addToWork(entry.turnId, key, version, []);
      if (entry.status.status === 'interrupted') rows.push({ key, kind: 'stopped', entryIds: [key], version });
      if (entry.status.status === 'failed') rows.push({ key: `error:${entry.turnId}`, kind: 'error', entryIds: [key], version });
      continue;
    }
    const quotes = quotesOf(entry);
    if (key === missed.at(-1)) {
      add({ key: 'missed', kind: 'missed', entryIds: missed, version: version * 1000 + missed.length });
      continue;
    }
    const kind = rowKind(entry);
    add({ key, kind, entryIds: [key], version, ...(quotes.length > 0 && { quotes }), ...(media.length > 0 && { media }), ...(stamp !== undefined && { stamp }) });
  }
  const built: Rows = { folding, live, hasLiveSteps, liveMedia, hasOlder, rows };
  rowsCache.set(m.entries, built);
  return built;
}

function rowKind(entry: Exclude<Entry, { kind: 'turnEnd' }>): RowKind {
  switch (entry.kind) {
    case 'item': return ITEM_ROWS[entry.item.kind];
    case 'approval': return entry.request.kind === 'question' ? 'question' : 'approval';
    case 'user': return isMachineEntry(entry) ? 'automatic' : 'user';
    default: return entry.kind;
  }
}
