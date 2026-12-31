// Shared by the real-app checks of the limits (1.3.0): the rings at the bottom of the rail and their hover card. `page` is a
// connectPage() page (tauri-app.mjs) or an app of ssh-ui-lib.mjs / demo-workspace.mjs; both send DevTools commands and evaluate.
import { sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;

/** The hover card of a ring. */
export const USAGE_HOVERCARD = tid('usage-hovercard');
/** The account blocks inside it (`usage-card-<accountId>`), without their menu buttons. */
export const USAGE_CARD = `${tidStart('usage-card-')}:not(${tidStart('usage-card-menu-')})`;
/** The menu button inside an account block. */
export const USAGE_CARD_MENU = tidStart('usage-card-menu-');
/** "Przełącz" of an account that is not in use. */
export const USAGE_SWITCH_TO = tidStart('usage-switch-to-');
/** Whether an account block (an expression of the page) is the account in use. */
export const inUse = (card) => `${card}?.hasAttribute('data-in-use') === true`;
/** Opens the one line of an account that is not in use (`card`: an expression of the page), so its limits and its menu show. */
export const openAccountLine = (page, card) => page.evaluate(`(() => { const line = ${card}?.querySelector(${js(`${tidStart('usage-other-')}[aria-expanded="false"]`)}); line?.click(); return !!line; })()`);
/** Every notice and warning of the accounts in the card. */
export const USAGE_NOTICE = `:is(${tid('usage-notice')}, ${tid('usage-warning')})`;
/** The refresh button while a read is running. */
export const USAGE_REFRESHING = `${tid('usage-refresh')}[aria-busy="true"]`;

const send = (page, method, params) => (page.send ?? page.cdp)(method, params);
const cardOpen = `!!document.querySelector(${js(USAGE_HOVERCARD)})`;

/** Moves the mouse to a point of the page. */
const moveTo = (page, { x, y }) => send(page, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });

/** The middle of an element of the page. */
const middleOf = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);

/** Clicks an element with the mouse, as a user does. */
export async function clickWithMouse(page, selector) {
  const at = await middleOf(page, selector);
  await moveTo(page, at);
  for (const type of ['mousePressed', 'mouseReleased']) await send(page, 'Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
}

/** Moves the mouse off the rings and the card (Esc when the card was clicked open or opened from the keyboard) and waits until the card is gone. */
export async function closeUsageCard(page) {
  await moveTo(page, await page.evaluate('({ x: innerWidth - 40, y: Math.round(innerHeight / 2) })'));
  for (let i = 0; i < 5 && await page.evaluate(cardOpen); i++) await sleep(100);
  if (await page.evaluate(cardOpen)) {
    for (const type of ['rawKeyDown', 'keyUp']) await send(page, 'Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  }
  await waitFor(page, `!${cardOpen}`, 5000, 'the limits card closed');
}

/** Moves the mouse over the ring of `provider` (`overflow` for the shared ring) and waits for its hover card. */
export async function openUsageCard(page, provider) {
  const ring = tid(`usage-ring-${provider}`);
  await waitFor(page, `!!document.querySelector(${js(ring)})`, 30000, `the ${provider} limit ring`);
  await closeUsageCard(page);
  await moveTo(page, await middleOf(page, ring));
  await waitFor(page, cardOpen, 5000, `the hover card of ${provider}`);
}
