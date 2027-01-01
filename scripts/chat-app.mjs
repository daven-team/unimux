// The app with the fake provider CLIs, for the scripts that check the chat in the real app: the check build
// on a scratch data dir and home with one empty project. `chat` drives `window.mc.chat` (verify-chat-backend.mjs,
// perf-chat.mjs), `ui` what the user sees (verify-chat.mjs, perf-chat.mjs). Everything the page's `chat` port brings is kept
// in `window.__chatBatches` as `{ at, seq, threads }` (`at` in ms of the page).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { standInClis } from './app-env.mjs';
import { NO_LIMITS, seedClaudeLogin, seedState, seedTrust } from './chat-seed.mjs';
import { fakeProvidersDir } from './fake-providers.mjs';
import { ensureShots } from './real-app.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const SCENARIOS = resolve(import.meta.dirname, '../src-tauri/crates/unimux-fakeagents/scenarios/fake-claude');

/**
 * Makes the folders and the saved state in `scratch`; `agentMode` and `settings`: what differs from the defaults. Without
 * `trusted` the user is asked about the project first. The home has a login of Claude: a message of somebody who is signed out
 * waits for the sign-in.
 */
export function seedChatApp(scratch, { agentMode = {}, settings = {}, trusted = true } = {}) {
  const dataDir = join(scratch, 'data');
  const project = join(scratch, 'project');
  mkdirSync(project, { recursive: true });
  const { projectId } = seedState(dataDir, { projectPath: project, settings: { ...settings, agentMode } });
  if (trusted) seedTrust(dataDir, project);
  seedClaudeLogin(join(scratch, 'home'));
  return { scratch, dataDir, project, projectId };
}

/**
 * The scenario `name` of the fake Claude at `rate` words a second, as a file for `UNIMUX_FAKE_SCENARIO_FILE`, and the text of
 * its answer.
 */
export function pacedScenario(dir, name, rate) {
  const { steps, ...turn } = JSON.parse(readFileSync(join(SCENARIOS, `${name}.jsonl`), 'utf8'));
  const file = join(dir, `${name}-${rate}.jsonl`);
  writeFileSync(file, `${js({ ...turn, steps: [{ rate }, ...steps.filter((step) => !step.rate)] })}\n`);
  return { file, text: steps.flatMap((step) => step.text ?? []).join('') };
}

/**
 * Makes Claude's session `id` one that can be resumed. `startChatApp` takes CLAUDE_CONFIG_DIR away, so fake-claude saves no
 * transcript, and Claude is not asked to resume a session without the file of it.
 */
export function saveClaudeSession(scratch, id) {
  const transcripts = join(scratch, 'home', '.claude', 'projects', 'chat-check');
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(join(transcripts, `${id}.jsonl`), '{}\n');
}

/** Runs before the page's own scripts: the port arrives once per page load. */
const KEEP_BATCHES = `(() => {
  // The page keeps the first 250 loads only, and every call to the host is one of them: a script that looks for a file needs them all.
  performance.setResourceTimingBufferSize(100000);
  window.__chatBatches = [];
  window.addEventListener('message', (e) => {
    const port = e.source === window && e.data === 'mc:chat-port' && e.ports[0];
    if (!port) return;
    port.addEventListener('message', (m) => window.__chatBatches.push({ at: performance.now(), ...m.data }));
    port.start();
    window.__chatPort = true;
  });
})()`;

/**
 * Starts the app on `seed` and waits until its page can chat; `port` is the one of its DevTools; `onChild` gets the process before
 * anything can fail; `desktop`: an `OwnDesktop` for its windows; `binary`: another build than the one to check.
 */
export async function startChatApp(seed, { env = {}, onChild = () => {}, desktop = null, binary } = {}) {
  const fakes = await fakeProvidersDir();
  const port = await freePort();
  const child = launchApp({
    dataDir: seed.dataDir, scratch: seed.scratch, port, offscreen: !desktop, ownDesktop: desktop?.spawn, binary,
    // The pages offer a provider only when its CLI is installed; a script with a PATH of its own brings one.
    extraEnv: { MC_FAKE_PROVIDERS: fakes, ...NO_LIMITS, CLAUDE_CONFIG_DIR: null, ...(env.PATH === undefined && standInClis(seed.scratch)), ...env },
  });
  onChild(child);
  const page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: KEEP_BATCHES });
  // A reload before the first page is there loads about:blank.
  await waitFor(page, `document.readyState === 'complete' && !!window.mc`, 60000, 'the first page of the app');
  // The page of before may be ready as well, and goes a moment later: it is not the one to wait for.
  await page.evaluate('window.__before = true');
  await page.send('Page.reload');
  await waitFor(page, '!window.__before && window.__chatPort === true && window.__mc?.useStore?.getState?.().ready === true', 60000, 'the chat port of the page');
  return { child, port, page, chat: chatOf(page, seed.projectId), ui: uiOf(page) };
}

/** `window.mc.chat` from here. `call` throws the error of an answer that is not `ok`. */
function chatOf(page, projectId) {
  const call = async (method, ...args) => {
    const answer = await page.evaluate(`window.mc.chat.${method}(...${js(args)})`);
    if (answer?.ok === false) throw new Error(`chat.${method}: ${js(answer)}`);
    return answer;
  };
  return {
    call,
    /** A new thread of `provider`, shown in this window: only the shown thread streams its text. */
    async thread(provider, { visible = true } = {}) {
      const { thread } = await call('start', { projectId, provider, permission: 'ask' });
      if (visible) await call('visible', thread.id);
      return thread.id;
    },
    send: (thread, text, mode = 'queue') => call('send', thread, { text, attachments: [] }, mode),
    /** Where the batches are now: events are looked for from here on. */
    mark: () => page.evaluate('window.__chatBatches.length'),
    /** The events of `thread` since `mark`, once `ready(events)` (a function that runs in the page) is true. */
    async until(thread, mark, ready, label, timeoutMs = 30000) {
      const events = `window.__chatBatches.slice(${mark}).flatMap((b) => b.threads).filter((t) => t.threadId === ${js(thread)}).flatMap((t) => t.events)`;
      return waitFor(page, `(() => { const events = ${events}; return (${ready})(events) ? events : null; })()`, timeoutMs, label);
    },
  };
}

/** The chat as the user works with it: clicks, keys and text on the page, and the model behind the messages (`threadModel.ts`). */
export function uiOf(page) {
  const has = (selector) => `!!document.querySelector(${js(selector)})`;
  const ui = {
    see: (selector, label, timeoutMs = 15000) => waitFor(page, has(selector), timeoutMs, label),
    gone: (selector, label, timeoutMs = 15000) => waitFor(page, `!${has(selector)}`, timeoutMs, `no ${label}`),
    has: (selector) => page.evaluate(has(selector)),
    text: (selector) => page.evaluate(`document.querySelector(${js(selector)})?.textContent ?? null`),
    click: (selector) => page.evaluate(`(() => {
      const el = document.querySelector(${js(selector)});
      if (!el) throw new Error('nothing to click at ' + ${js(selector)});
      if (el.disabled) throw new Error('disabled: ' + ${js(selector)});
      el.click();
      return true;
    })()`),
    /** Writes a picture of the window for a look by hand; `size` holds only while it is taken. */
    async shot(name, size = null) {
      if (size) await page.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
      await sleep(400);
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const file = join(ensureShots(), `${name}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      if (size) await page.send('Emulation.clearDeviceMetricsOverride');
      return file;
    },
    async press(key, windowsVirtualKeyCode) {
      const params = { key, code: key, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode };
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
    },
    /** Sets a field as typing does: React reads the value on `input`. The test id may be on the box around it. */
    async fill(id, value) {
      const found = `[...document.querySelectorAll(${js(`${tid(id)}, ${tid(id)} input`)})].find((el) => el.matches('input, textarea'))`;
      await waitFor(page, `!!${found}`, 10000, `the field ${id}`);
      await page.evaluate(`(() => {
        const el = ${found};
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
    },
    /** Chooses an option of a list. */
    async choose(id, value) {
      await ui.click(tid(id));
      await ui.see(tid(`select-option-${value}`), `the option ${value}`);
      await ui.click(tid(`select-option-${value}`));
      await ui.gone(tid(`select-option-${value}`), `list of ${id}`);
    },
    /** Opens a page of the rail from its "..." menu; `testId` is on the page. */
    async openPage(id, testId) {
      await ui.see(tid('rail-more'), 'the rail', 60000);
      await ui.click(tid('rail-more'));
      await ui.see(tid(`rail-more-${id}`), `the page ${id} under "..."`);
      // A click on the row of the page in front would close it; the "..." tile closes the menu.
      const isCurrent = await page.evaluate(`document.querySelector(${js(tid(`rail-more-${id}`))}).getAttribute('aria-current') === 'true'`);
      await ui.click(tid(isCurrent ? 'rail-more' : `rail-more-${id}`));
      await ui.see(tid(testId), `the page ${id}`);
    },

    /** Goes to Agent mode, if it is not in front, and waits for the list of agents. */
    async openAgentMode() {
      const toAgent = tid('mode-switch-agent');
      await ui.see(toAgent, 'the mode switch', 60000);
      if (!(await page.evaluate(`document.querySelector(${js(toAgent)}).getAttribute('aria-checked') === 'true'`))) await ui.click(toAgent);
      await ui.see(tid('agent-main'), 'the Agent workspace', 30000);
      await ui.see(tid('list-new'), 'the list of agents', 30000);
    },
    /** Shows a thread of an agent from the list: it has a row of its own while it needs the user or has news, the quiet ones stand behind "Wątki (n)",
     *  and the row of the agent opens its main chat. */
    async openThread(thread, agent = 'builtin-claude') {
      const own = tid(`thread-item-${thread}`);
      await ui.see(`${own}, ${tid(`agent-item-${agent}`)}`, 'the agent in the list');
      if (!(await ui.has(own))) {
        await ui.click(tid(`agent-item-${agent}`));
        await sleep(300);
        // Only the agent in front has the line of its quiet threads.
        const isMain = await page.evaluate(`document.querySelector('[data-testid="chat-view"]')?.dataset.threadId === ${js(thread)}`);
        if (!isMain && !(await ui.has(own)) && await ui.has(tid('thread-older-toggle'))) await ui.click(tid('thread-older-toggle'));
      }
      if (await ui.has(own)) await ui.click(own);
      await ui.shown(thread);
    },
    /** Chooses an agent under "+" on top of the list; `agent` is the end of the test id. */
    async newFrom(agent = 'chat-builtin-claude') {
      await ui.see(`${tidStart('agent-item-')}, ${tid('no-agents-yet')}`, 'the agents in the list, or that there are none');
      await ui.click(tid('list-new'));
      await ui.see(tid(`list-new-${agent}`), `${agent} under "+"`);
      await ui.click(tid(`list-new-${agent}`));
    },
    /** Waits until the chat shows `thread` (without one: any thread), and gives the id of the thread. */
    shown: (thread = null, timeoutMs = 15000) => waitFor(page, `(() => {
      const id = document.querySelector('[data-testid="chat-view"]')?.dataset.threadId;
      return id && (${js(thread)} ?? id) === id ? id : null;
    })()`, timeoutMs, 'the thread in the chat'),
    /** Starts a new thread of Claude with its first message, and gives its id. */
    async newThread(text) {
      await ui.newFrom();
      await ui.gone('[data-testid="chat-view"][data-thread-id]', 'chat of the thread before');
      await ui.say(text);
      return ui.shown();
    },

    /** Opens the context menu of what is there. */
    openMenu: (selector) => page.evaluate(`(() => {
      const el = document.querySelector(${js(selector)});
      const { left, top } = el.getBoundingClientRect();
      return el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 10, clientY: top + 10 })), true;
    })()`),
    /** Types into the composer. */
    async write(text) {
      const composer = js(tid('chat-composer'));
      await ui.see(tid('chat-composer'), 'the composer');
      await page.evaluate(`(document.querySelector(${composer}).focus(), true)`);
      await page.send('Input.insertText', { text });
      await waitFor(page, `document.querySelector(${composer})?.value === ${js(text)}`, 5000, 'the text in the composer');
    },
    async say(text) {
      await ui.write(text);
      await ui.click(tid('chat-send'));
    },
    /** A message that waits until the agent, which works now, is done. */
    async sayLater(text) {
      await ui.write(text);
      await ui.click(tid('chat-add'));
      await ui.see(tid('chat-send-later'), 'the message can wait');
      await ui.click(tid('chat-send-later'));
    },
    /** Waits until a request of the agent other than `after` is on screen, and gives its id once its buttons take a click. */
    async request(after = null) {
      const id = await waitFor(page, `[...document.querySelectorAll(${js(`.chat-pending__card:not([hidden]) > ${tidStart('approval-card-')}`)})]
        .map((card) => card.dataset.testid.slice('approval-card-'.length)).find((id) => id !== ${js(after)})`, 30000, 'a request of the agent');
      // A card that only just came up takes none for half a second (TWICE_MS in RequestCard.tsx).
      await sleep(600);
      return id;
    },

    /**
     * What the window holds of `thread`: `{ entries, queue, working }`, once `ready(model, arg)` is true. `ready` runs in the
     * page: it sees nothing of the script but `arg`.
     */
    model: (thread, label, ready, arg = null, timeoutMs = 30000) => waitFor(page, `(() => {
      const { order, entries, queue, working } = window.__mc.chatWire.store(${js(thread)}).get();
      const model = { entries: order.map((key) => entries.get(key)), queue, working };
      return (${ready})(model, ${js(arg)}) ? model : null;
    })()`, timeoutMs, label),
    /** The model once `count` turns of the thread are over. */
    turns: (thread, count) => ui.model(thread, `the end of turn ${count}`,
      (m, n) => !m.working && m.entries.filter((e) => e.kind === 'turnEnd').length >= n, count),
  };
  return ui;
}
