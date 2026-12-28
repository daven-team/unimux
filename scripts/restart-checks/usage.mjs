// Restart check of the usage ledger (scripts/verify-restart-existing-data.mjs, plan 07 US-3.5): a 1.2.8 seed has no ledger, so
// the first start reads the history of the scratch home (one Claude transcript, written by `prepare`) and the Usage page
// opens with it. The edit gives the signed-in account an own monthly amount in Settings > Zaawansowane > Historia użycia; after a quit and a restart
// `settings.usagePlans` still holds it and the Usage page counts it in "Faktycznie płacisz".
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;
export const MONTHLY_USD = 123;
const DAY_MS = 86_400_000;
const PLANS = '[data-settings-row="advanced.plans"]';
const PLAN_ROW = '[data-settings-row^="advanced.plan-"]';
const AMOUNT = `${PLAN_ROW} input[role="spinbutton"]`;

const fail = (message) => { throw new Error(message); };
const present = (selector) => `!!document.querySelector(${js(selector)})`;
async function click(page, selector, label = selector) {
  await waitFor(page, present(selector), 15000, label);
  await page.evaluate(`document.querySelector(${js(selector)}).click()`);
}

/** The folder of a project's conversations in `~/.claude/projects` (every character but ASCII letters and digits is a hyphen). */
export const claudeProjectDir = (path) => path.replace(/[^A-Za-z0-9]/g, '-');

/** Opens the Usage page through the rail's "..." menu and waits for its figures. */
export async function openUsagePage(page) {
  await click(page, tid('rail-more'));
  await click(page, tid('rail-more-usage'), 'the Usage row of the "..." menu');
  await waitFor(page, present(tid('usage-hero')), 30000, 'usage-hero');
}

/** Back to the grid (no page in front, Settings closed), so the next module finds the normal window. */
async function leavePage(page) {
  await page.evaluate(`(document.querySelector(${js(tid('settings-close'))})?.click(), window.__mc.useStore.getState().setUi({ railView: null }), true)`);
  await waitFor(page, `!${present(tid('usage-page'))} && !${present(tid('settings-page'))}`, 10000, 'the page closed');
}

/** Answers every read of the limits; it does not keep the script running. */
async function limitsServer() {
  const server = createServer((_req, res) => {
    const resetsAt = new Date(Date.now() + 3 * 3_600_000).toISOString();
    res.setHeader('content-type', 'application/json');
    res.end(js({ five_hour: { utilization: 20, resets_at: resetsAt }, seven_day: { utilization: 40, resets_at: resetsAt } }));
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  server.unref();
  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * One day of history and a signed-in Claude account; its limits are asked here, never at the vendor. The read must work: an
 * account whose only read failed has no card (and no plan) when the app starts again before it may be read once more.
 */
export async function prepare({ home, paths }) {
  const claude = join(home, '.claude');
  const project = join(claude, 'projects', claudeProjectDir(paths.PROJECT_A));
  mkdirSync(project, { recursive: true });
  const sessionId = '3f2b9c1e-7a4d-4e21-9b0a-5c6d7e8f9a01';
  writeFileSync(join(project, `${sessionId}.jsonl`), `${js({
    type: 'assistant', isSidechain: false, uuid: 'restart-usage-1', requestId: 'req_restart_1', sessionId, cwd: paths.PROJECT_A,
    timestamp: new Date(Date.now() - DAY_MS).toISOString(),
    message: { id: 'msg_restart_1', role: 'assistant', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10, cache_read_input_tokens: 100_000, output_tokens: 500 } },
  })}\n`);
  writeFileSync(join(claude, '.credentials.json'), js({
    claudeAiOauth: { accessToken: 'fake-access-restart', refreshToken: 'fake-refresh-restart', expiresAt: Date.now() + DAY_MS, scopes: ['user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' },
  }));
  writeFileSync(join(home, '.claude.json'), js({
    oauthAccount: { emailAddress: 'restart@example.com', organizationName: 'Restart', accountUuid: 'fake-uuid-restart', organizationUuid: 'fake-org-restart' }, projects: {},
  }));
  return { MC_USAGE_CLAUDE_URL: `${await limitsServer()}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: 'http://127.0.0.1:9/token' };
}

export async function check(page, phase) {
  await waitFor(page, 'window.mc.ledger.status().then((s) => s.historyFrom !== null)', 30000, 'ledger.status().historyFrom');
  if (phase === 'afterEdit') {
    const plans = await page.evaluate('window.mc.loadState().then((s) => s.settings.usagePlans ?? null)');
    const kept = Object.values(plans ?? {}).some((p) => p.monthlyUsd === MONTHLY_USD && p.currency === 'USD');
    if (!kept) fail(`settings.usagePlans is ${js(plans)} after the restart`);
    // The page counts the plan once the accounts are read, which is after the window is there.
    await waitFor(page, `window.mc.ledger.plans().then((all) => all.some((p) => p.counted && p.monthlyUsd === ${MONTHLY_USD}))`, 30000, 'the plan of the account');
  }
  await openUsagePage(page);
  if (phase === 'afterEdit') {
    const paid = await page.evaluate(`document.querySelector(${js(`${tid('usage-figure-paid')}`)})?.textContent ?? null`);
    if (!paid) fail('the Usage page does not say what the plan costs');
  }
  await leavePage(page);
}

export async function edit(page) {
  await waitFor(page, 'window.mc.ledger.plans().then((all) => all.length > 0)', 30000, 'the plan of the signed-in account');
  await click(page, tid('titlebar-settings'));
  await click(page, tid('settings-section-advanced'));
  await click(page, '[data-settings-row="advanced.usage"] button', 'the usage history');
  await waitFor(page, present(PLANS), 15000, 'Settings > Zaawansowane > Historia użycia');
  await click(page, `${PLAN_ROW} ${tid('select-trigger')}`, 'the plan list of the first account');
  await click(page, tid('select-option-amount'), '"Własna kwota miesięcznie"');
  await waitFor(page, present(AMOUNT), 10000, 'the amount field');
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(AMOUNT)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${js(String(MONTHLY_USD))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(page, `document.querySelector(${js(AMOUNT)})?.value === ${js(String(MONTHLY_USD))}`, 5000, 'the typed amount');
  // Enter commits the field; a blur is not sent to a page of a window without the focus.
  await page.evaluate(`document.querySelector(${js(AMOUNT)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await waitFor(
    page,
    `window.mc.loadState().then((s) => Object.values(s.settings.usagePlans ?? {}).some((p) => p.monthlyUsd === ${MONTHLY_USD} && p.currency === 'USD'))`,
    10000,
    'the amount saved',
  );
  await leavePage(page);
}
