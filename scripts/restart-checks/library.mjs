// Restart check of the Library (scripts/verify-restart-existing-data.mjs, LB-2.6): the 300 notes and 200 snippets of the
// 1.2.8 seed (library-seed.mjs) load into one list with unique ids and nothing lost; a pinned prompt, a note turned into a
// prompt and a new prompt survive a quit and a restart together with the rest.
import { missingPaths } from '../restart-lib.mjs';
import { waitFor } from '../tauri-app.mjs';
import { tid, tidStart } from '../testids.mjs';
import { expectedVisible } from './library-seed.mjs';

const js = JSON.stringify;
const SHOWN_MAX = 500;
const PINNED = 'snip-21';
const CONVERTED = 'note-3';
export const NEW_PROMPT = 'Restart check prompt';

const LIST = tid('library-list');
const CARDS = `${LIST} ${tidStart('library-card-')}`;
const card = (id) => `${LIST} ${tid(`library-card-${id}`)}`;
const EDITOR = `${tid('library-panel')} ${tid('library-editor')}`;

const fail = (message) => { throw new Error(message); };
const until = (page, expression, label) => waitFor(page, expression, 15000, label);
const present = (selector) => `!!document.querySelector(${js(selector)})`;
/** The `data-*` value of the first element the selector finds (null: none). */
const data = (page, selector, key) => page.evaluate(`document.querySelector(${js(selector)})?.dataset[${js(key)}] ?? null`);
async function click(page, selector) {
  await until(page, present(selector), selector);
  await page.evaluate(`document.querySelector(${js(selector)}).click()`);
}

/** Every note and snippet of the seed is in the state unchanged, but for the repaired ids and what `edit` changed. */
function nothingLost(seed, s, phase) {
  const noteIds = new Set(seed.notes.map((n) => n.id));
  const taken = new Set(noteIds);
  const lost = [];
  for (const want of seed.notes) {
    if (phase === 'afterEdit' && want.id === CONVERTED) continue;
    const got = s.notes.find((n) => n.id === want.id);
    if (!got || missingPaths(want, got).length) lost.push(want.id);
  }
  for (const want of seed.snippets) {
    // The seed's snippet names are unique; the first holder of an id keeps it, a later one got a new id.
    const got = s.snippets.find((x) => x.name === want.name);
    const { id, ...rest } = want;
    const keeps = !taken.has(id);
    taken.add(id);
    if (!got || missingPaths(rest, got).length || (got.id === id) !== keeps) lost.push(want.name);
  }
  if (lost.length) fail(`${lost.length} items lost or changed: ${lost.slice(0, 8).join(', ')}`);
  const ids = [...s.notes, ...s.snippets].map((x) => x.id);
  if (new Set(ids).size !== ids.length) fail('an id is held twice in the state');
}

export async function check(page, phase) {
  await until(page, present(tid('library-panel')), 'library-panel');
  await until(page, present(LIST), 'library-list');
  const s = await page.evaluate('window.__mc.useStore.getState().s');
  if (s.libraryOpen !== true || s.notesOpen !== true || s.snippetsOpen !== false) {
    fail(`panel flags: ${js({ libraryOpen: s.libraryOpen, notesOpen: s.notesOpen, snippetsOpen: s.snippetsOpen })}`);
  }
  nothingLost(page.seed, s, phase);

  if (phase === 'afterEdit') {
    await until(page, present(card(PINNED)), `library-card-${PINNED}`);
    if ((await data(page, card(PINNED), 'pinned')) !== 'true') fail(`library-card-${PINNED} is not pinned`);
    const kind = await data(page, card(CONVERTED), 'kind');
    if (kind !== 'prompt') fail(`library-card-${CONVERTED} has data-kind ${js(kind)}`);
    if (!(await page.evaluate(present(`${CARDS}[aria-label=${js(NEW_PROMPT)}]`)))) fail(`no card titled ${js(NEW_PROMPT)}`);
    return;
  }

  const want = expectedVisible(page.seed, page.seed.activeProjectId);
  const total = await data(page, LIST, 'total');
  if (total !== String(want)) fail(`library-list data-total is ${total}, expected ${want}`);
  const drawn = await page.evaluate(`[...document.querySelectorAll(${js(CARDS)})].map((el) => el.dataset.testid)`);
  if (new Set(drawn).size !== drawn.length) fail('two cards share an id');
  if (drawn.length !== Math.min(want, SHOWN_MAX)) fail(`${drawn.length} cards drawn, expected ${Math.min(want, SHOWN_MAX)}`);
  const kind = await data(page, card('note-0'), 'kind');
  if (kind !== 'note') fail(`library-card-note-0 has data-kind ${js(kind)}`);
  if ((await data(page, CARDS, 'pinned')) !== 'true') fail('the first card is not a pinned one');
}

export async function edit(page) {
  // Pin a prompt: the pin is the only toggle button of a card.
  await click(page, `${card(PINNED)} button[aria-pressed]`);
  await until(page, `document.querySelector(${js(card(PINNED))})?.dataset.pinned === 'true'`, `library-card-${PINNED} pinned`);

  // Turn a note into a prompt.
  await click(page, card(CONVERTED));
  await until(page, present(`${EDITOR}[data-kind="note"]`), `library-editor of ${CONVERTED}`);
  await click(page, tid('library-convert'));
  await until(page, present(`${EDITOR}[data-kind="prompt"]`), `${CONVERTED} converted`);
  await click(page, tid('library-back'));
  await until(page, present(LIST), 'the list after the conversion');

  // A new prompt with a name typed over the default one (the seed's language is Polish).
  await click(page, tid('library-new'));
  const item = `[...document.querySelectorAll(${js(tid('context-menu-item'))})].find((el) => el.textContent.trim() === 'Nowy prompt')`;
  await until(page, `!!${item}`, 'the menu item "Nowy prompt"');
  await page.evaluate(`${item}.click()`);
  const name = `${EDITOR}[data-kind="prompt"] input[aria-label="Nazwa"]`;
  await until(page, present(name), 'the name field of the new prompt');
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(name)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${js(NEW_PROMPT)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until(page, `document.querySelector(${js(name)})?.value === ${js(NEW_PROMPT)}`, 'the typed name');
  await click(page, tid('library-back'));
  await until(page, present(`${CARDS}[aria-label=${js(NEW_PROMPT)}]`), `the card ${js(NEW_PROMPT)}`);
}
