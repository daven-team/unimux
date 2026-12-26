// Phase `usage` of scripts/verify-chat.mjs (1.3.0, plan 06 AG-8.3): what turns, threads and agents cost, for a provider whose
// usage goes to the ledger live (OpenCode, the fake ACP agent) and for Claude, whose transcript the ledger reads after a turn.
//
// `checkCosts(page, { home })` needs the check build on a scratch data dir with one project (the ledger is on by default)
// and MC_FAKE_PROVIDERS; `home` is the scratch home of the app
// (`<scratch>/home`). The messages name their scenario, so UNIMUX_FAKE_SCENARIO does not matter.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeRight, openRight } from '../demo-workspace.mjs';
import { waitFor } from '../tauri-app.mjs';
import { tid, tidStart } from '../testids.mjs';

const js = JSON.stringify;
/** The scenario `usage` reports this for each turn. */
const TURN_USD = 0.0125;
const TURN_USAGE = { input_tokens: 12, cache_read_input_tokens: 2400, cache_creation_input_tokens: 300, output_tokens: 85 };
/** One with a price: the default model of fake-claude has none. */
const CLAUDE_MODEL = 'claude-sonnet-5-5';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Writes the call of a finished turn into the transcript of the session. The harness takes CLAUDE_CONFIG_DIR away, so fake-claude
 * writes none itself; the app looks in `<home>/.claude`.
 */
function writeTranscript(home, { cwd, providerSessionId: sessionId }) {
  const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${js({
    type: 'assistant', isSidechain: false, sessionId, cwd, uuid: `${sessionId}-1`, requestId: `req_${sessionId}`, timestamp: new Date().toISOString(),
    message: { id: `msg_${sessionId}`, role: 'assistant', model: CLAUDE_MODEL, content: [{ type: 'text', text: 'done' }], usage: TURN_USAGE },
  })}\n`);
}

export async function checkCosts(page, { home }) {
  const element = (selector) => `document.querySelector(${js(selector)})`;
  const click = async (id) => {
    await waitFor(page, `!!${element(tid(id))}`, 30000, id);
    await page.evaluate(`(${element(tid(id))}.click(), true)`);
  };
  const chat = async (method, ...args) => {
    const answer = await page.evaluate(`window.mc.chat.${method}(...${js(args)})`);
    if (answer?.ok === false) throw new Error(`chat.${method}: ${js(answer)}`);
    return answer;
  };
  const setProviders = (providers) => page.evaluate(`(window.__mc.useStore.getState().update((s) => (
    { ...s, settings: { ...s.settings, providers: ${js(providers) ?? 'undefined'} } })), true)`);
  const { language, providers, projectId } = await page.evaluate(`(() => {
    const { settings, activeProjectId, projects } = window.__mc.useStore.getState().s;
    return { language: settings.language, providers: settings.providers, projectId: activeProjectId ?? projects[0].id };
  })()`);
  /** As `formatUsd` writes it; none of the amounts here is below a cent. */
  const money = (usd) => new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }).format(usd);

  const threadOf = async (id) => (await chat('list')).find((t) => t.id === id);
  const start = async (provider, model) => (await chat('start', { agentRef: `builtin:${provider}`, projectId, model, permission: 'ask', title: `Costs of ${provider}` })).thread.id;
  /** Runs one more turn and gives the ids of all turns so far. */
  const turn = async (id, count) => {
    await chat('send', id, { text: '/scenario usage\nwhat did it cost?', attachments: [] }, 'queue');
    return waitFor(page, `window.mc.chat.read(${js(id)}).then(({ page }) => {
      const ended = page.events.flatMap(({ event }) => (event.type === 'turnEnded' ? event.turnId : []));
      return ended.length === ${count} ? ended : null;
    })`, 60000, `the end of turn ${count}`);
  };
  /** What the ledger knows of a thread, once it has a cost. */
  const ledgerCost = (id, timeoutMs) => waitFor(page, `window.mc.ledger.costs({ threadIds: [${js(id)}] }).then((all) => {
    const cost = all[${js(id)}];
    return cost && cost.usd !== null ? cost : null;
  })`, timeoutMs, 'the cost of the thread in the ledger');

  /** The menus of the answers, the details, the head with its card and the tooltip of the agent. */
  async function checkShown(id, provider, turns, counted) {
    await click(`agent-item-builtin-${provider}`);
    // An agent with several chats has a row for each.
    if (await page.evaluate(`!!${element(tid(`thread-item-${id}`))}`)) await click(`thread-item-${id}`);
    await waitFor(page, `document.querySelector('[data-kind="thread"][aria-selected="true"]')?.dataset.testid === ${js(`thread-tab-${id}`)}`, 15000, 'the thread in front');
    const menus = `[data-row-kind="assistant"] ${tidStart('chat-row-menu-')}`;
    await waitFor(page, `document.querySelectorAll(${js(menus)}).length >= ${turns.length}`, 15000, 'the answers');
    // The first line of the menu of the last answer of each turn; what the agent said on the way has none.
    const facts = await page.evaluate(`(async () => {
      const wait = () => new Promise((done) => setTimeout(done, 150));
      const found = [];
      for (const button of document.querySelectorAll(${js(menus)})) {
        button.click();
        await wait();
        const line = ${element(tid('chat-row-facts'))};
        if (line) found.push(line.textContent);
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait();
      }
      return found;
    })()`);
    assert(facts.length === turns.length && facts.every((line) => line.endsWith(money(TURN_USD))), `${provider}: the answers say ${js(facts)} for ${turns.length} turns`);

    const { costUsd } = await threadOf(id);
    assert(Math.abs(costUsd - turns.length * TURN_USD) < 1e-9, `${provider}: the thread costs ${costUsd}`);
    await waitFor(page, `${element(tid('chat-cost'))}?.textContent === ${js(money(costUsd))}`, 15000, `${money(costUsd)} in the head of the chat`);
    // The ledger's line below the total; an estimate can be under a cent.
    const amount = counted.usd < 0.01 ? `<${money(0.01)}` : money(counted.usd);
    // In a window of this size the head is too narrow for the cost, and the details tell all of it.
    await openRight(page, 'agent');
    await waitFor(page, `(() => { const lines = ${element(tid('chat-details-cost'))}?.children; return lines?.[0].textContent === ${js(money(costUsd))} && !!lines[1]?.textContent.endsWith(${js(amount)}); })()`, 5000, `${money(costUsd)} and ${amount} in the details`);
    await closeRight(page);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor(page, `${element(tid('chat-cost'))}?.getBoundingClientRect().width > 0`, 5000, 'the cost in the head of a wide chat');
    const at = await page.evaluate(`(() => { const r = ${element(tid('chat-cost'))}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await waitFor(page, `${element(tid('chat-cost-card'))}?.children[1]?.textContent.endsWith(${js(amount)})`, 5000, `${amount} in the card of the cost`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    await waitFor(page, `!${element(tid('chat-cost-card'))}`, 5000, 'the card of the cost closed');
    await page.send('Emulation.clearDeviceMetricsOverride');

    // `ledger:changed` comes at most once in 15 s.
    await waitFor(page, `/\\d/.test(${element(`${tid(`agent-item-builtin-${provider}`)} ${tid('list-row-name')}`)}?.title ?? '')`, 40000, `the cost of ${provider} today`);
  }

  await setProviders({ ...providers, opencode: { ...providers?.opencode, enabled: true } });
  // A chat narrower than 560 px has no cost in its head, and the first window with the Library open is that narrow.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await click('mode-switch-agent');

  const live = await start('opencode');
  const liveTurns = await turn(live, 1);
  // Written with the event of the turn, not by a later scan.
  const liveCost = await ledgerCost(live, 2000);
  assert(Math.abs(liveCost.usd - TURN_USD) < 1e-9 && liveCost.source === 'reported', `the ledger has ${js(liveCost)} for OpenCode`);
  await checkShown(live, 'opencode', liveTurns, liveCost);

  const claude = await start('claude', CLAUDE_MODEL);
  await turn(claude, 1);
  writeTranscript(home, await threadOf(claude));
  // The end of a turn is what makes the app read the transcript for the thread.
  const claudeTurns = await turn(claude, 2);
  const claudeCost = await ledgerCost(claude, 20000);
  assert(claudeCost.usd > 0 && claudeCost.source === 'estimate', `the ledger has ${js(claudeCost)} for Claude`);
  await checkShown(claude, 'claude', claudeTurns, claudeCost);

  await setProviders(providers);
  await page.send('Emulation.clearDeviceMetricsOverride');
}
