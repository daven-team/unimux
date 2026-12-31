/**
 * Where the page of the browser lies. The page belongs to another process and the system paints it over the whole window, always a
 * moment after the app has painted its own: moved together with the app's own boxes it would run after them. So it is moved only in
 * one jump. Whatever keeps moving, and whatever covers it, is shown with a still picture of it, which is a part of the app's own page,
 * and the page itself is put away until all is quiet.
 *
 * Free of React and of the document, so a test can play any sequence (test/page-follower.test.ts); PagePlace.tsx connects it.
 */
import type { BrowserPlace, BrowserRect } from '../../../shared/browser';

export interface Seen {
  /** In CSS pixels of the window. */
  box: BrowserRect;
  scale: number;
  radius: number;
  /** What lies over it, in the coordinates of the window. */
  over: readonly BrowserRect[];
  isCovered: boolean;
  /** Something is being dragged: the edge of a panel, a file. The page would swallow it. */
  isHeld: boolean;
}

export interface PlaceWorld<Still> {
  /** `null`: it has no place now. */
  look(): Seen | null;
  place(place: Omit<BrowserPlace, 'threadId'>): void;
  /** A picture of the page as it is. */
  still(): Promise<Still | null>;
  /** Draws the picture where the page lies, `null` takes it away. */
  show(still: Still | null): void;
  /** Runs once before the next paint. */
  frame(run: () => void): () => void;
  later(run: () => void, ms: number): () => void;
  now(): number;
}

/** So long without a change, and nobody looks any more until something happens: longer than anything in the app fades or slides. */
const LOOK_MS = 250;
/** One jump, and one more: a layout that settles. The third with no rest between them is a motion, however many frames a screen has in a second. */
const JUMPS = 2;
/** A picture that takes longer than this is not waited for. */
export const STILL_MS = 150;
/** How long all has to be quiet before the page comes back. */
export const QUIET_MS = 120;
/** The picture stays under the page until that has painted itself. */
export const LINGER_MS = 400;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** On whole pixels of the screen: a page is never drawn between two. */
export function snapped({ x, y, width, height }: BrowserRect, scale: number): BrowserRect {
  const at = (value: number): number => Math.round(value * scale);
  const [left, top] = [at(x), at(y)];
  return { x: left / scale, y: top / scale, width: Math.max(0, at(x + width) - left) / scale, height: Math.max(0, at(y + height) - top) / scale };
}

/** What lies over the page, in its own coordinates, cut to it, and never smaller than it is. */
export function holesOf(rect: BrowserRect, over: readonly BrowserRect[], scale: number): BrowserRect[] {
  return over.flatMap((box) => {
    const left = Math.max(0, Math.floor((box.x - rect.x) * scale));
    const top = Math.max(0, Math.floor((box.y - rect.y) * scale));
    const right = Math.min(Math.round(rect.width * scale), Math.ceil((box.x + box.width - rect.x) * scale));
    const bottom = Math.min(Math.round(rect.height * scale), Math.ceil((box.y + box.height - rect.y) * scale));
    return right > left && bottom > top ? [{ x: left / scale, y: top / scale, width: (right - left) / scale, height: (bottom - top) / scale }] : [];
  });
}

type Phase =
  /** It has no place. */
  | 'away'
  | 'live'
  /** Its picture is being taken; it stands where it was. */
  | 'freezing'
  /** The picture stands in its place. */
  | 'frozen';

export class PageFollower<Still> {
  private phase: Phase = 'away';
  private sent: Omit<BrowserPlace, 'threadId'> | null = null;
  private lastLook = '';
  private lastRect = '';
  private changedAt = 0;
  private pokedAt = 0;
  private movedAt = 0;
  private moves = 0;
  private stopFrame: (() => void) | null = null;
  private stopLinger: (() => void) | null = null;
  private stopDeadline: (() => void) | null = null;
  /** Counts the pictures: an old one that comes late is dropped. */
  private turn = 0;
  private isOver = false;

  constructor(private readonly world: PlaceWorld<Still>) {}

  /** Something may have moved it. */
  poke(): void {
    if (this.isOver) return;
    this.pokedAt = this.world.now();
    this.stopFrame ??= this.world.frame(this.step);
  }

  /** It is gone from the window. */
  stop(): void {
    if (this.isOver) return;
    this.isOver = true;
    for (const stop of [this.stopFrame, this.stopLinger, this.stopDeadline]) stop?.();
    this.turn += 1;
    this.putAway();
    this.world.show(null);
  }

  get isLive(): boolean { return this.phase === 'live'; }

  private readonly step = (): void => {
    this.stopFrame = null;
    const seen = this.world.look();
    const isLooking = seen ? this.follow(seen) : this.leave();
    const isQuiet = !isLooking || this.world.now() - Math.max(this.changedAt, this.pokedAt) >= LOOK_MS;
    if (!isQuiet || this.isWaiting(seen)) this.stopFrame ??= this.world.frame(this.step);
  };

  /** The picture stands there with nothing over it: the page comes back as soon as all is quiet. */
  private isWaiting(seen: Seen | null): boolean {
    return this.phase === 'frozen' && seen !== null && !seen.isCovered && !seen.isHeld;
  }

  private leave(): boolean {
    if (this.phase !== 'away') {
      this.phase = 'away';
      this.turn += 1;
      this.stopDeadline?.();
      this.stopLinger?.();
      this.putAway();
      this.world.show(null);
    }
    this.lastRect = this.lastLook = '';
    return false;
  }

  private follow(seen: Seen): boolean {
    const rect = snapped(seen.box, seen.scale);
    const place = { rect, scale: seen.scale, radius: seen.radius, holes: holesOf(rect, seen.over, seen.scale) };
    const rectKey = JSON.stringify([rect, seen.scale]);
    const lookKey = JSON.stringify([place, seen.isCovered, seen.isHeld]);
    const isFirst = this.lastRect === '';
    const hasMoved = !isFirst && rectKey !== this.lastRect;
    const now = this.world.now();
    if (now - this.movedAt >= QUIET_MS) this.moves = 0;
    if (hasMoved) { this.moves += 1; this.movedAt = now; }
    if (lookKey !== this.lastLook) this.changedAt = now;
    [this.lastRect, this.lastLook] = [rectKey, lookKey];
    const hasToWait = seen.isCovered || seen.isHeld;

    if (rect.width === 0 || rect.height === 0) return this.leave();
    switch (this.phase) {
      case 'away':
        // It comes into a window that covers it already: there is nothing to take a picture of.
        if (hasToWait) { this.phase = 'frozen'; break; }
        this.phase = 'live';
        this.send(place);
        break;
      case 'live':
        if (!hasToWait && this.moves <= JUMPS) { this.send(place); break; }
        // What stands on the veil is free at once, the rest follows with the picture.
        if (!hasMoved) this.send(place);
        this.freeze();
        break;
      case 'freezing':
        if (same(rect, this.sent?.rect)) this.send(place);
        break;
      case 'frozen':
        if (!hasToWait && now - this.changedAt >= QUIET_MS) this.thaw(place);
        break;
    }
    return true;
  }

  private send(place: Omit<BrowserPlace, 'threadId'>): void {
    if (same(place, this.sent)) return;
    this.sent = place;
    this.world.place(place);
  }

  private putAway(): void {
    if (this.sent === null || this.sent.rect === null) return;
    this.send({ rect: null, scale: this.sent.scale, radius: 0, holes: [] });
  }

  private freeze(): void {
    this.phase = 'freezing';
    this.stopLinger?.();
    const turn = ++this.turn;
    let isDone = false;
    const done = (still: Still | null): void => {
      if (turn !== this.turn) return;
      if (isDone) {
        // It came late, and the page is still away: better than an empty place.
        if (still) this.world.show(still);
        return;
      }
      isDone = true;
      this.stopDeadline?.();
      this.world.show(still);
      // The picture is painted first, then the page goes: between them there is never an empty place.
      this.world.frame(() => this.world.frame(() => {
        if (turn !== this.turn) return;
        this.phase = 'frozen';
        this.putAway();
        this.poke();
      }));
    };
    this.stopDeadline = this.world.later(() => done(null), STILL_MS);
    this.world.still().then(done, () => done(null));
  }

  private thaw(place: Omit<BrowserPlace, 'threadId'>): void {
    this.phase = 'live';
    this.moves = 0;
    this.turn += 1;
    this.send(place);
    this.stopLinger = this.world.later(() => this.world.show(null), LINGER_MS);
  }
}
