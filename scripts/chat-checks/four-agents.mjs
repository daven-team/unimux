// One chat with each kind of agent (the fake Claude, Codex, Pi and OpenCode) in the real app, for the scripts that check what
// the four do alike: verify-context.mjs and verify-aside.mjs. The end of a message says what the fakes do next (`SAYS`).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedChatApp, startChatApp, uiOf } from '../chat-app.mjs';
import { seedCodexLogin } from '../chat-seed.mjs';
import { killAppTreeAndWait, mainControl, quitApp } from '../real-app.mjs';
import { sleep, waitFor } from '../tauri-app.mjs';
import { tid, tidStart } from '../testids.mjs';

const js = JSON.stringify;
export const AGENTS = ['claude', 'codex', 'pi', 'opencode'];
export const ANSWER = 'Plik wire.rs rozsyła zdarzenia do okien.';
export const BESIDE = 'Każde okno dostaje swoje.';
export const REASON = 'The model is overloaded.';
/** What a message ends with, and what the fakes do then: a summary that lasts, fails or goes well, a turn that takes a while, and one that says nothing for long. */
export const SAYS = { slow: 'skracaj wolno', fails: 'nie skracaj', well: 'skracaj dobrze', long: 'pracuj długo', thinks: 'zastanów się' };
/** How long a slow summary takes: longer than all that is looked at meanwhile. */
const SLOW_MS = 5000;

const steps = (() => {
  // How each of the four counts: all of them end far from empty.
  const usage = { input_tokens: 160_000, output_tokens: 2000, input: 84_000, output: 1000, used: 120_000, size: 200_000, costUsd: 0.01 };
  const chat = [{ prompt: 'ends', cases: {
    [SAYS.slow]: [{ compactMs: SLOW_MS }, { compactFails: null }],
    [SAYS.fails]: [{ compactMs: 0 }, { compactFails: REASON }],
    [SAYS.well]: [{ compactMs: 0 }, { compactFails: null }],
    [SAYS.long]: [{ rate: 30 }, { text: 'Czytam kolejne pliki. '.repeat(60) }],
    [SAYS.thinks]: [{ sleepMs: 60_000 }],
  } }, { text: ANSWER }, { end: { usage } }];
  // The questions at the side of Codex and Pi run in a process or a thread of their own. The fake Claude answers its own.
  const beside = (error) => [{ prompt: 'ends', cases: { wait: [{ sleepMs: 60_000 }], break: [{ end: { error } }], '*': [{ text: BESIDE }, { end: {} }] } }];
  const orBeside = (flag, error, absent) => [{ flag, cases: { present: beside(error), absent } }];
  return orBeside('thread/fork', { message: REASON }, orBeside('--no-session', REASON, chat));
})();

/** `check(what, look)`: a line for each; `look` gives true, or what is wrong. */
export function checks() {
  const failed = [];
  const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed.push(what); };
  const check = async (what, look) => {
    const said = await look().catch((error) => error.message);
    expect(said === true, said === true ? what : `${what}: ${typeof said === 'string' ? said : js(said)}`);
  };
  return { failed, expect, check };
}

/** A text of the page without its spaces that do not break. */
export const plain = (text) => text?.replaceAll('\u00a0', ' ') ?? null;

/** The same as `wanted`, or what it is instead: for `check`. */
export const same = (is, wanted) => js(is) === js(wanted) || `${js(is)} instead of ${js(wanted)}`;

/** The app on `scratch`, which a second start finds as the first one left it. `onChild` gets the process before anything can fail. */
export async function startFour(scratch, { isFirst = true, env = {}, onChild = () => {} } = {}) {
  const home = join(scratch, 'home');
  const scenario = join(scratch, 'scenario.jsonl');
  let seed = { scratch, dataDir: join(scratch, 'data'), projectId: 'chat' };
  if (isFirst) {
    const providers = Object.fromEntries(AGENTS.map((id) => [id, { enabled: true }]));
    seed = seedChatApp(scratch, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent', providers } });
    seedCodexLogin(home);
    mkdirSync(join(home, 'pi'), { recursive: true });
    copyFileSync(join(home, '.claude.json'), join(home, '.claude', '.claude.json'));
    writeFileSync(scenario, `${js({ phase: 'turn', n: '*', steps })}\n`);
  }
  // With folders of their own the fakes keep their sessions, so that a sleeping chat wakes up.
  const own = { UNIMUX_FAKE_SCENARIO_FILE: scenario, UNIMUX_FAKE_ACP_COMMANDS: 'compact', PI_CODING_AGENT_DIR: join(home, 'pi'), CLAUDE_CONFIG_DIR: join(home, '.claude') };
  let child;
  const app = await startChatApp(seed, { env: { ...own, ...env }, onChild: (c) => { child = c; onChild(c); } });
  const { page } = app;
  // The window is off the screen and has no focus; a chat counts as read only in one that has it.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return { ...app, ...helpersOf(page, seed), quit: async () => { await quitApp({ child, evaluate: page.evaluate }); await killAppTreeAndWait(child); } };
}

function helpersOf(page, seed) {
  const ui = uiOf(page);
  const field = `document.querySelector(${js(tid('chat-composer'))})`;
  const threadOf = async (id) => (await page.evaluate('window.mc.chat.list({ includeArchived: true })')).find((t) => t.id === id);
  /** The saved log of a chat, and its events. */
  const logOf = (id) => {
    try { return readFileSync(join(seed.dataDir, 'chat', 'threads', `${id}.jsonl`), 'utf8'); } catch { return ''; }
  };
  const eventsOf = (id) => logOf(id).split('\n').slice(0, -1).map((line) => JSON.parse(line).event);
  const until = async (look, label, ms = 15000) => {
    for (const end = Date.now() + ms; ;) {
      const found = await look();
      if (found) return found;
      if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
      await sleep(50);
    }
  };
  const idle = (id, ms = 30000) => until(async () => { const t = await threadOf(id); return ['idle', 'stopped'].includes(t?.status) && t; }, `the end of the work in ${id}`, ms);
  const say = async (id, text) => {
    const answer = await page.evaluate(`window.mc.chat.send(${js(id)}, { text: ${js(text)}, attachments: [] }, 'queue')`);
    if (!answer.ok) throw new Error(js(answer));
    await until(async () => (await threadOf(id)).status !== 'idle', 'the start of the turn', 5000).catch(() => undefined);
    return idle(id);
  };
  return {
    seed, ui, threadOf, logOf, eventsOf, until, idle, say,
    /** A chat with `provider` that has its first answer. */
    async begin(provider, text = 'Co robi wire.rs?') {
      const { ok, thread, ...why } = await page.evaluate(`window.mc.chat.start(${js({ projectId: seed.projectId, place: 'main', provider, permission: 'ask', initialMessage: { text, attachments: [] } })})`);
      if (!ok) throw new Error(`${provider}: ${js(why)}`);
      await until(async () => (await threadOf(thread.id))?.context, `the numbers of ${provider}`, 60000);
      await idle(thread.id);
      return thread.id;
    },
    show: async (id) => { await ui.openThread(id, `builtin-${(await threadOf(id)).provider}`); await ui.see(tid('chat-composer'), 'the field'); },
    field: () => page.evaluate(`${field}?.value ?? null`),
    /** The test id of what has the focus. */
    focused: () => page.evaluate(`document.activeElement?.closest('[data-testid]')?.dataset.testid ?? null`),
    /** The last thing the chat says. */
    lastWords: async () => plain(await page.evaluate(`document.querySelector(${js(tid('chat-list'))})?.innerText.trim().split('\\n').at(-1) ?? null`)),
    toasts: () => page.evaluate(`[...document.querySelectorAll(${js(tidStart('toast'))})].map((el) => el.innerText)`),
    async theme(theme) {
      await page.evaluate(`(window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, theme: ${js(theme)} } } })), true)`);
      await sleep(300);
    },
    /** Counts the notifications and the notes of the sounds from here on; the app is mute (cli-guard.mjs). */
    async listen() {
      const main = await mainControl({ evaluate: page.evaluate });
      await page.evaluate(`(() => {
        window.__sounds = 0;
        const note = BaseAudioContext.prototype.createOscillator;
        BaseAudioContext.prototype.createOscillator = function () { window.__sounds += 1; return note.call(this); };
        window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, alerts: { ...s.settings.alerts, enabled: true, quietHours: { ...s.settings.alerts.quietHours, enabled: false } } } }));
        return true;
      })()`);
      await main.record(['notify']);
      // What was to be told before.
      await sleep(1500);
      await main.recorded('notify');
      await page.evaluate('(window.__sounds = 0, true)');
      return async () => {
        // Notifications wait a second for others.
        await sleep(1500);
        const told = (await main.recorded('notify')).length;
        return { told, sounds: await page.evaluate('((n) => (window.__sounds = 0, n))(window.__sounds)') };
      };
    },
  };
}
