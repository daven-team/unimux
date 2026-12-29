// Restart check of the Library (scripts/verify-restart-existing-data.mjs, LB-2.6): the 300 notes and 200 snippets of the
// 1.2.8 seed (library-seed.mjs) load into one list with unique ids and nothing lost; a pinned prompt, a note turned into a
// prompt, a note written on and renamed and a new prompt survive a quit and a restart together with the rest, and after the
// restart that note is written on and saved once more.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { missingPaths } from '../restart-lib.mjs';
import { sleep, waitFor } from '../tauri-app.mjs';
import { tid, tidStart } from '../testids.mjs';
import { expectedVisible } from './library-seed.mjs';

const js = JSON.stringify;
const SHOWN_MAX = 500;
const PINNED = 'snip-21';
const CONVERTED = 'note-3';
/** The note written on: its new name, and what is typed into its text before the restart and after it. */
const EDITED = 'note-5';
const NEW_NAME = 'Notatka po zmianie';
const TYPED = 'Dopisane przed startem. ';
const TYPED_AGAIN = 'Dopisane po starcie. ';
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

/** `EDITED` holds its new name, each of `typed` once and otherwise all it had in the seed (else: what is wrong with it). */
function wrongEdit(seed, notes, typed) {
  const want = seed.notes.find((n) => n.id === EDITED);
  const got = notes?.find((n) => n.id === EDITED);
  if (!got) return 'it is gone';
  let text = got.text;
  for (const part of typed) {
    if (text.split(part).length !== 2) return `${js(part)} is not once in ${js(got.text)}`;
    text = text.replace(part, '');
  }
  if (text !== want.text) return `its old text changed: ${js(got.text)}`;
  if (got.name !== NEW_NAME) return `its name is ${js(got.name)}`;
  if (!(got.updatedAt > want.updatedAt)) return 'its time of change is the old one';
  const { text: _text, name: _name, updatedAt: _updatedAt, ...rest } = want;
  const missing = missingPaths(rest, got);
  return missing.length ? `it lost ${missing.join(', ')}` : null;
}
/** The edit reaches state.json by itself, while the app runs. */
async function savedEdit(page, typed) {
  let wrong = null;
  for (const end = Date.now() + 15000; Date.now() < end; await sleep(200)) {
    try { wrong = wrongEdit(page.seed, JSON.parse(readFileSync(join(page.dataDir, 'state.json'), 'utf8')).notes, typed); } catch (error) { wrong = String(error); }
    if (!wrong) return;
  }
  fail(`${EDITED} in state.json: ${wrong}`);
}
/** Opens `EDITED` from its card and types into its text with the keyboard. */
async function typeIntoNote(page, text) {
  await click(page, card(EDITED));
  await until(page, present(`${EDITOR}[data-kind="note"]`), `library-editor of ${EDITED}`);
  await click(page, tid('note-mode-edit'));
  const field = `${EDITOR} .cm-content`;
  await until(page, present(field), `the text field of ${EDITED}`);
  await page.evaluate(`document.querySelector(${js(field)}).focus()`);
  await until(page, `document.activeElement === document.querySelector(${js(field)})`, `the focus in the text of ${EDITED}`);
  await page.send('Input.insertText', { text });
  await until(page, `document.querySelector(${js(field)}).textContent.includes(${js(text.trim())})`, `the typed text in ${EDITED}`);
}
/** Sets a text field as typing would. */
async function fill(page, selector, value) {
  await until(page, present(selector), selector);
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${js(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until(page, `document.querySelector(${js(selector)})?.value === ${js(value)}`, `${js(value)} in ${selector}`);
}

/** Every note and snippet of the seed is in the state unchanged, but for the repaired ids and what `edit` changed. */
function nothingLost(seed, s, phase) {
  const noteIds = new Set(seed.notes.map((n) => n.id));
  const taken = new Set(noteIds);
  const lost = [];
  for (const want of seed.notes) {
    if (phase === 'afterEdit' && (want.id === CONVERTED || want.id === EDITED)) continue;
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
    const converted = s.snippets.find((x) => x.id === CONVERTED);
    if (converted?.text !== page.seed.notes.find((n) => n.id === CONVERTED).text) fail(`${CONVERTED} lost its text as a prompt: ${js(converted)}`);
    if (!(await page.evaluate(present(`${CARDS}[aria-label=${js(NEW_PROMPT)}]`)))) fail(`no card titled ${js(NEW_PROMPT)}`);

    // The note written on before the restart is whole, shows its text, and is written on and saved again.
    const wrong = wrongEdit(page.seed, s.notes, [TYPED]);
    if (wrong) fail(`${EDITED} after the restart: ${wrong}`);
    await until(page, present(`${card(EDITED)}[aria-label=${js(NEW_NAME)}]`), `library-card-${EDITED} with its new name`);
    await typeIntoNote(page, TYPED_AGAIN);
    if (!(await page.evaluate(`document.querySelector(${js(`${EDITOR} .cm-content`)}).textContent.includes(${js(TYPED.trim())})`))) fail(`the editor of ${EDITED} does not show what was typed before the restart`);
    await savedEdit(page, [TYPED, TYPED_AGAIN]);
    await click(page, tid('library-back'));
    await until(page, present(LIST), 'the list after the second edit');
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

  // Turn a note into a prompt: an action of the menu "..." of its editor.
  await click(page, card(CONVERTED));
  await until(page, present(`${EDITOR}[data-kind="note"]`), `library-editor of ${CONVERTED}`);
  await click(page, `${EDITOR} ${tid('library-more')}`);
  await click(page, tid('library-convert'));
  await until(page, present(`${EDITOR}[data-kind="prompt"]`), `${CONVERTED} converted`);
  await click(page, tid('library-back'));
  await until(page, present(LIST), 'the list after the conversion');

  // Write on a note of 1.2.8 and rename it.
  await typeIntoNote(page, TYPED);
  await fill(page, `${EDITOR}[data-kind="note"] input[aria-label="Nazwa notatki"]`, NEW_NAME);
  await savedEdit(page, [TYPED]);
  await click(page, tid('library-back'));
  await until(page, present(`${card(EDITED)}[aria-label=${js(NEW_NAME)}]`), `library-card-${EDITED} with its new name`);

  // A new prompt with a name typed over the default one (the seed's language is Polish).
  await click(page, tid('library-new'));
  const item = `[...document.querySelectorAll(${js(tid('context-menu-item'))})].find((el) => el.textContent.trim() === 'Prompt')`;
  await until(page, `!!${item}`, 'the menu item "Prompt"');
  await page.evaluate(`${item}.click()`);
  await fill(page, `${EDITOR}[data-kind="prompt"] input[aria-label="Nazwa"]`, NEW_PROMPT);
  await click(page, tid('library-back'));
  await until(page, present(`${CARDS}[aria-label=${js(NEW_PROMPT)}]`), `the card ${js(NEW_PROMPT)}`);
}
