// The voice in the real app (Windows) with stand-ins for the models: the first download, dictation, an answer read aloud, a spoken conversation on hold
// and on continuous mode, where its bar stands on every page, the settings and the small chat. The engine hears one text in every
// speech and says a tone, the microphone is a tone of this script, and the app is mute. No model, no network, no microphone.
//
//   npm run build:check
//   node scripts/verify-voice.mjs
//
// With the real models as well (voice-real.mjs), also without an app and still without a sound: how an answer is spoken and how
// Polish is heard. UNIMUX_VOICE_MODELS is the folder of the models as unimux has it; a file is added to it.
// UNIMUX_VOICE_PROGRAM: `unimux-voice`, else the one beside the check build with voice. UNIMUX_VOICE_CLIPS: a folder with
// everyday sentences and their `items.json`. `--real`: only this.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { seedChatApp, startChatApp, uiOf } from './chat-app.mjs';
import { SHOTS, appBinary, bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { checkRealVoice } from './voice-real.mjs';

const js = JSON.stringify;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const same = (is, wanted, what) => expect(js(is) === js(wanted), js(is) === js(wanted) ? what : `${what}: ${js(is)} instead of ${js(wanted)}`);
const root = mkdtempSync(join(tmpdir(), 'voice-'));
const SAID = 'Zapytaj o port 8080';
let child;

/** The fake Claude: an answer in sentences, a command to allow, and a long answer. */
function scenario() {
  const end = { end: { usage: { input_tokens: 1, output_tokens: 1 }, costUsd: 0 } };
  const file = join(root, 'talk.jsonl');
  const turns = [
    { phase: 'turn', n: 2, steps: [
      { toolUse: { name: 'Bash', input: { command: 'rm -rf build', description: 'Delete the build folder' } } },
      { mcp: { tool: 'approval' }, branch: '/behavior', cases: { allow: [{ text: 'Folder został usunięty.' }], deny: [{ text: 'Folder zostaje na miejscu.' }] } }, end,
    ] },
    { phase: 'turn', n: '*', steps: [{ rate: 40 }, { chunks: 10, text: 'Port jest wolny. Drugie zdanie jest dłuższe, żeby było co czytać.' }, end] },
  ];
  writeFileSync(file, `${turns.map((turn) => js(turn)).join('\n')}\n`);
  return file;
}

/** A silent WAV file: with it the app is mute and asks for no microphone. */
function silence() {
  const data = Buffer.alloc(16_000 * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  const file = join(root, 'silence.wav');
  writeFileSync(file, Buffer.concat([head, data]));
  return file;
}

/** In place of the microphone a tone that `__speak(ms)` turns on, and a list of what the voice was asked. */
const PROBE = `(() => {
  window.__errors = [];
  addEventListener('error', (e) => __errors.push(e.message));
  addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason?.stack ?? e.reason)));
  window.__asked = [];
  const voice = window.mc.voice;
  for (const name of ['prepare', 'open', 'hear', 'say', 'hush', 'close']) {
    const ask = voice[name].bind(voice);
    voice[name] = (...args) => { __asked.push(name === 'say' ? 'say ' + args[1].text : name); return ask(...args); };
  }
  const outs = new Set();
  let context;
  navigator.mediaDevices.getUserMedia = async () => {
    context ??= new AudioContext({ sampleRate: 48000 });
    await context.resume();
    const out = context.createMediaStreamDestination();
    outs.add(out);
    return out.stream;
  };
  window.__speak = (ms) => new Promise((done) => {
    const tone = context.createOscillator();
    for (const out of outs) tone.connect(out);
    tone.onended = done;
    tone.start();
    tone.stop(context.currentTime + ms / 1000);
  });
  return true;
})()`;

/** The voice of a page: what stands there, and how to speak. */
function voiceOf(page) {
  const see = (id) => `document.querySelector(${js(tid(id))})`;
  const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
  const click = async (id) => {
    // A second click of two does nothing on a button that means something else now (TWICE_MS in twice.ts).
    if (['voice-dictate', 'voice-insert', 'voice-talk'].includes(id)) await sleep(600);
    await uiOf(page).click(tid(id));
  };
  const voice = {
    until, click,
    field: () => page.evaluate(`${see('chat-composer')}?.value ?? null`),
    text: (id) => page.evaluate(`${see(id)}?.innerText.replace(/\\s+/g, ' ').trim() ?? null`),
    users: () => page.evaluate(`[...document.querySelectorAll(${js(tid('chat-user'))})].map((el) => el.innerText.trim())`),
    asked: () => page.evaluate('window.__asked.splice(0)'),
    speak: (ms = 700) => page.evaluate(`window.__speak(${ms})`),
    dictation: (state, ms) => until(`(${see('voice-dictation')}?.dataset.state ?? null) === ${js(state)}`, `dictation: ${state}`, ms),
    talk: (state, ms) => until(`(${see('voice-bar')}?.dataset.state ?? null) === ${js(state)}`, `conversation: ${state}`, ms),
    /** Speaks into the field, and ends with this button. */
    async dictate(ends = 'voice-insert') {
      await click('voice-dictate');
      await voice.dictation('recording');
      await voice.speak();
      if (!ends) return;
      await click(ends);
      await voice.dictation(null);
    },
    async hold(isDown) {
      const [x, y] = await page.evaluate(`(() => { const r = ${see('voice-hold')}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      await page.send('Input.dispatchMouseEvent', { type: isDown ? 'mousePressed' : 'mouseReleased', x, y, button: 'left', buttons: isDown ? 1 : 0, clickCount: 1 });
    },
    async say() {
      await voice.hold(true);
      await until(`${see('voice-state')}?.textContent === 'Mów'`, 'the microphone is on');
      await voice.speak();
      await voice.hold(false);
    },
  };
  return voice;
}

async function dictation({ page, ui }, voice) {
  const field = () => page.evaluate(`(() => { const { top, height } = document.querySelector(${js(tid('chat-add'))}).parentElement.parentElement.getBoundingClientRect(); return [top, height]; })()`);
  await ui.see(tid('chat-starter-0'), 'the first steps');
  await sleep(500);
  const before = await field();
  await voice.click('voice-dictate');
  await ui.see(tid('voice-load'), 'the line of the download');
  expect(/Głos działa na tym komputerze/.test(await voice.text('voice-hint')), 'the first use says that nothing leaves the computer');
  same(await field(), before, 'and its line moves the field by nothing');
  await voice.until(`/\\d+\\s*%/.test(document.querySelector(${js(tid('voice-load'))})?.innerText)`, 'how much is loaded');
  await voice.click('voice-load-cancel');
  await ui.gone(tid('voice-load'), 'line of the download');
  await ui.see(tid('voice-dictate'), 'the microphone button again');
  same([await voice.text('voice-problem'), await voice.field()], [null, ''], 'a cancelled download leaves no message');
  await voice.asked();

  await voice.dictate();
  same(await voice.field(), SAID, 'the second time it loads, listens and writes the words into the field');
  await page.evaluate(`document.querySelector(${js(tid('chat-composer'))}).setSelectionRange(0, 0)`);
  await voice.dictate();
  same(await voice.field(), `${SAID} ${SAID}`, 'words at the start of a text keep their distance from it');
  await ui.fill('chat-composer', '');
  await voice.click('voice-dictate');
  await voice.dictation('recording');
  await voice.click('voice-insert');
  await voice.dictation(null);
  expect(/Nie usłyszałem słów/.test(await voice.text('voice-hint')), 'silence says that no words were heard');
  await voice.dictate(null);
  await ui.press('Escape', 27);
  await voice.dictation(null);
  same(await voice.field(), '', 'Esc drops what was said');
  const count = (await voice.users()).length;
  await voice.dictate('chat-send');
  await voice.until(`document.querySelectorAll(${js(tid('chat-user'))}).length === ${count + 1}`, 'the message');
  same([(await voice.users()).at(-1), await voice.field()], [SAID, ''], '"Send" ends the dictation and sends the words');
  await ui.turns(await ui.shown(), 1);
}

async function troubles({ page, ui }, voice) {
  // The stand-in never fails, so the answer of the backend is replaced here.
  const answer = (fault, more = {}) => page.evaluate(`(() => {
    const { voice } = window.mc;
    window.__prepare ??= voice.prepare;
    voice.prepare = async () => (${js({ ok: false, fault, ...more })});
    return true;
  })()`);
  for (const [fault, words, more] of [['network', /internet|połącz|pobra/i], ['disk', /miejsc/i, { missingBytes: 5e8 }], ['damaged', /uszkodz/i]]) {
    await answer(fault, more);
    await voice.click('voice-dictate');
    await ui.see(tid('voice-problem'), `the message of ${fault}`);
    const text = await voice.text('voice-problem');
    expect(words.test(text) && await ui.has(tid('voice-retry')), `${fault}: ${text}`);
  }
  await page.evaluate('(window.mc.voice.prepare = window.__prepare, true)');
  await voice.click('voice-retry');
  await voice.dictation('recording');
  expect(!await ui.has(tid('voice-problem')), '"Try again" goes on when the fault is over');
  await voice.click('voice-cancel');
  await voice.dictation(null);
}

async function places({ page, ui }, voice, threads) {
  await voice.asked();
  await voice.dictate(null);
  await ui.openThread(threads[1]);
  await voice.until(`window.__asked.includes('close')`, 'the end of the dictation');
  same(await voice.field(), '', 'whoever goes to another chat ends the dictation');
  await ui.openThread(threads[0]);
  await voice.until(`document.querySelector(${js(tid('chat-composer'))})?.value === ${js(SAID)}`, 'the words in the first chat');
  expect(true, 'and finds the words in the chat where they were said');
  await ui.fill('chat-composer', '');

  await voice.dictate(null);
  await bridgeCall(page.evaluate, 'close');
  await voice.dictation(null);
  same(await voice.field(), SAID, 'a window that goes to the background closes the microphone and keeps the words');
  expect(/okno było ukryte/.test(await voice.text('voice-hint')), 'and says why it ended');
  await bridgeCall(page.evaluate, 'background', { choose: 'tray-open' });
  await ui.fill('chat-composer', '');
}

async function firstSteps({ ui }, voice) {
  const start = async () => {
    await ui.newFrom();
    await ui.gone('[data-testid="chat-view"][data-thread-id]', 'chat of the thread before');
    await ui.see(tid('chat-starter-0'), 'the first steps');
  };
  await start();
  await voice.dictate();
  same(await voice.field(), SAID, 'dictation works in a new, empty chat');
  await ui.fill('chat-composer', '');
  await voice.dictate(null);
  await voice.click('chat-starter-0');
  await voice.until(`document.querySelector(${js(tid('chat-composer'))}).value !== ''`, 'the first step in the field');
  const step = await voice.field();
  await voice.speak();
  await voice.click('voice-insert');
  await voice.dictation(null);
  const both = await voice.field();
  expect(both.includes(step.replace(/^[^\n]*\n+/, '')) && both.split(SAID).length === 2, `a first step pressed while dictating goes into the field, beside the words: ${both}`);
  await ui.fill('chat-composer', '');

  await start();
  await voice.asked();
  await voice.click('voice-talk');
  await voice.talk('ready');
  await voice.click('chat-starter-0');
  await ui.shown();
  await voice.talk('speaking');
  expect((await voice.asked()).some((what) => what.startsWith('say Port jest wolny.')), 'a first step pressed in a conversation goes out and its answer is read');
  await voice.click('voice-end');
  await voice.talk(null);
}

/** An answer read aloud from its menu: the first use of the voice that speaks, the bar, the mark at the message and the ways out. */
async function reading({ page, ui }, voice) {
  const row = await page.evaluate(`[...document.querySelectorAll('[data-row-kind="assistant"]')].at(-1).dataset.testid.slice('chat-row-'.length)`);
  const read = async () => {
    await ui.click(tid(`chat-row-menu-${row}`));
    await ui.see(tid(`chat-row-read-${row}`), '"Read aloud" in the menu');
    await ui.click(tid(`chat-row-read-${row}`));
  };
  const words = `document.querySelector(${js(tid('read-line'))})?.textContent ?? ''`;
  const ended = async (what) => {
    await ui.gone(tid('read-bar'), 'bar of the reading');
    await voice.until(`window.__asked.includes('close')`, 'the end of the session');
    expect(!await ui.has(tid(`chat-row-reading-${row}`)), what);
    await voice.asked();
  };
  await voice.asked();
  await read();
  await ui.see(tid('voice-load'), 'the line of the download');
  expect(/Tekst nigdzie nie trafia/.test(await voice.text('voice-hint')), 'the first reading loads its voice and says that the text stays here');
  await voice.until(`${words}.startsWith('Port jest wolny')`, 'the first words', 30000);
  const asked = await voice.asked();
  expect(asked.some((what) => what.startsWith('say Port jest wolny.')) && !asked.includes('hear'), 'an answer is read from its menu, and nothing listens');
  expect(await ui.has(tid(`chat-row-reading-${row}`)), 'and its message has a mark');
  await ui.shot('verify-voice-read', [1400, 880]);
  await ui.press('Escape', 27);
  await ended('Esc stops it');

  await read();
  await ui.see(tid(`chat-row-read-stop-${row}`), 'the stop at the message');
  await page.evaluate(`document.querySelector(${js(tid(`chat-row-read-stop-${row}`))}).focus()`);
  await ui.click(tid(`chat-row-read-stop-${row}`));
  await ended('so does the button at the message');
  same(await page.evaluate('document.activeElement?.dataset.testid ?? null'), 'chat-composer', 'which leaves the focus in the field');

  await read();
  await ui.see(tid('read-bar'), 'the bar');
  await ended('and a short answer ends by itself');

  await read();
  await ui.see(tid('read-bar'), 'the bar');
  await voice.click('voice-dictate');
  await voice.dictation('recording');
  expect(!await ui.has(tid('read-bar')), 'whoever starts to dictate is not spoken over');
  await voice.click('voice-cancel');
  await voice.dictation(null);
  await voice.asked();
}

async function conversation({ page, ui }, voice) {
  const thread = await ui.shown();
  await voice.asked();
  await voice.click('voice-talk');
  await voice.talk('ready');
  await voice.say();
  await voice.until(`window.__mc.chatWire.store(${js(thread)}).get().order.length > 0 && [...document.querySelectorAll(${js(tid('chat-user'))})].at(-1)?.innerText.trim() === ${js(SAID)}`, 'the spoken message');
  expect(true, 'what was said while the button was held is sent');
  const request = await ui.request();
  await voice.talk('needsYou');
  expect((await voice.asked()).some((what) => /^say Agent prosi o zgodę/.test(what)), 'a permission is said and waits on the screen');
  await ui.click(`${tid(`approval-card-${request}`)} [aria-keyshortcuts="Enter"]`);
  await voice.talk('speaking');
  await voice.talk('ready');
  expect((await voice.asked()).some((what) => what.startsWith('say Folder został usunięty')), 'the answer after it is read');

  await voice.say();
  await voice.talk('speaking');
  await voice.click('voice-stop');
  await voice.until(`document.querySelector(${js(tid('voice-bar'))})?.dataset.state !== 'speaking'`, 'the end of the reading');
  expect((await voice.asked()).includes('hush'), '"Stop" ends the reading');
  await ui.turns(thread, 3);

  await voice.click('voice-mode-button-free');
  await voice.talk('ready');
  const before = (await voice.users()).length;
  await voice.speak(1000);
  await voice.talk('speaking');
  same((await voice.users()).length, before + 1, 'on continuous mode a pause sends');
  await voice.speak(1000);
  await voice.until(`document.querySelectorAll(${js(tid('chat-user'))}).length === ${before + 2}`, 'the second message');
  expect(true, 'and speaking over the reading ends it');
  await voice.click('voice-mute');
  await voice.talk('ready', 30000);
  await voice.speak(1000);
  await sleep(1500);
  same((await voice.users()).length, before + 2, 'a muted microphone hears nothing');
  await voice.asked();
  await voice.click('voice-end');
  await voice.talk(null);
  expect((await voice.asked()).includes('close'), 'the end closes the session');
}

/** What the bar of the conversation lies on, where it is, and whether it is the one of before. */
const BAR = `(() => {
  const bar = document.querySelector(${js(tid('voice-bar'))});
  const box = bar.getBoundingClientRect();
  const chat = document.querySelector(${js(tid('chat-view'))})?.getBoundingClientRect();
  const isInChat = bar.dataset.place === 'chat';
  /** What of a control its page shows. */
  const shown = (el) => {
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (let up = el.parentElement; up; up = up.parentElement) {
      if (getComputedStyle(up).overflow === 'visible') continue;
      const r = up.getBoundingClientRect();
      [left, top, right, bottom] = [Math.max(left, r.left), Math.max(top, r.top), Math.min(right, r.right), Math.min(bottom, r.bottom)];
    }
    return { left, top, right, bottom };
  };
  const covered = [...document.querySelectorAll('button, input, textarea, a[href], [role="tab"], ${tid('status-answer')} > *, ${tid('toast')}, ${tid('workspace-content')}')]
    // The messages pass below the bar of their chat.
    .filter((el) => !(isInChat && el.closest('${tid('chat-list')}, ${tid('chat-blank')}')) && !bar.contains(el) && !el.contains(bar) && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }))
    .filter((el) => {
      const r = shown(el);
      return r.right > r.left && r.bottom > r.top && r.left < box.right - 1 && r.right > box.left + 1 && r.top < box.bottom - 1 && r.bottom > box.top + 1;
    }).map((el) => el.dataset.testid ?? el.className);
  return {
    covered, isSame: (window.__bar ??= bar) === bar,
    isInChat: isInChat && box.top - chat.top < 80 && Math.abs(box.left + box.right - chat.left - chat.right) < 2 && box.width <= Math.min(600, chat.width) + 1,
    isAtFoot: bar.dataset.place === 'foot' && Math.abs(box.left + box.right - innerWidth) < 2 && box.bottom <= innerHeight && innerHeight - box.bottom < 12,
    isWhole: bar.scrollWidth <= bar.clientWidth && box.left >= 0 && box.right <= innerWidth,
  };
})()`;

async function pages({ page, ui }, voice) {
  const setUi = (part) => page.evaluate(`(window.__mc.useStore.getState().setUi(${js(part)}), true)`);
  const size = async ([width, height]) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
  };
  const focused = () => page.evaluate('document.activeElement?.dataset.testid ?? null');
  const PAGES = {
    chat: async () => { await setUi({ railView: null, settingsActive: false }); },
    dashboard: async () => { await setUi({ railView: 'dashboard' }); },
    automations: async () => { await ui.click(tid('rail-tile-workflows')); await ui.see(tid('automations-page'), 'the automations'); },
    settings: async () => { await setUi({ settingsActive: true }); await ui.see(tid('settings-close'), 'the settings'); },
    CLI: async () => { await setUi({ settingsActive: false, railView: null }); await ui.click(tid('mode-switch-cli')); await ui.see(tid('cell-menu-chat-cell'), 'a cell of the grid'); },
  };
  await ui.fill('chat-composer', '');
  await voice.click('voice-talk');
  await voice.talk('ready');
  await voice.click('voice-mode-button-hold');
  await ui.see(tid('voice-hold'), 'the button to hold');
  await voice.talk('ready');
  await voice.asked();
  expect(await page.evaluate(`document.querySelector(${js(tid('voice-stop'))}).getAttribute('aria-disabled') === 'true'`), 'nothing to stop: the button that stops says so');
  for (const [name, open] of Object.entries(PAGES)) {
    await open();
    for (const at of [[1400, 880], [800, 500]]) {
      await size(at);
      await bridgeCall(page.evaluate, 'appNotice', { text: `Komunikat na stronie: ${name}, ${at[0]} px` });
      await ui.see(tid('toast'), 'a toast');
      await sleep(300);
      const { covered, isSame, isInChat, isAtFoot, isWhole } = await page.evaluate(BAR);
      same([isInChat, isAtFoot, isWhole, isSame, covered], [name === 'chat', name !== 'chat', true, true, []], `${name}, ${at[0]} px: the bar stands ${name === 'chat' ? 'at the top' : 'at the foot'} and lies on nothing`);
    }
  }
  await voice.click('voice-chat');
  await voice.until(`${BAR}.isInChat`, 'the chat behind the name');
  expect(true, 'its name leads from CLI mode to the chat');
  await size([1400, 880]);

  // Held with the mouse from page to page, and let go beside the bar.
  const before = (await voice.users()).length;
  await page.evaluate(`document.querySelector(${js(tid('voice-hold'))}).focus()`);
  await voice.hold(true);
  await voice.until(`document.querySelector(${js(tid('voice-state'))})?.textContent === 'Mów'`, 'the microphone is on');
  for (const name of ['dashboard', 'settings', 'chat', 'dashboard']) {
    await PAGES[name]();
    await sleep(300);
    same([await focused(), await voice.text('voice-state')], ['voice-hold', 'Mów'], `${name}: the button is still held and has the focus`);
  }
  await voice.speak();
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 300, button: 'left', buttons: 0, clickCount: 1 });
  await voice.until(`window.__asked.includes('hear')`, 'the end of the speech');
  await PAGES.chat();
  await voice.until(`document.querySelectorAll(${js(tid('chat-user'))}).length === ${before + 1}`, 'the message');
  await voice.talk('ready', 30000);
  same((await voice.asked()).filter((what) => what === 'open' || what === 'close'), [], 'and the conversation never began again');
  await voice.click('voice-end');
  await voice.talk(null);

  // The widest pill: what is wrong and the way out, in every language of the app and in the smallest window.
  const speakIn = (language) => page.evaluate(`(window.__mc.useStore.getState().update((st) => ({ ...st, settings: { ...st.settings, language: ${js(language)} } })), true)`);
  await voice.click('voice-talk');
  await voice.talk('ready');
  await page.evaluate(`(window.__mic = navigator.mediaDevices.getUserMedia, navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')), true)`);
  await size([800, 500]);
  await PAGES.dashboard();
  await ui.see(tid('voice-chat'), 'the pill');
  await voice.hold(true);
  await voice.talk('stopped');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 300, button: 'left', buttons: 0, clickCount: 1 });
  await voice.click('status-version');
  await voice.until(`document.querySelector(${js(tid('status-answer'))}).innerText.trim() !== ''`, 'the answer about updates');
  for (const language of ['en', 'de', 'es', 'fr', 'pt', 'pl']) {
    await speakIn(language);
    await sleep(600);
    const { covered, isAtFoot, isWhole } = await page.evaluate(BAR);
    const isRead = await page.evaluate(`(() => { const { scrollHeight, clientHeight } = document.querySelector(${js(tid('voice-notice'))}); const label = document.querySelector(${js(`${tid('voice-settings')} .ui-button__label`)}); return scrollHeight <= clientHeight && label.scrollWidth <= label.clientWidth; })()`);
    same([isAtFoot, isWhole, isRead, covered], [true, true, true, []], `${language}, 800 px: what is wrong is read whole and lies on nothing`);
  }
  await speakIn('de');
  await size([640, 400]);
  const { covered, isAtFoot, isWhole } = await page.evaluate(BAR);
  same([isAtFoot, isWhole, covered], [true, true, []], 'and in that window at 125% the pill is narrower and still lies on nothing');
  await speakIn('pl');
  await page.evaluate('(navigator.mediaDevices.getUserMedia = window.__mic, true)');
  await voice.click('voice-end');
  await voice.talk(null);
  await PAGES.chat();
  await page.send('Emulation.clearDeviceMetricsOverride');
}

async function settings({ page, ui }, voice) {
  const saved = () => page.evaluate('window.__mc.useStore.getState().s.settings.voice ?? {}');
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ settingsActive: true, settingsSection: { section: 'voice', seq: 1 } }), true)`);
  await ui.see(tid('voice-model-supertonic-3'), 'the settings of the voice');
  const state = (id) => page.evaluate(`document.querySelector(${js(tid(`voice-model-${id}`))})?.dataset.state`);
  same([await state('quick'), await state('parakeet-ultra'), await state('supertonic-3')], ['ready', 'absent', 'ready'], 'the settings show which models are there');
  await voice.click('voice-fetch-parakeet-ultra');
  await ui.see(tid('voice-stop-parakeet-ultra'), 'the way to stop it');
  await voice.click('voice-stop-parakeet-ultra');
  await ui.see(tid('voice-fetch-parakeet-ultra'), 'the way to load it again');
  await voice.click('voice-fetch-parakeet-ultra');
  await ui.see(tid('voice-remove-parakeet-ultra'), 'the loaded model');
  expect(true, 'a model can be loaded, stopped and loaded again');
  await voice.click('voice-remove-parakeet-ultra');
  await ui.see(tid('confirm-ok'), 'the question');
  await voice.click('confirm-ok');
  await ui.see(tid('voice-fetch-parakeet-ultra'), 'the removed model');
  expect(true, 'and removed after a question');
  await voice.click('voice-sample-m1');
  await voice.until(`document.querySelector(${js(tid('voice-sample-m1'))}).innerText.trim() === 'Przestań czytać'`, 'the sample');
  await voice.until(`document.querySelector(${js(tid('voice-sample-m1'))}).innerText.trim() === 'Odsłuchaj'`, 'the end of the sample');
  expect(true, 'a voice can be heard');
  await voice.click('voice-speaker-m1');
  const pick = (id, at) => page.evaluate(`document.querySelectorAll(${js(`${tid(id)} button`)})[${at}].click()`);
  await pick('settings-speed', 0);
  await pick('settings-talk-mode', 0);
  await ui.see(tid('settings-talk-key'), 'the key to speak');
  await ui.choose('settings-talk-key', 'Ctrl+Shift+F9');
  await pick('settings-talk-mode', 1);
  await ui.see(tid('settings-pause'), 'the silence that sends');
  await pick('settings-pause', 2);
  await sleep(200);
  same(await saved(), { language: 'pl', mode: 'free', speaker: 'm1', speed: 0.75, talkKey: 'Ctrl+Shift+F9', pauseMs: 2000 }, 'every row is kept');
  await ui.shot('verify-voice-settings', [1400, 880]);
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ settingsActive: false }), true)`);
}

async function smallChat({ page, port }, thread) {
  const desk = () => bridgeCall(page.evaluate, 'desk', { look: true });
  for (const end = Date.now() + 30000; !(await desk()).dock?.visible && Date.now() < end;) await sleep(200);
  await page.evaluate(`window.mc.desk.openAttention(${js({ kind: 'thread', threadId: thread })}).then(() => 0)`);
  let found;
  for (const end = Date.now() + 15000; !found && Date.now() < end; await sleep(50)) found = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.url.includes('desk-chat.html'));
  const small = await connectPage(port, { match: found?.id, timeoutMs: 5000 });
  const ui = uiOf(small);
  await ui.see(tid('voice-dictate'), 'the microphone in the small chat');
  await small.evaluate(PROBE);
  const voice = voiceOf(small);
  expect(!await ui.has(tid('voice-talk')), 'the small chat dictates and holds no conversation');
  await voice.dictate();
  same(await voice.field(), SAID, 'dictation works in the small chat');
  await ui.fill('chat-composer', '');
  await voice.dictate(null);
  await small.evaluate('window.mc.desk.closeChat().then(() => 0)');
  await voice.dictation(null);
  same(await voice.field(), SAID, 'closing it closes the microphone and keeps the words');
  same(await small.evaluate('window.__errors'), [], 'no error in the page of the small chat');
}

async function main() {
  const seed = seedChatApp(root, { settings: { language: 'pl', voice: { language: 'pl' }, agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  // Closing the window hides it.
  writeFileSync(join(seed.dataDir, 'desk.json'), js({ version: 1, background: true }));
  const app = await startChatApp(seed, { env: { MC_FAKE_VOICE: SAID, MC_FAKE_MIC: silence(), MC_DESK: '1', UNIMUX_FAKE_SCENARIO_FILE: scenario() }, onChild: (c) => { child = c; } });
  const { page, ui } = app;
  await page.evaluate(PROBE);
  const voice = voiceOf(page);
  const threads = [];
  for (let i = 0; i < 2; i++) threads.push((await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask' })).thread.id);
  await ui.openThread(threads[0]);

  const parts = { dictation, troubles, places: (...args) => places(...args, threads), reading, conversation, pages, firstSteps, settings, smallChat: () => smallChat(app, threads[0]) };
  for (const [name, part] of Object.entries(parts)) {
    const from = Date.now();
    await part(app, voice);
    console.log(`     ${name}: ${((Date.now() - from) / 1000).toFixed(1)} s`);
  }
  same(await page.evaluate('window.__errors'), [], 'no error in the page');
  const log = readFileSync(join(seed.dataDir, 'crash.log'), 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) |renderer|refused/.test(line));
  expect(log.length === 0, `nothing in crash.log (${log.slice(0, 3).join(' | ')})`);
}

/** The parts with the real models, where they are. */
async function realVoice() {
  const { UNIMUX_VOICE_MODELS: models, UNIMUX_VOICE_CLIPS: clips } = process.env;
  if (!models) return void console.log('     the real models are not checked: UNIMUX_VOICE_MODELS is not set');
  const program = process.env.UNIMUX_VOICE_PROGRAM ?? join(dirname(appBinary()), 'unimux-voice.exe');
  expect(existsSync(program), `the program of the voice: ${program}`);
  await checkRealVoice({ program, models, clips, into: SHOTS, expect });
}

try {
  ensureShots();
  if (!process.argv.includes('--real')) await main();
  await realVoice();
} catch (error) {
  console.log(`FAIL ${error.stack}`);
  problems.push(error.message);
} finally {
  if (child) await killTree(child);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
console.log(problems.length ? `verify-voice: ${problems.length} failed` : 'verify-voice: ok');
process.exit(problems.length ? 1 : 0);
