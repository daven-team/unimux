// The page over a frozen screen (src/renderer/src/screen) as the user works with it, for the scripts that check the picture of
// the screen in the real app.
import { connectPage, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const CODES = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, z: 90 };
const CTRL = 2;
/** The frozen picture; the marks are drawn on another canvas after it. */
const PICTURE = `document.querySelector(${js(`${tid('screen-page')} > canvas`)})`;

/** The pages over the displays that are there now. */
export const screenTargets = async (port) => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.url.includes('/desk/screen.html'));

/** Whether there are `count` of them, soon. */
export async function screensAre(port, count, timeoutMs = 20000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(50)) if ((await screenTargets(port)).length === count) return true;
  return false;
}

/** The page over the display whose picture is `width` wide (without it: over the first one that answers), once it is drawn. */
export async function screenPage(port, width = null) {
  for (const end = Date.now() + 15000; Date.now() < end; await sleep(50)) {
    for (const { id } of await screenTargets(port)) {
      const page = await connectPage(port, { match: id, timeoutMs: 5000 });
      const drawn = await waitFor(page, `document.documentElement.dataset.windowShown !== 'false' && !!document.querySelector(${js(tid('screen-hint'))}) && ${PICTURE}.width`, 15000, 'the page over the screen');
      if (width === null || drawn === width) return new ScreenPage(page);
      page.close();
    }
  }
  throw new Error('no page over the screen');
}

/** One page. Points are pixels of the picture. */
export class ScreenPage {
  constructor(page) { this.page = page; }

  async #at([x, y]) {
    this.scale ??= await this.page.evaluate(`innerWidth / ${PICTURE}.width`);
    return { x: x * this.scale, y: y * this.scale };
  }
  /** The picture of the display, as [width, height]. */
  size() { return this.page.evaluate(`[${PICTURE}.width, ${PICTURE}.height]`); }
  async #mouse(type, point, buttons) { await this.page.send('Input.dispatchMouseEvent', { type, ...await this.#at(point), button: 'left', buttons, clickCount: 1 }); }
  down(point) { return this.#mouse('mousePressed', point, 1); }
  move(point) { return this.#mouse('mouseMoved', point, 1); }
  async up(point) {
    await this.#mouse('mouseReleased', point, 0);
    await sleep(120);
  }
  async drag(...points) {
    await this.down(points[0]);
    for (const point of points.slice(1)) await this.move(point);
    await this.up(points.at(-1));
  }
  click(point) { return this.drag(point); }
  async press(key, { ctrl = false } = {}) {
    const params = { key, windowsVirtualKeyCode: CODES[key], modifiers: ctrl ? CTRL : 0 };
    // The key may take the page along before it answers; whether it did is for the caller to look at.
    for (const event of [{ type: 'keyDown', ...(key === 'Enter' && { text: '\r' }) }, { type: 'keyUp' }]) await this.page.send('Input.dispatchKeyEvent', { ...params, ...event }).catch(() => {});
  }
  /** A press of a button of the bar as the mouse does it. */
  async tap(id) {
    const at = await this.page.evaluate(`(() => { const r = document.querySelector(${js(tid(id))}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) await this.page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons, clickCount: 1 }).catch(() => {});
    await sleep(80);
  }
  text(id) { return this.page.evaluate(`document.querySelector(${js(tid(id))})?.textContent ?? null`); }
  /** What is chosen, as [x, y, width, height]. */
  async area() { return (await this.page.evaluate(`document.querySelector(${js(tid('screen-page'))}).dataset.area ?? null`))?.split(',').map(Number) ?? null; }
}
