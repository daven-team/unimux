// The page of the browser follows its place in the window: a sequence of layout changes is played frame by frame against a page
// that is always late, as the real one is. What the system paints itself only the real app can show.
import { describe, expect, it } from 'vitest';
import type { BrowserPlace } from '../src/shared/browser';
import { holesOf, PageFollower, snapped, STILL_MS, type Seen } from '../src/renderer/src/browser/pageFollower';

const FRAME = 1000 / 60;
/** So many frames after it was told the page of the other process stands in its new place. */
const LATE = 2;
type Sent = Omit<BrowserPlace, 'threadId'>;

/** One window: `seen` is its layout; each `run` paints frames and notes what somebody in front of it would have seen. */
function windowWith(scale = 1, stillMs = 40, frameMs = FRAME) {
  let now = 0;
  let frames: (() => void)[] = [];
  let timers: { at: number; run: () => void }[] = [];
  const seen: { now: Seen | null } = { now: { box: { x: 700, y: 80, width: 400, height: 600 }, scale, radius: 8, over: [], isCovered: false, isHeld: false } };
  const all: { frame: number; place: Sent }[] = [];
  const sent: typeof all = [];
  const paints: { page: Sent | null; still: string | null; seen: Seen | null }[] = [];
  let still: string | null = null;
  let stills = 0;
  const later = (run: () => void, ms: number) => { const timer = { at: now + ms, run }; timers.push(timer); return () => { timers = timers.filter((one) => one !== timer); }; };
  const follower = new PageFollower<string>({
    look: () => seen.now,
    place: (place) => { all.push({ frame: paints.length, place }); sent.push(all.at(-1)!); },
    still: () => new Promise((done) => { stills += 1; const name = `still ${stills}`; later(() => done(name), stillMs); }),
    show: (one) => { still = one; },
    frame: (run) => { frames.push(run); return () => { frames = frames.filter((one) => one !== run); }; },
    later, now: () => now,
  });
  const run = async (count: number, change?: (i: number) => void) => {
    for (let i = 0; i < count; i++) {
      now += frameMs;
      for (const timer of timers.filter(({ at }) => at <= now)) { timers = timers.filter((one) => one !== timer); timer.run(); }
      await Promise.resolve();
      await Promise.resolve();
      if (change) { change(i); follower.poke(); }
      const due = frames;
      frames = [];
      for (const each of due) each();
      const page = all.filter(({ frame }) => frame <= paints.length - LATE).at(-1)?.place ?? null;
      paints.push({ page: page?.rect ? page : null, still, seen: seen.now });
    }
  };
  const set = (change: Partial<Seen>) => { seen.now = { ...seen.now!, ...change }; };
  const box = (change: Partial<Seen['box']>) => set({ box: { ...seen.now!.box, ...change } });
  const isIdle = () => frames.length === 0;
  /** How far the page stood from its place, in each paint. */
  const off = (from = 0) => paints.slice(from).map(({ page, seen: at }) => (page && at ? Math.max(Math.abs(page.rect!.x - at.box.x), Math.abs(page.rect!.x + page.rect!.width - at.box.x - at.box.width), Math.abs(page.rect!.y + page.rect!.height - at.box.y - at.box.height)) : 0));
  /** Paints with neither the page nor its picture. */
  const empty = (from = 0) => paints.slice(from).filter(({ page, still: picture, seen: at }) => at && !page && !picture).length;
  return { follower, seen, sent, paints, run, set, box, isIdle, off, empty, stills: () => stills };
}

describe.each([1, 1.25, 1.5])('at %d pixels for one', (scale) => {
  const start = async (stillMs?: number) => { const w = windowWith(scale, stillMs); w.follower.poke(); await w.run(30); w.sent.length = 0; return w; };

  it('stands on whole pixels, and then nobody looks any more', async () => {
    const w = windowWith(scale);
    w.box({ x: 700.3, width: 399.9 });
    w.follower.poke();
    await w.run(30);
    expect(w.sent).toHaveLength(1);
    const { rect } = w.sent[0].place;
    for (const edge of [rect!.x, rect!.y, rect!.x + rect!.width, rect!.y + rect!.height]) expect(Math.abs(edge * scale - Math.round(edge * scale))).toBeLessThan(1e-6);
    expect(w.isIdle()).toBe(true);
  });

  it('jumps once with a layout that jumps, without a picture', async () => {
    const w = await start();
    await w.run(1, () => w.box({ x: 400, width: 700 }));
    await w.run(30);
    expect([w.sent.length, w.stills()]).toEqual([1, 0]);
    expect(w.off().at(-1)).toBeLessThan(1);
  });

  it('is a picture while the edge of the panel is dragged, and back in the end', async () => {
    const w = await start();
    const from = w.paints.length;
    w.set({ isHeld: true });
    await w.run(90, (i) => w.box({ x: 700 - 3 * i, width: 400 + 3 * i }));
    // It runs after the edge only for the moment in which its picture is taken.
    const late = w.off(from).filter((px) => px > 1).length;
    expect(late * FRAME).toBeLessThan(STILL_MS);
    expect(w.empty(from)).toBe(0);
    expect(w.sent.map(({ place }) => place.rect)).toEqual([null]);
    w.set({ isHeld: false });
    w.follower.poke();
    await w.run(60);
    expect(w.sent.at(-1)!.place.rect).toEqual(snapped({ x: 433, y: 80, width: 667, height: 600 }, scale));
    expect([w.empty(from), w.paints.at(-1)!.still, w.isIdle()]).toEqual([0, null, true]);
  });

  it('is a picture while a panel slides or the window is resized', async () => {
    const w = await start();
    const from = w.paints.length;
    await w.run(40, (i) => w.box({ height: 600 - 5 * i }));
    expect(w.off(from).filter((px) => px > 1).length * FRAME).toBeLessThan(STILL_MS + 4 * FRAME);
    await w.run(60);
    expect([w.stills(), w.empty(from), w.off().at(-1)! < 1, w.paints.at(-1)!.page !== null]).toEqual([1, 0, true, true]);
  });

  it('knows a motion on a fast screen too, where it has frames with nothing new', async () => {
    const w = windowWith(scale, 40, 1000 / 175);
    w.follower.poke();
    await w.run(80);
    w.sent.length = 0;
    await w.run(200, (i) => w.box({ height: 600 - 5 * Math.floor(i / 4) }));
    expect(w.sent.length).toBeLessThan(6);
    await w.run(200);
    expect([w.stills(), w.off().at(-1)! < 1, w.isIdle()]).toEqual([1, true, true]);
  });

  it('leaves room for a menu, which it is never smaller than, and stays itself', async () => {
    const w = await start();
    await w.run(1, () => w.set({ over: [{ x: 900.4, y: 60, width: 180.2, height: 200.5 }] }));
    await w.run(30);
    expect([w.sent.length, w.stills()]).toEqual([1, 0]);
    const { rect, holes: [hole] } = w.sent[0].place;
    expect(rect!.x + hole.x).toBeLessThanOrEqual(900.4);
    expect(rect!.x + hole.x + hole.width).toBeGreaterThanOrEqual(1080.6 - 1e-9);
    expect([hole.y, rect!.y + hole.height >= 260.5]).toEqual([0, true]);
    await w.run(1, () => w.set({ over: [] }));
    await w.run(3);
    expect(w.sent.at(-1)!.place.holes).toEqual([]);
  });

  it('is a picture under a dialog, which is free over it at once', async () => {
    const w = await start();
    const from = w.paints.length;
    const dialog = { x: 600, y: 200, width: 400, height: 200 };
    await w.run(1, () => w.set({ over: [dialog], isCovered: true }));
    expect(w.sent[0].place.holes).toHaveLength(1);
    await w.run(300);
    expect([w.paints.at(-1)!.page, w.paints.at(-1)!.still, w.empty(from), w.isIdle()]).toEqual([null, 'still 1', 0, true]);
    await w.run(1, () => w.set({ over: [], isCovered: false }));
    await w.run(60);
    expect([w.paints.at(-1)!.page !== null, w.paints.at(-1)!.still, w.empty(from), w.isIdle()]).toEqual([true, null, 0, true]);
  });

  it('takes a picture that comes late for as long as the page is away', async () => {
    const w = await start(400);
    await w.run(1, () => w.set({ isCovered: true }));
    await w.run(15);
    expect([w.paints.at(-1)!.page, w.paints.at(-1)!.still]).toEqual([null, null]);
    await w.run(20);
    expect(w.paints.at(-1)!.still).toBe('still 1');
  });

  it('goes away even when no picture comes', async () => {
    const w = await start(5000);
    await w.run(1, () => w.set({ isCovered: true }));
    await w.run(20);
    expect([w.sent.at(-1)!.place.rect, w.paints.at(-1)!.still]).toEqual([null, null]);
    // The late one is not drawn over what came since.
    await w.run(1, () => w.set({ isCovered: false }));
    await w.run(400);
    expect([w.paints.at(-1)!.still, w.paints.at(-1)!.page !== null]).toEqual([null, true]);
  });

  it('says at most one place in a frame, whatever happens at once', async () => {
    const w = await start();
    await w.run(200, (i) => {
      if (i % 7 === 0) w.box({ x: 700 - (i % 40), width: 400 + (i % 40) });
      w.set({ isHeld: i % 50 > 30, isCovered: i % 90 > 70, over: i % 11 > 6 ? [{ x: 720, y: 90, width: 50, height: 50 }] : [] });
      w.follower.poke();
      w.follower.poke();
    });
    await w.run(60);
    const frames = w.sent.map(({ frame }) => frame);
    expect(new Set(frames).size).toBe(frames.length);
    w.set({ isHeld: false, isCovered: false });
    w.follower.poke();
    await w.run(60);
    expect(w.off().at(-1)).toBeLessThan(1);
    expect(w.paints.at(-1)!.page).not.toBeNull();
  });
});

it('is nowhere once its place is gone, also in the middle of a picture', async () => {
  const w = windowWith();
  w.follower.poke();
  await w.run(5);
  await w.run(1, () => w.set({ isCovered: true }));
  await w.run(1, () => { w.seen.now = null; });
  await w.run(40);
  expect([w.sent.at(-1)!.place.rect, w.paints.at(-1)!.still, w.isIdle()]).toEqual([null, null, true]);
  const count = w.sent.length;
  w.follower.stop();
  w.follower.poke();
  await w.run(5);
  expect(w.sent).toHaveLength(count);
});

it('has no holes beside it', () => {
  expect(holesOf({ x: 100, y: 100, width: 50, height: 50 }, [{ x: 0, y: 0, width: 100, height: 100 }, { x: 150, y: 100, width: 9, height: 9 }], 1)).toEqual([]);
});
