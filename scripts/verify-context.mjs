// How full a chat is, summing it up and starting a new one, in the real app with the four fake agents: the ring and its card,
// "Kompaktuj" and /compact however they end, a chat that sleeps after a restart, "Zacznij od nowa" and the small chat.
//
//   npm run build:check
//   node scripts/verify-context.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uiOf } from './chat-app.mjs';
import { AGENTS, REASON, SAYS, checks, plain, same, startFour } from './chat-checks/four-agents.mjs';
import { bridgeCall } from './real-app.mjs';
import { connectPage, killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const { failed, expect, check } = checks();
const root = mkdtempSync(join(tmpdir(), 'chat-context-'));
let child;
const onChild = (c) => { child = c; };

/** What the ring and the card say of each once it has answered. Only Claude tells where it makes room by itself. */
const FULL = {
  claude: [81, '162 tys. z 200 tys. tokenów', 84], codex: [60, '162 tys. z 272 tys. tokenów', null],
  pi: [85, '85 tys. z 100 tys. tokenów', null], opencode: [60, '120 tys. z 200 tys. tokenów', null],
};
/** What the chat says after a summary, and the ring. */
const SHORTER = { claude: ['162 tys. -> 18 tys.', 9], codex: ['162 tys. -> 500', 0], pi: ['85 tys. -> 900', 1], opencode: ['120 tys. -> 50', 0] };
const shorter = (agent) => `Skompaktowano rozmowę: ${SHORTER[agent][0]} tokenów`;
const COMPACT = tid('chat-context-compact');

const ringOf = (ui, page) => page.evaluate(`document.querySelector(${js(tid('chat-context'))})?.getAttribute('aria-label') ?? null`);
const ring = (n) => `Kontekst, zapełniono ${n}%`;

async function main() {
  let app = await startFour(root, { onChild });
  let { ui, page } = app;
  const ids = Object.fromEntries(await Promise.all(AGENTS.map(async (agent) => [agent, await app.begin(agent)])));
  await ui.openAgentMode();
  const openCard = async () => {
    await ui.see(tid('chat-context'), 'the ring');
    await ui.click(tid('chat-context'));
    await ui.see(tid('chat-context-card'), 'the card');
    // It is hidden while it is measured.
    await waitFor(page, `document.querySelector(${js(tid('chat-context-card'))}).contains(document.activeElement)`, 3000, 'the focus in the card');
  };
  const closeCard = async () => { await ui.press('Escape', 27); await ui.gone(tid('chat-context-card'), 'card'); };
  const command = async (text) => { await ui.fill('chat-composer', ''); await ui.say(text); };
  const says = (words, ms = 15000) => app.until(async () => (await app.lastWords())?.startsWith(words), `"${words}"`, ms).catch(async () => { throw new Error(`the chat ends with ${js(await app.lastWords())}, not ${js(words)}`); });
  const ringIs = (n) => app.until(async () => await ringOf(ui, page) === ring(n), 'the ring', 5000).then(() => true, async () => `${await ringOf(ui, page)} instead of ${ring(n)}`);

  for (const agent of AGENTS) {
    await check(`${agent}: the ring and its card tell the numbers of the agent${agent === 'claude' ? ' and where it makes room by itself' : ', and no point where it makes room'}`, async () => {
      const [percent, numbers, point] = FULL[agent];
      await app.show(ids[agent]);
      const isRight = await ringIs(percent);
      if (isRight !== true) return isRight;
      await openCard();
      const text = plain(await ui.text(tid('chat-context-card')));
      const wanted = `KontekstZapełniono ${percent}%${numbers}${point === null ? '' : `Kontekst jest kompaktowany automatycznie przy ${point}%.`}KompaktujZacznij od nowa`;
      if (text !== wanted) return same(text, wanted);
      if (await app.focused() !== 'chat-context-compact') return `the focus is at ${await app.focused()}`;
      // The mark on the bar stands at the same place.
      const marks = await page.evaluate(`[...document.querySelector(${js(`${tid('chat-context-card')} [role="meter"]`)}).children].map((el) => el.style.left).filter(Boolean)`);
      if (js(marks) !== js(point === null ? [] : [`${point}%`])) return `marks at ${js(marks)}`;
      await closeCard();
      return same(await app.focused(), 'chat-context');
    });
  }
  await check('the card is whole and on the window in both themes, also in a small one', async () => {
    await app.show(ids.claude);
    const wrong = [];
    for (const [theme, size] of [['dark', [1280, 800]], ['light', [1280, 800]], ['light', [800, 500]]]) {
      await app.theme(theme);
      await page.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      await openCard();
      const isWhole = await page.evaluate(`(() => { const r = document.querySelector(${js(tid('chat-context-card'))}).getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.height > 100; })()`);
      if (!isWhole) wrong.push(`${theme} ${size}`);
      console.log(`     ${await ui.shot(`context-card-${theme}-${size[0]}`)}`);
      await closeCard();
    }
    await page.send('Emulation.clearDeviceMetricsOverride');
    await app.theme('dark');
    return wrong.length === 0 || wrong.join(', ');
  });

  // The user looks at another chat, so a finished turn would be told.
  const tells = await app.listen();
  await app.show(ids.claude);
  await app.say(ids.codex, 'Jeszcze raz?');
  const usual = await tells();
  expect(usual.told === 1 && usual.sounds > 0, `the end of a turn is told, with its sound (${js(usual)})`);
  const before = await app.threadOf(ids.codex);
  const quiet = await page.evaluate(`window.mc.chat.compact(${js(ids.codex)})`);
  await app.until(() => app.eventsOf(ids.codex).some((e) => e.key === 'chat.compacted'), 'the summary of Codex');
  await app.idle(ids.codex);
  const [after, silent] = [await app.threadOf(ids.codex), await tells()];
  expect(quiet.ok && silent.told === 0 && silent.sounds === 0 && after.unread === before.unread && after.updatedAt === before.updatedAt,
    `a summary is told to nobody, marks nothing as unread and moves no row (${js(silent)}, ${before.unread} -> ${after.unread})`);
  // Read on, so that Codex is as full as the others.
  await app.say(ids.codex, 'I jeszcze?');

  for (const agent of AGENTS) {
    const id = ids[agent];
    await check(`${agent}: "${agent === 'claude' ? 'Kompaktuj' : '/compact'}" sums up, and the log has the notice alone`, async () => {
      await app.show(id);
      const size = app.eventsOf(id).length;
      if (agent === 'claude') { await openCard(); await ui.click(COMPACT); } else await command('/compact');
      await says(shorter(agent));
      const isRight = await ringIs(SHORTER[agent][1]);
      if (isRight !== true) return isRight;
      if (await app.field() !== '' || await app.focused() !== 'chat-composer') return `the field has ${js(await app.field())}, the focus is at ${await app.focused()}`;
      return same(app.eventsOf(id).slice(size).map((e) => e.key ?? e.type).filter((k) => !['turnStarted', 'turnEnded'].includes(k)), ['chat.compacted']);
    });
  }
  await check('claude: a second one says that there is nothing to do', async () => {
    await app.show(ids.claude);
    await command('/compact');
    await says('Nie ma jeszcze czego kompaktować.');
    return ringIs(9);
  });
  for (const agent of AGENTS) {
    await check(`${agent}: one that fails gives the reason, and the chat goes on`, async () => {
      await app.show(ids[agent]);
      await app.say(ids[agent], SAYS.fails);
      await command('/compact');
      await says(agent === 'opencode' ? 'Odpowiedź agenta na prośbę o skompaktowanie rozmowy:' : 'Nie udało się skompaktować rozmowy:');
      const words = await app.lastWords();
      if (!words.includes(REASON.slice(0, -1))) return words;
      const isRight = await ringIs(FULL[agent][0]);
      if (isRight !== true) return isRight;
      return same((await app.say(ids[agent], SAYS.slow)).status, 'idle');
    });
  }
  // The message of each waits for its summary while the next agent is looked at.
  const waiting = [];
  for (const agent of AGENTS) {
    const id = ids[agent];
    await check(`${agent}: a long one is seen, keeps a second one off and can be stopped`, async () => {
      await app.show(id);
      const size = app.eventsOf(id).length;
      await command('/compact');
      await ui.see(tid('chat-live'), 'the line of the work', 5000);
      await ui.see(tid('chat-stop'), 'the button that stops it', 5000);
      await ui.click(tid('chat-context'));
      await ui.see(COMPACT, 'the row of the card');
      if (!(await page.evaluate(`document.querySelector(${js(COMPACT)}).disabled`))) return 'a second one could be started';
      await closeCard();
      await ui.click(tid('chat-stop'));
      await app.idle(id);
      const told = app.eventsOf(id).slice(size).filter((e) => e.type === 'notice');
      if (told.length > 0) return `it is told as ${js(told)}`;
      // Pi goes on with a summary when it is told to stop, so its process ends with it, and the next one has to hear it again.
      if (agent === 'pi') await app.say(id, SAYS.slow);
      await command('/compact');
      await app.until(async () => (await app.threadOf(id)).status === 'working', 'the next one', 8000);
      await ui.say('Dziękuję');
      waiting.push([agent, size]);
      // A click on "stop" right after one that sent counts as the second of a double click.
      await sleep(600);
      return true;
    });
  }
  for (const [agent, size] of waiting) {
    await check(`${agent}: a message that came meanwhile goes out after the summary`, async () => {
      const kinds = () => app.eventsOf(ids[agent]).slice(size).map((e) => e.key ?? (e.text === 'Dziękuję' ? 'message' : null)).filter(Boolean);
      await app.until(() => kinds().includes('message'), 'the message').catch(() => undefined);
      await app.idle(ids[agent]);
      return same(kinds(), ['chat.compacted', 'message']);
    });
    await app.say(ids[agent], SAYS.well);
  }

  await check('"Zacznij od nowa" of the card asks first; "no" keeps the chat and its text, "yes" puts it away and opens an empty one', async () => {
    await app.show(ids.claude);
    await ui.fill('chat-composer', 'niewysłany');
    for (const answer of ['confirm-cancel', 'confirm-ok']) {
      await openCard();
      await ui.click(tid('chat-context-new'));
      await ui.see(tid(answer), 'the question');
      const asked = await ui.text(tid('dialog-confirm'));
      if (!asked?.includes('Zacząć główny czat od nowa?')) return `it asks ${js(asked)}`;
      await ui.click(tid(answer));
      await ui.gone(tid('dialog-confirm'), 'question');
      if (answer === 'confirm-cancel' && await app.field() !== 'niewysłany') return `the field has ${js(await app.field())}`;
    }
    await ui.see(tid('chat-welcome'), 'the empty chat');
    if (await ui.has(tid('chat-context'))) return 'an empty chat has a ring';
    await app.until(async () => await app.focused() === 'chat-composer', 'the focus in the field', 3000);
    // Out of the archive it is a thread, with its text.
    if (!(await app.threadOf(ids.claude)).archived) return 'the old main chat is still open';
    await page.evaluate(`window.mc.chat.archive(${js(ids.claude)}, false)`);
    await app.show(ids.claude);
    return same(await app.field(), 'niewysłany');
  });
  await check('"Nowy wątek" of the plus menu, /new and /clear ask nothing in a thread', async () => {
    await ui.fill('chat-composer', '');
    await ui.click(tid('chat-add'));
    await ui.see(tid('chat-add-new'), 'the row');
    await ui.click(tid('chat-add-new'));
    await ui.see(tid('chat-welcome'), 'the empty chat');
    for (const text of ['/new', '/clear']) {
      await app.show(ids.claude);
      await command(text);
      await ui.see(tid('chat-welcome'), `the empty chat after ${text}`);
      if (await ui.has(tid('dialog-confirm'))) return `${text} asks`;
    }
    await ui.say('Nowa rozmowa');
    const id = await ui.shown();
    await app.idle(id);
    return id !== ids.claude && !(await app.threadOf(ids.claude)).archived || 'the message went to the old chat';
  });
  await check('an archived chat keeps its ring and cannot be summed up', async () => {
    await page.evaluate(`window.mc.chat.archive(${js(ids.pi)}, true)`);
    const answer = await page.evaluate(`window.mc.chat.compact(${js(ids.pi)})`);
    await page.evaluate(`window.mc.chat.archive(${js(ids.pi)}, false)`);
    return same([answer.ok, answer.code], [false, 'refused']);
  });

  // ── after a restart: all of them sleep ──
  await app.quit();
  app = await startFour(root, { isFirst: false, onChild, env: process.platform === 'win32' ? { MC_DESK: '1' } : {} });
  ({ ui, page } = app);
  await ui.openAgentMode();
  for (const agent of AGENTS) {
    await check(`${agent}: after a restart the ring is there before the agent is, and /compact wakes the chat`, async () => {
      const id = ids[agent];
      await app.show(id);
      const { status, unread, updatedAt } = await app.threadOf(id);
      if (status !== 'stopped') return `it is ${status}`;
      const isRight = await ringIs(FULL[agent][0]);
      if (isRight !== true) return isRight;
      await command('/compact');
      await says(shorter(agent), 20000);
      const now = await app.idle(id);
      if (now.unread !== unread || now.updatedAt !== updatedAt) return 'the chat counts as new';
      return ringIs(SHORTER[agent][1]);
    });
  }
  await check('pi: opened again after a summary, the ring keeps what the summary left', async () => {
    await page.evaluate(`window.mc.chat.close(${js(ids.pi)})`);
    await app.until(async () => (await app.threadOf(ids.pi)).status === 'stopped', 'the sleep of Pi', 8000);
    await page.evaluate(`window.mc.chat.askAside(${js(ids.pi)}, 'Co robi?')`);
    await app.show(ids.pi);
    return ringIs(SHORTER.pi[1]);
  });
  if (process.platform === 'win32') {
    await check('the small chat has the ring, its card and /compact', async () => {
      await app.say(ids.claude, 'Coś jeszcze?');
      // Without the dock on the desktop the chat opens in the window of the app.
      await app.until(async () => (await bridgeCall(page.evaluate, 'desk', { look: true })).dock?.visible, 'the dock', 40000);
      await page.evaluate(`window.mc.desk.openAttention({ kind: 'thread', threadId: ${js(ids.claude)} }).then(() => 0)`);
      const target = await app.until(async () => (await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json()).find((t) => t.url.includes('desk-chat.html')), 'the small chat', 20000);
      const small = await connectPage(app.port, { match: target.id, timeoutMs: 5000 });
      const desk = uiOf(small);
      await desk.see(tid('chat-context'), 'its ring');
      if (await ringOf(desk, small) !== ring(81)) return await ringOf(desk, small);
      await desk.click(tid('chat-context'));
      await desk.see(tid('chat-context-card'), 'its card');
      const isWhole = await small.evaluate(`(() => { const r = document.querySelector(${js(tid('chat-context-card'))}).getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`);
      console.log(`     ${await desk.shot('context-small-chat')}`);
      if (!isWhole) return 'the card is cut';
      await desk.press('Escape', 27);
      await desk.gone(tid('chat-context-card'), 'card');
      await desk.say('/compact');
      await waitFor(small, `document.querySelector(${js(tid('chat-context'))})?.getAttribute('aria-label') === ${js(ring(9))}`, 10000, 'its ring after the summary');
      return true;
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
console.log(failed.length === 0 ? 'the context of a chat works' : `${failed.length} checks failed`);
process.exit(failed.length === 0 ? 0 : 1);
