// The app with its windows on the desktop, for the scripts that check them: the check build on scratch data, on a Win32 desktop
// of its own (own-desktop.mjs), or parked off the screens.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { standInClis } from './app-env.mjs';
import { seedChatApp } from './chat-app.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';

const js = JSON.stringify;
/** The dock and the island are built in a pause of whoever works at this computer. A check must not wait for one. */
export const PAUSE_MS = 5000;

/** Asks until `ready(answer)` is true; the last answer either way. */
export async function until(ask, ready, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask();
    if (ready(answer) || Date.now() > end) return answer;
    await sleep(150);
  }
}

/** The app of the check build with an empty project, once or several times on the same data. */
export class DeskRun {
  root = mkdtempSync(join(tmpdir(), 'desk-'));

  /** `seed`: as for `seedChatApp`. */
  constructor(seed) {
    this.seed = seedChatApp(this.root, seed);
  }

  /** `sees`: how the program beside the app stands when it starts, or null while the main window keeps the front. */
  async start({ offscreen = false, env = {}, sees = '' } = {}) {
    this.port = await freePort();
    const { dataDir } = this.seed;
    const extraEnv = { ...standInClis(this.root), ...env };
    this.desktop = offscreen ? null : new OwnDesktop();
    this.child = launchApp({ dataDir, scratch: this.root, port: this.port, offscreen, extraEnv, ownDesktop: this.desktop?.spawn });
    this.app = this.desktop ? await this.desktop.started : this.child.pid;
    this.page = await connectPage(this.port, { timeoutMs: 60000 });
    await waitFor(this.page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'the main window');
    if (this.desktop) {
      await this.desk({ sky: { top: true, mine: sees === null } });
      if (sees !== null) {
        await this.aside();
        await this.desktop.ask('come', sees);
      }
    }
  }
  /** The main window goes to the lower left: at the top of a display it would send the island and the dock away. */
  aside() { return bridgeCall(this.page.evaluate, 'window', { label: 'main', action: 'setBounds', x: 0, y: 240, width: 860, height: 560 }); }
  /** `sky` without `idle`: nobody has touched the keyboard or the mouse for a while, whatever somebody does there. */
  desk(args) { return bridgeCall(this.page.evaluate, 'desk', args.sky ? { ...args, sky: { idle: PAUSE_MS, ...args.sky } } : args); }
  hold(dock, island = null) { return this.desk({ hold: dock || island ? { dock, island } : null }); }
  look(ready, timeoutMs) { return until(() => this.desk({ look: true }), ready, timeoutMs); }
  /** What a page said until `ready` says it is enough. */
  async said(ready) {
    const words = [];
    await until(async () => { words.push(...(await this.desk({ take: true })).words.map(({ word }) => word)); return words; }, ready, 5000);
    return words;
  }
  async target(name) {
    const list = await until(async () => (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json(), (all) => all.some((t) => t.url.includes(name)));
    return list.find((t) => t.url.includes(name));
  }
  async pageOf(name) { return this.pageAt((await this.target(name))?.id); }
  pageAt(id) { return connectPage(this.port, { match: id, timeoutMs: 10000 }); }
  async end() {
    this.page?.close();
    this.desktop?.close();
    if (this.child && await waitExit(this.child, 5000) === null) killTree(this.child);
    this.child = null;
  }
  async clean() {
    await this.end().catch(() => undefined);
    rmSync(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

/** The middle of an element of a page, in pixels of its window. */
export const middle = (selector, n = 0) => `(() => { const r = document.querySelectorAll(${js(selector)})[${n}].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2].map((v) => Math.round(v * devicePixelRatio)); })()`;

export async function shot(page, name) {
  await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 120, g: 130, b: 140, a: 1 } });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  await page.send('Emulation.setDefaultBackgroundColorOverride');
  const file = join(ensureShots(), name);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`     ${file}`);
}
