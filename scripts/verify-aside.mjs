// A question at the side of a chat in the real app, with the four fake agents: from the plus menu and by /btw, its answer, stop
// and retry, a panel for each chat, while a turn runs, in a chat that sleeps and in the archive; and that the chat knows
// nothing of it: not its log, not its unread mark, not its place in the list, and no notification or sound.
//
//   npm run build:check
//   node scripts/verify-aside.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BESIDE, SAYS, checks, plain, same, startFour } from './chat-checks/four-agents.mjs';
import { killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const { failed, expect, check } = checks();
const root = mkdtempSync(join(tmpdir(), 'chat-aside-'));
let child;
const onChild = (c) => { child = c; };
/** The agents that can answer beside a chat. */
const ABLE = ['claude', 'codex', 'pi'];
const QUESTION = 'Po co jest wire.rs?';

async function main() {
  let app = await startFour(root, { onChild });
  let { ui, page } = app;
  const ids = Object.fromEntries(await Promise.all([...ABLE, 'opencode'].map(async (agent) => [agent, await app.begin(agent)])));
  await ui.openAgentMode();

  const panel = async () => plain(await page.evaluate(`document.querySelector(${js(tid('chat-aside'))})?.innerText ?? null`));
  const panelSays = (words, ms = 15000) => app.until(async () => (await panel())?.includes(words), `"${words}"`, ms).catch(async () => { throw new Error(`the panel says ${js(await panel())}, not ${js(words)}`); });
  const openPlus = async () => { await ui.click(tid('chat-add')); await ui.see(tid('chat-add-file'), 'the plus menu'); };
  const closePlus = async () => { await ui.press('Escape', 27); await ui.gone(tid('chat-add-file'), 'plus menu'); };
  const ask = async (question) => { await ui.fill('chat-aside-field', question); await ui.click(tid('chat-aside-send')); };
  const command = async (text) => { await ui.fill('chat-composer', ''); await ui.say(text); };
  /** Closes the panel, whatever is in it. */
  const close = async () => {
    await ui.click(tid('right-panel-back'));
    await sleep(200);
    if (await ui.has(tid('confirm-ok'))) await ui.click(tid('confirm-ok'));
    await ui.gone(tid('chat-aside'), 'panel');
  };
  /** All a chat keeps, which nothing here may change. */
  const kept = async (id) => {
    const { unread, updatedAt, title, lastMessage, context } = await app.threadOf(id);
    return js([unread, updatedAt, title, lastMessage, context, app.logOf(id)]);
  };

  const tells = await app.listen();
  const before = {};
  for (const agent of ABLE) {
    await app.show(ids[agent]);
    await app.until(async () => (await app.threadOf(ids[agent])).unread === 0, 'the chat to be read', 5000);
    before[agent] = await kept(ids[agent]);
  }
  for (const agent of ABLE) {
    await check(`${agent}: the plus menu opens the panel, the answer comes, a failed one can be asked again, a long one stopped`, async () => {
      await app.show(ids[agent]);
      await openPlus();
      await ui.click(tid('chat-add-aside'));
      await ui.see(tid('chat-aside-field'), 'the panel');
      await app.until(async () => await app.focused() === 'chat-aside-field', 'the focus in the panel', 3000);
      await page.send('Input.insertText', { text: QUESTION });
      await ui.press('Enter', 13);
      await panelSays(agent === 'claude' ? `aside after 0: ${QUESTION}` : BESIDE);
      await ask('break');
      await ui.see(tid('chat-aside-problem'), 'the failure');
      await panelSays('Nie udało się odpowiedzieć na to pytanie.');
      await ui.click(tid('chat-aside-again'));
      await ui.gone(tid('chat-aside-problem'), 'failure', 3000).catch(() => undefined);
      await ui.see(tid('chat-aside-problem'), 'the second failure');
      await ask('wait');
      await ui.see(tid('chat-aside-wait'), 'the waiting');
      await ui.click(tid('chat-aside-stop'));
      await panelSays('Zatrzymano');
      return same(await app.focused(), 'chat-aside-field');
    });
  }
  await check('each chat keeps its own panel', async () => {
    const wrong = [];
    for (const agent of ABLE) {
      await app.show(ids[agent]);
      await ui.see(tid('chat-aside'), 'its panel');
      if ((await panel()).includes('aside after 0') !== (agent === 'claude')) wrong.push(agent);
    }
    await app.show(ids.opencode);
    if (await ui.has(tid('chat-aside'))) wrong.push('opencode');
    return wrong.length === 0 || `wrong at ${wrong}`;
  });
  await check('it is whole in both themes, also in a small window', async () => {
    await app.show(ids.codex);
    const wrong = [];
    for (const [theme, size] of [['dark', [1280, 800]], ['light', [1280, 800]], ['light', [800, 500]]]) {
      await app.theme(theme);
      await page.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
      await sleep(400);
      const isWhole = await page.evaluate(`[${js(tid('chat-aside-field'))}, ${js(tid('chat-aside-send'))}].every((what) => { const r = document.querySelector(what)?.getBoundingClientRect(); return r && r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })`);
      if (!isWhole) wrong.push(`${theme} ${size}`);
      console.log(`     ${await ui.shot(`aside-${theme}-${size[0]}`, size)}`);
    }
    await page.send('Emulation.clearDeviceMetricsOverride');
    await app.theme('dark');
    return wrong.length === 0 || wrong.join(', ');
  });
  for (const agent of ABLE) await check(`${agent}: the chat knows nothing of it`, async () => (await kept(ids[agent])) === before[agent] || 'something of the chat has changed');
  const told = await tells();
  expect(told.told === 0 && told.sounds === 0, `none of the answers is told, by a notification or a sound (${js(told)})`);

  await check('closing it asks first; "no" keeps it, "yes" forgets it', async () => {
    await app.show(ids.claude);
    await ui.click(tid('right-panel-back'));
    await ui.see(tid('confirm-cancel'), 'the question');
    if (!(await ui.text(tid('dialog-confirm'))).includes('Zamknąć pytanie poboczne?')) return 'another question';
    await ui.click(tid('confirm-cancel'));
    await ui.gone(tid('dialog-confirm'), 'question');
    if (!(await panel())?.includes(QUESTION)) return 'the panel is gone';
    await ui.click(tid('right-panel-back'));
    await ui.see(tid('confirm-ok'), 'the question');
    await ui.click(tid('confirm-ok'));
    await ui.gone(tid('chat-aside'), 'panel');
    await app.until(async () => await app.focused() === 'chat-composer', 'the focus in the field of the chat', 3000);
    await command('/btw');
    await ui.see(tid('chat-aside-field'), 'an empty panel');
    if ((await panel()).includes(QUESTION)) return 'the old pairs are back';
    // An empty one needs no question.
    await ui.click(tid('right-panel-back'));
    await ui.gone(tid('chat-aside'), 'empty panel', 3000);
    return true;
  });
  for (const agent of ABLE) {
    await check(`${agent}: /btw while a turn runs is answered, and the turn goes on`, async () => {
      const id = ids[agent];
      await app.show(id);
      if (await ui.has(tid('chat-aside'))) await close();
      await command(SAYS.long);
      await app.until(async () => (await app.threadOf(id)).status === 'working', 'the turn');
      await command(`/btw ${QUESTION}`);
      await panelSays(agent === 'claude' ? QUESTION : BESIDE);
      await ui.gone(tid('chat-aside-wait'), 'waiting');
      if ((await app.threadOf(id)).status !== 'working') return 'the turn is over: too late to tell';
      await app.idle(id);
      const events = app.eventsOf(id);
      if (js(events).includes(QUESTION)) return 'the question is in the log of the chat';
      return same(events.findLast((e) => e.type === 'turnEnded').status, { status: 'completed' });
    });
  }
  await check('opencode has no such row, and /btw there is a message like any other', async () => {
    await app.show(ids.opencode);
    await openPlus();
    if (await ui.has(tid('chat-add-aside'))) return 'it has the row';
    await closePlus();
    await command(`/btw ${QUESTION}`);
    await app.until(() => app.eventsOf(ids.opencode).some((e) => e.type === 'userMessage' && e.text === `/btw ${QUESTION}`), 'the message');
    return !(await ui.has(tid('chat-aside'))) || 'a panel opened';
  });
  await check('before the first answer there is nothing to ask about', async () => {
    await ui.newFrom('chat-builtin-codex');
    await ui.see(tid('chat-welcome'), 'the empty chat');
    await ui.say(SAYS.thinks);
    const id = await ui.shown();
    await app.until(async () => (await app.threadOf(id)).status === 'working', 'the turn');
    await command('/btw');
    const said = plain((await app.toasts()).join());
    // The app asks before it quits while an agent works.
    await page.evaluate(`window.mc.chat.interrupt(${js(id)})`);
    await app.idle(id);
    return same([said.includes('Najpierw poczekaj na pierwszą odpowiedź agenta.'), await ui.has(tid('chat-aside'))], [true, false]);
  });
  await check('archiving a chat closes its panel, and nothing can be asked there', async () => {
    await app.show(ids.pi);
    await ui.see(tid('chat-aside'), 'the panel of Pi');
    await page.evaluate(`window.mc.chat.archive(${js(ids.pi)}, true)`);
    await ui.gone(tid('chat-aside'), 'panel of an archived chat');
    const answer = await page.evaluate(`window.mc.chat.askAside(${js(ids.pi)}, ${js(QUESTION)})`);
    await page.evaluate(`window.mc.chat.archive(${js(ids.pi)}, false)`);
    return same([answer.ok, answer.code], [false, 'refused']);
  });

  // ── after a restart: all of them sleep ──
  await app.quit();
  app = await startFour(root, { isFirst: false, onChild });
  ({ ui, page } = app);
  await ui.openAgentMode();
  for (const agent of ABLE) {
    await check(`${agent}: a chat that sleeps wakes up for the question, and shows as before`, async () => {
      const id = ids[agent];
      await app.show(id);
      await waitFor(page, `document.querySelector(${js(tid('chat-list'))})?.innerText.includes('wire.rs')`, 10000, 'the messages');
      const was = await app.threadOf(id);
      const log = app.logOf(id);
      if (was.status !== 'stopped') return `it is ${was.status}`;
      if (await ui.has(tid('chat-aside'))) return 'the panel is still there';
      await command(`/btw ${QUESTION}`);
      await panelSays(agent === 'claude' ? `: ${QUESTION}` : BESIDE, 20000);
      const now = await app.threadOf(id);
      if (now.unread !== was.unread || now.updatedAt !== was.updatedAt) return 'the chat counts as new';
      return !app.logOf(id).slice(log.length).includes(QUESTION) || 'the question is in the log of the chat';
    });
  }
  await app.quit();
}

try {
  await main();
} catch (error) {
  expect(false, error.stack);
} finally {
  if (child?.exitCode === null) await killTree(child);
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(failed.length === 0 ? 'the question at the side of a chat works' : `${failed.length} checks failed`);
process.exit(failed.length === 0 ? 0 : 1);
