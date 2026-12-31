/**
 * The messages of one thread. Only the rows in view (and a few around them) are in the DOM, between two spacers. Rows are
 * measured once drawn; until then their height is an estimate, so a layout pass repeats until the drawn rows have their
 * real heights and only then sets the scroll position, all before the browser paints.
 *
 * The list follows its end while the user is there. One that came to its end by itself while the user went up goes on to every
 * new end too, but keeps the older messages above it until the user scrolls. Otherwise the row being read stays where it is,
 * whatever arrives, grows or is dropped above or below it.
 */
import { memo, useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type WheelEvent } from 'react';
import { variableRowWindow, type VariableRowWindow } from '../../../shared/virtualRows';
import { ErrorBoundary, PanelFallback } from '../components/ErrorBoundary';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { chatHost } from './chatHost';
import { estimateRowHeight, RowHeightCache } from './rowHeights';
import { anchorAfterPrepend, anchorAt, appendedRows, findRow, foldedTurns, followDecision, followsAfterScroll, isAtBottom, placeIn, pxToEnd, rowsInView, stillUnseen, type ScrollAnchor } from './scrollFollow';
import { HelpersRow } from './cards/HelpersRow';
import { StepPictures } from './cards/StepPictures';
import { RowThread } from './cards/threadContext';
import { useHelpers, withHelpers } from './helpers';
import { LiveLine } from './LiveLine';
import { LooseRequests } from './cards/LooseRequests';
import { StartingMessage } from './StartingMessage';
import { isSameRow, isTailFull, liveSteps, MAX_HELD_ITEMS, rowsOf, type ChatRow, type ThreadModel } from './threadModel';
import { useThreadResults, withResults } from './threadResults';
import { useThreadModel } from './threadStore';
import { keepUnfolded, useFolding, withKept } from './turnFolds';
import { chatWire } from './wire';
import './messageList.css';

/** Older messages are read this far before the top. */
const LOAD_OLDER_PX = 400;
/** Between the top of the view and a row the user jumped to. */
const REVEAL_ABOVE_PX = 48;
/** As long as `is-revealed` takes to fade (messageList.css). */
const REVEAL_MARK_MS = 2000;
/** Most pages arrive sooner: the note about reading them would only flash. */
const LOADING_NOTE_MS = 200;

export interface MessageListProps {
  threadId: string;
  /** Keep it stable: a new function draws every row in view again. */
  renderRow: (row: ChatRow) => ReactNode;
}

export function MessageList({ threadId, renderRow }: MessageListProps) {
  // Position, heights and counts belong to one thread.
  return <ThreadRows key={threadId} threadId={threadId} renderRow={renderRow} />;
}

interface RowProps extends Pick<MessageListProps, 'renderRow'> {
  row: ChatRow;
  watch: (el: HTMLElement | null) => (() => void) | undefined;
  /** The user jumped to it. */
  isMarked: boolean;
}

/** A component of its own, so an error in what draws the row stays in the boundary around it: one message must not take the chat away. */
const Drawn = ({ row, renderRow }: Pick<RowProps, 'row' | 'renderRow'>) => renderRow(row);
const fallback = (retry: () => void): ReactNode => <PanelFallback retry={retry} />;

const Row = memo(
  function Row({ row, renderRow, watch, isMarked }: RowProps) {
    return <div ref={watch} className={isMarked ? 'chat-list__row is-revealed' : 'chat-list__row'}><ErrorBoundary name="chat-row" fallback={fallback}><Drawn row={row} renderRow={renderRow} /></ErrorBoundary></div>;
  },
  (a, b) => a.isMarked === b.isMarked && isSameRow(a.row, b.row) && a.renderRow === b.renderRow && a.watch === b.watch,
);

/** What the last layout left behind, for the next one and for the event handlers. */
interface View {
  follow: boolean;
  anchor: ScrollAnchor | null;
  scrollTop: number;
  /** Where the list went down by itself to keep the row in place: the events of it are no scroll of the user, until there is one. */
  placedAt: number | null;
  /** The list stands at its end without following it, so no older messages are dropped: the last entry as it came there. */
  standsSince: string | null;
  height: number;
  /** The rows the list was settled with, and whether newer ones were missing then. */
  rows: readonly ChatRow[];
  hasNewer: boolean;
  /** The first entries of the new messages below. */
  unseen: readonly string[];
  /** The user opened or closed the steps of a turn: their row stays where it is, also at the end of the list. */
  isPinned?: boolean;
  /** What decides whether more messages are to be read, as of the last look. */
  loadedFor: string;
  /** The cursor the last trim left: the page it reads was dropped, or is not needed at the end. */
  trimmedTo?: string | null;
  /** The turn whose steps the live line shows and hides. */
  liveTurn: string | null;
  /** The rows in the DOM. */
  drawn: { rows: readonly ChatRow[]; window: VariableRowWindow };
}

function ThreadRows({ threadId, renderRow }: MessageListProps) {
  const { tr } = useI18n();
  const model = useThreadModel(threadId);
  const folding = useFolding();
  const helpers = useHelpers(threadId);
  const results = useThreadResults(threadId);
  const { hasOlder, hasNewer, cursor } = model;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [unseen, setUnseen] = useState(0);
  const [markedRow, setMarkedRow] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [cache] = useState(() => new RowHeightCache(estimateRowHeight));
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const olderRequested = useRef(false);
  const viewRef = useRef<View>({
    follow: true, anchor: null, scrollTop: 0, placedAt: null, standsSince: null, height: 0, rows: [], hasNewer: false, unseen: [], loadedFor: '', liveTurn: null,
    drawn: { rows: [], window: { start: 0, end: 0, padTop: 0, padBottom: 0 } },
  });
  const view = viewRef.current;

  let { rows, last: lastHelpers } = withHelpers(rowsOf(model, folding), model, helpers);
  // A turn that ends does not take away what the user reads.
  const folded = foldedTurns(view.rows, rows);
  const used = folded.length > 0 ? usedRows() : null;
  const kept = folded.flatMap(({ turnId, rows: own }) => (own.some(({ key }) => used!.has(key)) ? [turnId] : []));
  if (kept.length > 0) ({ rows, last: lastHelpers } = withHelpers(rowsOf(model, withKept(folding, kept)), model, helpers));
  rows = withResults(rows, model, results);
  const steps = liveSteps(model, folding);
  /** The live line goes with its turn, and the focus that is in it goes to what has the steps from then on. */
  const focusedTurn = view.liveTurn !== null && document.activeElement?.classList.contains('chat-live__toggle') && scrollRef.current?.contains(document.activeElement) ? view.liveTurn : null;

  // Where this layout goes. Nothing of what was read is left only when all rows were read again: with the newest page while
  // newer rows were missing (they go on from its start), or with a fresh tail.
  const heights = rows.map((row) => cache.expected(row));
  const stands = view.standsSince !== null && !hasNewer;
  const read = view.follow || stands || !view.anchor ? null : placeIn(rows, view.anchor, view.rows, (row) => cache.expected(row));
  const place = read ? 'anchor' : !view.follow && view.hasNewer ? 'start' : 'end';
  const top = read ? anchorAfterPrepend(read.offset, heights.slice(0, read.index))
    : place === 'start' ? 0
      : anchorAfterPrepend(-view.height, heights);
  const shown = variableRowWindow(top, view.height, heights);

  /**
   * The rows the user reads: those in view after a scroll up. At the end of the list, where rows come and go by themselves, only
   * those with something open in view. And those with the focus or a selection in them.
   */
  function usedRows(): Set<string> {
    const { drawn, anchor, follow, standsSince } = view;
    const used = new Set(follow || standsSince !== null || !anchor ? [] : rowsInView(view.rows, view.rows.map((row) => cache.expected(row)), anchor, view.height).map(({ key }) => key));
    const [box, list] = [scrollRef.current, rowsRef.current];
    if (!box || !list) return used;
    const { top: from, bottom: to } = box.getBoundingClientRect();
    const selection = window.getSelection();
    const marked = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    drawn.rows.slice(drawn.window.start, drawn.window.end).forEach(({ key }, i) => {
      const el = list.children[1 + i];
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const isOpen = rect.top < to && rect.bottom > from && el.querySelector('[aria-expanded="true"]') !== null;
      if (isOpen || el.contains(document.activeElement) || marked?.intersectsNode(el)) used.add(key);
    });
    return used;
  }

  /** Stores the heights of the drawn rows; true when one is not as expected. */
  function measureRows(): boolean {
    const list = rowsRef.current!;
    const { drawn } = view;
    cache.setWidth(list.clientWidth);
    let changed = false;
    for (let i = drawn.window.start; i < drawn.window.end; i++) {
      const el = list.children[1 + i - drawn.window.start];
      if (cache.measured(drawn.rows[i], el.getBoundingClientRect().height)) changed = true;
    }
    return changed;
  }

  /** Rows that got shorter let the browser move the view to the new end: that is no scroll of the user. */
  function noteClamp(): void {
    const box = scrollRef.current!;
    if (box.scrollTop >= view.scrollTop || pxToEnd(box) >= 1) return;
    if (view.placedAt === view.scrollTop) view.placedAt = box.scrollTop;
    view.scrollTop = box.scrollTop;
  }

  /** Scrolls to the end or back to the row being read. */
  function keepPlace(): void {
    const box = scrollRef.current!;
    const { anchor, drawn } = view;
    // A scroll whose event did not come yet ends the stay at the end.
    if (box.scrollTop !== view.scrollTop) view.standsSince = null;
    if (view.follow) {
      box.scrollTop = box.scrollHeight;
    } else if (view.standsSince !== null) {
      box.scrollTop = box.scrollHeight;
      view.placedAt = box.scrollTop;
    } else if (anchor) {
      const el = rowsRef.current!.children[1 + findRow(drawn.rows, anchor.row) - drawn.window.start];
      if (el?.classList.contains('chat-list__row')) {
        // A scroll whose event did not come yet is not undone.
        const scrolled = box.scrollTop - view.scrollTop;
        const shift = el.getBoundingClientRect().top - box.getBoundingClientRect().top + anchor.offset + scrolled;
        if (Math.abs(shift) >= 0.5) {
          const from = box.scrollTop;
          box.scrollTop += shift;
          if (scrolled === 0 && (box.scrollTop > from || view.placedAt === from)) view.placedAt = box.scrollTop;
        }
      }
    }
    view.scrollTop = box.scrollTop;
  }

  function setUnseenRows(ids: readonly string[]): void {
    view.unseen = ids;
    setUnseen(ids.length);
  }

  /** The user is at the end again: the list follows it and drops the older messages read meanwhile. */
  function followEnd(): void {
    view.follow = true;
    view.placedAt = null;
    view.standsSince = null;
    setUnseenRows([]);
    trimToTail();
  }

  /** The list stays at its end from here on, whatever comes below, until the user scrolls. */
  function standAtEnd(): void {
    const box = scrollRef.current!;
    if (!hasNewer && pxToEnd(box) < 1) view.standsSince = model.order.at(-1) ?? null;
  }

  /** The scroll position counted from the first row. */
  const rowsScrollTop = (): number => scrollRef.current!.getBoundingClientRect().top - rowsRef.current!.getBoundingClientRect().top;

  useLayoutEffect(() => {
    if (kept.length > 0) keepUnfolded(kept);
  });

  // After every render: rows change their size with their content.
  useLayoutEffect(() => {
    const box = scrollRef.current!;
    view.drawn = { rows, window: shown };
    if (box.clientHeight === 0) return; // not shown
    // The row beside the lost one may be out of view, and only a drawn one can be kept in its place.
    if (read?.isBeside) view.anchor = anchorAt(rows, heights, top);
    noteClamp();
    const resized = box.clientHeight !== view.height;
    view.height = box.clientHeight;
    if (measureRows() || resized) {
      redraw();
      return;
    }
    if (hasNewer) view.standsSince = null;
    if (place === 'end' && !stands) view.follow = true;
    if (place === 'start') {
      view.anchor = null;
      box.scrollTop = 0;
    }
    const appended = appendedRows(view.rows, rows);
    // Rows that follow a gap were held back, not new.
    if (followDecision(view.follow || stands, appended.length > 0 ? 'append' : 'grow') === 'badge' && !view.hasNewer) view.unseen = [...view.unseen, ...appended.map((row) => row.entryIds[0])];
    keepPlace();
    if ((view.isPinned || view.hasNewer && !hasNewer) && isAtBottom(box)) view.follow = true;
    view.isPinned = false;
    if (view.follow) view.standsSince = null;
    else if (view.standsSince === null && view.placedAt === view.scrollTop) standAtEnd();
    // By then the older messages are far above.
    else if (view.standsSince !== null && !model.order.slice(-MAX_HELD_ITEMS).includes(view.standsSince)) {
      view.follow = true;
      view.standsSince = null;
    }
    // The steps among them are one row once their turn is over.
    setUnseenRows(view.follow || view.standsSince !== null ? [] : stillUnseen(view.unseen, rows, hasNewer));
    view.rows = rows;
    view.hasNewer = hasNewer;
    view.anchor = anchorAt(rows, heights, rowsScrollTop());
    const loadedFor = `${hasOlder} ${hasNewer} ${cursor} ${view.height}`;
    if (loadedFor !== view.loadedFor) {
      view.loadedFor = loadedFor;
      loadMore();
    }
  });

  /** Behind the layout above, which would go to the end again: the next one scrolls to the row the user jumped to. */
  const revealed = chatHost().useRevealed?.(threadId) ?? null;
  const shownReveal = useRef(revealed);
  useLayoutEffect(() => {
    if (!revealed || revealed === shownReveal.current) return;
    shownReveal.current = revealed;
    // From here on, also while older messages are read: a list that follows its end would drop them.
    view.follow = false;
    view.standsSince = null;
    view.placedAt = null;
    // The one row of a turn has its steps too, and stands above them.
    const has = ({ entryIds }: ChatRow): boolean => entryIds.includes(revealed.itemId);
    const row = revealed.isThere && (rows.find((one) => one.kind !== 'work' && has(one)) ?? rows.find(has));
    if (!row) return;
    view.anchor = { row, offset: -REVEAL_ABOVE_PX };
    view.rows = rows;
    setMarkedRow(row.key);
    redraw();
    scrollRef.current!.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (markedRow === null) return undefined;
    const timer = setTimeout(() => setMarkedRow(null), REVEAL_MARK_MS);
    return () => clearTimeout(timer);
  }, [markedRow]);

  useLayoutEffect(() => {
    view.liveTurn = steps?.turnId ?? null;
    if (focusedTurn === null || scrollRef.current!.contains(document.activeElement)) return;
    const at = rows.findIndex((row) => row.work?.turnId === focusedTurn);
    const button = at >= shown.start && at < shown.end ? rowsRef.current!.children[1 + at - shown.start].querySelector('button') : null;
    (button ?? scrollRef.current!).focus({ preventScroll: true });
  });

  /** The list holds all it may hold at its end; another page would only be trimmed and read again, without an end. */
  const isFull = (held: ThreadModel): boolean => isTailFull(held) || held.cursor === view.trimmedTo;

  function trimToTail(): void {
    const wire = chatWire();
    const before = wire.store(threadId).get();
    wire.trimToTail(threadId);
    const after = wire.store(threadId).get();
    if (after !== before) view.trimmedTo = after.cursor;
  }

  /**
   * Reads the messages missing near the view. Only for a settled list: until then its position means nothing. Unless the
   * user asks for older messages, they are read only until the list is full, however little of the view its rows take.
   */
  function loadMore(asked = false): void {
    const box = scrollRef.current;
    if (!box || box.clientHeight === 0) return;
    const wire = chatWire();
    const held = wire.store(threadId).get();
    if (held.hasNewer && isAtBottom(box)) void wire.loadNewer(threadId);
    if (!held.hasOlder || box.scrollTop >= LOAD_OLDER_PX || olderRequested.current) return;
    if (!asked && isFull(held)) return;
    olderRequested.current = true;
    const note = setTimeout(() => setLoadingOlder(true), LOADING_NOTE_MS);
    void wire.loadOlder(threadId).finally(() => {
      olderRequested.current = false;
      clearTimeout(note);
      setLoadingOlder(false);
      // Another page if this one did not fill the space; a read that failed waits for the next scroll.
      if (wire.store(threadId).get().cursor !== held.cursor) loadMore();
      // Reading older messages ended the trim of every frame; a list that is still at its end needs it again.
      if (scrollRef.current && view.follow && !olderRequested.current) trimToTail();
    });
  }

  useEffect(() => {
    if (view.follow && model.order.length > MAX_HELD_ITEMS) trimToTail();
  }, [model]);

  function onScroll(): void {
    const box = scrollRef.current!;
    if (box.clientHeight === 0) return;
    const followed = view.follow;
    // The event of a position set here is no scroll of the user.
    const moved = box.scrollTop !== view.scrollTop;
    // Older messages above a list that fit into the view leave it at its end, and the user reads on above.
    if (box.scrollTop !== view.placedAt) {
      view.placedAt = null;
      view.standsSince = null;
      view.follow = followsAfterScroll(box, view.scrollTop, followed) && (followed || !hasNewer);
    }
    view.scrollTop = box.scrollTop;
    const { drawn } = view;
    const known = drawn.rows.map((row) => cache.expected(row));
    const at = rowsScrollTop();
    view.anchor = anchorAt(drawn.rows, known, at);
    const next = variableRowWindow(at, view.height, known);
    if (view.follow && !followed) followEnd();
    if (next.start !== drawn.window.start || next.end !== drawn.window.end) redraw();
    loadMore(moved && !view.follow);
  }

  /** The user goes up at the top of the list, where no scroll event comes; a short list has no other way to older messages. */
  function goUp(): void {
    if (scrollRef.current!.scrollTop >= 1) return;
    const held = chatWire().store(threadId).get();
    // More than a list at its end holds: the user reads older messages from here on.
    if (held.hasOlder && isFull(held)) {
      view.follow = false;
      standAtEnd();
    }
    loadMore(true);
  }

  /** The user goes down at the end of the list, where no scroll event comes either. */
  function goDown(): void {
    if (!view.follow && !hasNewer && isAtBottom(scrollRef.current!)) followEnd();
  }

  /**
   * Before the button of a `work` row, or the one for more of a long message, does its work: what it brings comes or goes under it,
   * and its row stays where it was clicked. The steps of the
   * running turn come above the live line, which is the end of the list, so the list keeps its end in sight.
   */
  function onClickCapture(e: MouseEvent): void {
    if ((e.target as Element).closest('.chat-live__toggle')) return followEnd();
    const el = (e.target as Element).closest('.chat-work__toggle, .chat-more')?.closest('.chat-list__row');
    if (!el) return;
    const { drawn } = view;
    const row = drawn.rows[drawn.window.start + Array.prototype.indexOf.call(rowsRef.current!.children, el) - 1];
    if (!row) return;
    view.anchor = { row, offset: scrollRef.current!.getBoundingClientRect().top - el.getBoundingClientRect().top };
    view.follow = false;
    view.standsSince = null;
    view.isPinned = true;
  }

  function onWheel(e: WheelEvent): void {
    if (e.ctrlKey) return;
    if (e.deltaY < 0) goUp();
    else if (e.deltaY > 0) goDown();
  }

  function onKeyDown(e: KeyboardEvent): void {
    // Not the keys of a field or a card in the list.
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') goUp();
    if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'End') goDown();
  }

  async function showNewest(): Promise<void> {
    const wire = chatWire();
    if (hasNewer) await wire.loadNewer(threadId);
    if (!scrollRef.current || wire.store(threadId).get().hasNewer) return;
    followEnd();
    redraw();
    // The button is gone now.
    scrollRef.current.focus({ preventScroll: true });
  }

  // Rows and the list itself also change their size without a render of the list: an opened card, a picture, the composer.
  const onResize = useRef(() => {});
  useLayoutEffect(() => {
    onResize.current = () => {
      const box = scrollRef.current;
      if (!box || box.clientHeight === 0) return;
      noteClamp();
      if (!measureRows() && box.clientHeight === view.height) return;
      keepPlace();
      redraw();
    };
  });
  const observer = useRef<ResizeObserver | null>(null);
  const [watch] = useState(() => (el: HTMLElement | null) => {
    if (!el) return undefined;
    observer.current ??= new ResizeObserver(() => onResize.current());
    observer.current.observe(el);
    return () => observer.current?.unobserve(el);
  });
  useLayoutEffect(() => watch(scrollRef.current), [watch]);

  return (
    <div className="chat-list">
      <div
        ref={scrollRef} className="chat-list__scroll" role="log" aria-live="polite" tabIndex={0} data-testid="chat-list"
        onScroll={onScroll} onWheel={onWheel} onKeyDown={onKeyDown} onClickCapture={onClickCapture}
      >
        <div ref={rowsRef} className="chat-list__rows">
          <div style={{ height: shown.padTop }} />
          {rows.slice(shown.start, shown.end).map((row) => <Row key={row.key} row={row} renderRow={renderRow} watch={watch} isMarked={row.key === markedRow} />)}
          <div style={{ height: shown.padBottom }} />
        </div>
        <div ref={watch} className="chat-list__starting">
          {!hasNewer && (
            <>
              <HelpersRow threads={lastHelpers} />
              <LooseRequests threadId={threadId} />
              <StartingMessage threadId={threadId} />
              {steps && <RowThread value={threadId}><StepPictures items={steps.media} /></RowThread>}
              <LiveLine threadId={threadId} turnId={steps?.turnId ?? null} isOpen={!!steps?.isOpen} />
            </>
          )}
        </div>
      </div>
      {loadingOlder && (
        <div className="chat-list__loading" role="status">
          <Spinner size={12} />
          {tr('Wczytywanie starszych wiadomości')}
        </div>
      )}
      {unseen > 0 && (
        <Button className="chat-list__new" size="sm" icon="chevron-down" testId="chat-new-messages" onClick={() => void showNewest()}>
          {tr('Nowe wiadomości ({count})', { count: unseen })}
        </Button>
      )}
    </div>
  );
}
