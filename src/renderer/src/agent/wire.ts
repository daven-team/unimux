/**
 * Feeds the thread models from the `chat` port. Batches wait in one queue that is applied once per animation frame, so a
 * store tells its rows about a whole frame at once. Only the thread on screen and the last few shown before it are held;
 * the events of every other thread are skipped (the thread list has its own index).
 *
 * The newest page of a thread names the last batch it covers (`wireSeq`). Batches may arrive before and after the answer
 * of the read, so those of the thread wait while it runs, and later each one is compared with that number.
 */
import type { ChatResult, ChatWireBatch, ThreadPage } from '../../../shared/chat';
import type { ThreadEvent } from '../../../shared/chatEvents';
import { takeChatPort } from './chatPort';
import { noteSeenThread } from './threadIndex';
import { applyEvents, applyPage, createThreadModel, trimToTail, trimWhileBrowsing, withoutItem, withReadFailure, type ThreadModel } from './threadModel';

/** One thread model as an external store. */
export interface ThreadStore {
  /** The current model; empty until the thread was shown, and again some time after it was left. */
  get(): ThreadModel;
  subscribe(fn: () => void): () => void;
}

export interface WireDeps {
  /** Runs `cb` once, with the next frame. */
  raf(cb: () => void): number;
  read(threadId: string, cursor: string | null): Promise<ChatResult<{ page: ThreadPage }>>;
  visible(threadId: string | null): void;
}

type EventsListener = (threadId: string, events: readonly ThreadEvent[]) => void;

export interface WireDispatcher {
  push(batch: ChatWireBatch): void;
  /** A message was deleted for good. */
  forget(threadId: string, itemId: string): void;
  /** Hears the events of every thread as they arrive, not with a frame: a hidden window draws none. Answers how to stop. */
  onEvents(fn: EventsListener): () => void;
  /** Shows a thread (`null`: none) and settles once its model is ready; a read that failed (`readFailure`) is tried again by the next call. */
  setVisible(threadId: string | null): Promise<void>;
  store(threadId: string): ThreadStore;
  loadOlder(threadId: string): Promise<void>;
  loadNewer(threadId: string): Promise<void>;
  /** The user is back at the end of the thread: drops the older messages read meanwhile. */
  trimToTail(threadId: string): void;
  /** `heldItemsMax`: the most items a thread has held after a frame (for `scripts/perf-chat.mjs`). */
  stats(): { heldItemsMax: number };
}

/** Threads held besides the one on screen. */
const RECENT_THREADS = 3;
/** A hidden window draws no frames: its batches are applied this often. */
const HIDDEN_FRAME_MS = 500;

/** What one batch brought for one thread. */
interface Part {
  seq: number;
  events: readonly ThreadEvent[];
}

class HeldThread implements ThreadStore {
  model: ThreadModel;
  readonly listeners = new Set<() => void>();
  /** The model follows the thread; otherwise it is empty. */
  held = false;
  /** The user reads older messages: the oldest entries stay. */
  browsing = false;
  /** The batches up to this one are in the page read last ... */
  covered = 0;
  /** ... which was joined to the held entries, so only the usage it brought is still missing. */
  joined = false;
  /** Parts that arrived while the newest page is being read. */
  waiting: Part[] | null = null;
  loading: Promise<void> | null = null;
  loadingOlder: Promise<void> | null = null;
  /** The messages that were deleted: a page read before still has them. */
  readonly gone = new Set<string>();

  constructor(readonly id: string, private readonly onIdle: () => void) {
    this.model = createThreadModel(id);
  }

  readonly get = (): ThreadModel => this.model;

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
      if (this.held) this.onIdle();
    };
  };

  set(read: ThreadModel): void {
    let model = read;
    for (const itemId of this.gone) model = withoutItem(model, itemId);
    if (model === this.model) return;
    this.model = model;
    for (const listener of [...this.listeners]) listener();
  }

  /** `model` with the parts it does not have yet. */
  fold(model: ThreadModel, parts: readonly Part[], visible: boolean): ThreadModel {
    const events = parts.flatMap((part) => {
      if (part.seq > this.covered) return part.events;
      return this.joined ? part.events.filter((e) => e.type === 'usage') : [];
    });
    const next = applyEvents(model, events, { visible });
    return this.browsing ? trimWhileBrowsing(next) : trimToTail(next);
  }

  drop(): void {
    this.held = false;
    this.browsing = false;
    this.model = createThreadModel(this.id);
  }
}

export function createWireDispatcher(deps: WireDeps): WireDispatcher {
  const threads = new Map<string, HeldThread>();
  const watchers = new Set<EventsListener>();
  let queue: ChatWireBatch[] = [];
  let scheduled = false;
  let visible: string | null = null;
  /** The shown threads, the newest first. */
  let recent: string[] = [];
  let heldItemsMax = 0;

  const thread = (id: string): HeldThread => {
    let t = threads.get(id);
    if (!t) threads.set(id, (t = new HeldThread(id, dropOthers)));
    return t;
  };

  const isKept = (t: HeldThread): boolean => recent.includes(t.id) || t.listeners.size > 0;

  function dropOthers(): void {
    for (const t of threads.values()) if (t.held && !isKept(t)) t.drop();
  }

  const read = (t: HeldThread, cursor: string | null): Promise<ChatResult<{ page: ThreadPage }>> =>
    deps.read(t.id, cursor).catch((error: unknown) => ({ ok: false, code: 'failed', message: String(error) }));

  function flush(): void {
    scheduled = false;
    const batches = queue;
    queue = [];
    const parts = new Map<string, Part[]>();
    for (const { seq, threads: changed } of batches) {
      for (const { threadId, events } of changed) {
        if (events.length === 0) continue;
        const list = parts.get(threadId);
        if (list) list.push({ seq, events });
        else parts.set(threadId, [{ seq, events }]);
      }
    }
    for (const [id, list] of parts) {
      const t = threads.get(id);
      if (t?.waiting) t.waiting.push(...list);
      else if (t?.held) {
        t.set(t.fold(t.model, list, id === visible));
        heldItemsMax = Math.max(heldItemsMax, t.model.order.length);
      }
    }
  }

  /** Reads the newest page; `apply` gets it with the parts that arrived meanwhile. Runs one at a time per thread. */
  function readNewest(t: HeldThread, apply: (page: ThreadPage, parts: Part[]) => void): Promise<void> {
    t.waiting = [];
    t.loading = read(t, null).then((answer) => {
      const parts = t.waiting ?? [];
      t.waiting = null;
      t.loading = null;
      if (!isKept(t)) return;
      if (answer.ok) apply(answer.page, parts);
      else t.set(withReadFailure(t.held ? t.fold(t.model, parts, t.id === visible) : t.model, answer));
    });
    return t.loading;
  }

  const loadTail = (t: HeldThread): Promise<void> => readNewest(t, (page, parts) => {
    t.held = true;
    t.browsing = false;
    t.covered = page.wireSeq ?? 0;
    t.joined = false;
    t.set(t.fold(applyPage(t.model, page, 'tail'), parts, t.id === visible));
  });

  async function setVisible(id: string | null): Promise<void> {
    if (id !== visible) {
      const left = visible === null ? undefined : threads.get(visible);
      visible = id;
      // Before the read: the text streamed from now on comes to this window.
      deps.visible(id);
      if (left?.held && !left.model.hasNewer) {
        left.browsing = false;
        left.set(trimToTail(left.model));
      }
      if (id !== null) recent = [id, ...recent.filter((r) => r !== id)];
      recent = recent.slice(0, id === null ? RECENT_THREADS : RECENT_THREADS + 1);
      dropOthers();
    }
    if (id === null) return;
    const t = thread(id);
    if (t.loading) await t.loading;
    // The text a held thread streamed in the background comes from the service with `visible`.
    if (id === visible && (!t.held || t.model.stale)) await (t.loading ?? loadTail(t));
  }

  async function readOlder(t: HeldThread): Promise<void> {
    if (t.loading) await t.loading;
    t.browsing = true;
    const [oldest] = t.model.order;
    // A page may hold nothing to show, or only what is held already.
    while (t.held && t.browsing && t.model.hasOlder && t.model.order[0] === oldest) {
      const { cursor } = t.model;
      const answer = await read(t, cursor);
      if (!answer.ok || !t.held || !t.browsing) return;
      if (t.model.cursor !== cursor) continue; // trimmed or read again meanwhile
      t.set(applyPage(t.model, answer.page, 'older'));
      if (t.model.cursor === cursor) return;
    }
  }

  return {
    push(batch) {
      queue.push(batch);
      if (!scheduled) {
        scheduled = true;
        deps.raf(flush);
      }
      for (const { threadId, events } of batch.threads) for (const watcher of watchers) watcher(threadId, events);
    },
    onEvents(fn) {
      watchers.add(fn);
      return () => { watchers.delete(fn); };
    },
    setVisible,
    store: thread,
    forget(id, itemId) {
      const t = threads.get(id);
      if (!t) return;
      t.gone.add(itemId);
      t.set(t.model);
    },
    async loadOlder(id) {
      const t = threads.get(id);
      if (!t?.held || !t.model.hasOlder) return;
      t.loadingOlder ??= readOlder(t).finally(() => { t.loadingOlder = null; });
      await t.loadingOlder;
    },
    async loadNewer(id) {
      const t = threads.get(id);
      if (t?.loading) await t.loading;
      if (!t?.held || !t.model.hasNewer) return;
      await (t.loading ?? readNewest(t, (page, parts) => {
        const covered = page.wireSeq ?? 0;
        const isVisible = id === visible;
        const before = t.fold(t.model, parts.filter((p) => p.seq <= covered), isVisible);
        const next = applyPage(before, page, 'newer');
        t.covered = covered;
        t.joined = next.order.includes(before.order[before.order.length - 1]);
        t.set(t.fold(next, parts.filter((p) => p.seq > covered), isVisible));
      }));
    },
    trimToTail(id) {
      const t = threads.get(id);
      if (!t?.held || t.model.hasNewer) return;
      t.browsing = false;
      t.set(trimToTail(t.model));
    },
    stats: () => ({ heldItemsMax }),
  };
}

/** The next animation frame, or a timer when the window draws none. */
function nextFrame(cb: () => void): number {
  const run = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    cb();
  };
  const frame = requestAnimationFrame(run);
  const timer = setTimeout(run, HIDDEN_FRAME_MS);
  return frame;
}

let wire: WireDispatcher | null = null;
let started: Promise<WireDispatcher> | null = null;

/** The dispatcher of this window. */
export function chatWire(): WireDispatcher {
  wire ??= createWireDispatcher({
    raf: nextFrame,
    read: (threadId, cursor) => window.mc.chat.read(threadId, cursor),
    visible: (threadId) => {
      noteSeenThread(threadId);
      window.mc.chat.visible(threadId);
    },
  });
  return wire;
}

/** Connects the dispatcher of this window to the `chat` port (once). */
export function startChatWire(): Promise<WireDispatcher> {
  started ??= takeChatPort().then((port) => {
    const dispatcher = chatWire();
    window.mc.on('chat:messageDeleted', ({ threadId, itemId }) => dispatcher.forget(threadId, itemId));
    port.onmessage = (e: MessageEvent<ChatWireBatch>) => dispatcher.push(e.data);
    // The handle of the scripts that drive the real app (`main.tsx`).
    const debug = (window as unknown as { __mc?: Record<string, unknown> }).__mc;
    if (debug) debug.chatWire = dispatcher;
    return dispatcher;
  });
  return started;
}
