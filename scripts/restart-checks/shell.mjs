// Restart check of the shell settings (scripts/verify-restart-existing-data.mjs, plan 03 SH-2.2): a 1.2.8 seed loads in CLI
// mode, and the Monitor tile follows the seed's `settings.sidePanels.monitor` (1.2.8 writes it; railPins never overrides it).
// The edit changes one pin through the rail's "..." menu: Usage is pinned when the seed has Waiting off, otherwise (the rich
// seed has `sidePanels: { monitor: true, waiting: true }`) Database, pinned by default, is unpinned. After a quit and a
// restart the changed pin holds, on screen and in the saved `settings.railPins`.
import { waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;
const fail = (message) => { throw new Error(message); };
const saved = (page) => page.evaluate('window.mc.loadState().then((s) => s.settings)');
const tile = (page, id) => page.evaluate(`!!document.querySelector(${js(tid(`rail-tile-${id}`))})`);
/** The pin the edit changes for this seed: pin Usage, or unpin Database when the seed has Waiting on (a pin of 1.2.8 without a page now). */
const editFor = (page) => (page.seed?.settings?.sidePanels?.waiting === true ? { id: 'db', pinned: false } : { id: 'usage', pinned: true });

export async function check(page, phase) {
  await waitFor(page, `!!document.querySelector(${js(tid('rail-more'))})`, 15000, 'the rail');
  const s = await saved(page);
  if (s.appMode !== 'cli') fail(`appMode ${js(s.appMode)}`);
  if ((await tile(page, 'monitor')) !== (s.sidePanels?.monitor === true)) fail(`${phase}: the Monitor tile does not follow sidePanels (${js(s.sidePanels)})`);
  if (phase !== 'afterEdit') return;
  const { id, pinned } = editFor(page);
  if ((await tile(page, id)) !== pinned) fail(`the ${id} pin (${pinned}) was lost after the restart`);
  if (s.railPins?.cli?.[id] !== pinned) fail(`settings.railPins is ${js(s.railPins)}`);
}

export async function edit(page) {
  const { id, pinned } = editFor(page);
  await page.evaluate(`document.querySelector(${js(tid('rail-more'))}).click()`);
  const pin = tid(`rail-more-${id}-pin`);
  await waitFor(page, `!!document.querySelector(${js(pin)})`, 5000, `the ${id} row of the "..." menu`);
  if (await page.evaluate(`document.querySelector(${js(pin)}).getAttribute('aria-pressed') === ${js(String(pinned))}`)) fail(`${id} is already ${pinned ? 'pinned' : 'unpinned'} before the edit`);
  await page.evaluate(`document.querySelector(${js(pin)}).click()`);
  await waitFor(page, `${pinned ? '' : '!'}document.querySelector(${js(tid(`rail-tile-${id}`))})`, 5000, `the ${id} tile ${pinned ? 'added' : 'removed'}`);
  await waitFor(page, `window.mc.loadState().then((s) => s.settings.railPins?.cli?.[${js(id)}] === ${pinned})`, 10000, `the ${id} pin saved`);
  // Esc closes the "..." menu, so the next module's edit starts with nothing open.
  const esc = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...esc });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...esc });
  await waitFor(page, `document.querySelector(${js(tid('rail-more'))})?.getAttribute('aria-expanded') !== 'true'`, 5000, 'the "..." menu closed');
}
