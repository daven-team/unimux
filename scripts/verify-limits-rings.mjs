// Real-app check of the limit rings (1.3.0, plan 03 SH-3.4, spec 8.5 `verify-limits-rings`): the check build on a scratch data
// dir and home with a fake Claude login, its limits from a local server. It checks that:
//   - the Claude ring shows with the lowest limit in its name (8 % left of the Opus week) and the danger tone, and the 1.2.8 panel is gone;
//   - the ring is one arc with round ends in the colour of its level, with edges on whole pixels, and the bars of the card have the same colours;
//   - hovering the ring opens the card with every window (also the Opus week) and the extra usage;
//   - the pointer may move from the ring into the card, and leaving both closes it; the keyboard goes into it and Esc comes back;
//   - the account menu opens over the card and the card stays under it;
//   - a 320 px window with a second provider shows one overflow ring under the "..." tile, listing both providers;
//   - a 500 from the server keeps the last numbers on the ring and in the card, which says how old they are and, as a tooltip, why.
// Each check prints `OK <name>`; the last line is `verify-limits-rings: all checks passed`.
//
//   npm run build:check
//   node scripts/verify-limits-rings.mjs [shots dir] [--keep]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { killAppTreeAndWait, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { closeUsageCard, openUsageCard, USAGE_CARD, USAGE_CARD_MENU, USAGE_HOVERCARD } from './usage-rings-lib.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');
const shots = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? join(tmpdir(), 'unimux-limits-rings-shots');
const isMac = process.platform === 'darwin';

requireBuild();
mkdirSync(shots, { recursive: true });

const HOUR = 3_600_000;
let broken = false;
let reads = 0;
const server = createServer((req, res) => {
  if (req.url !== '/usage') { res.writeHead(404); res.end(); return; }
  reads += 1;
  if (broken) { res.writeHead(500); res.end(); return; }
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(js({
    five_hour: { utilization: 75, resets_at: at(2 * HOUR) }, seven_day: { utilization: 40, resets_at: at(72 * HOUR) }, seven_day_opus: { utilization: 92, resets_at: at(72 * HOUR) },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1200, utilization: 24 },
  }));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const scratch = mkdtempSync(join(tmpdir(), 'unimux-limits-rings-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
// The scratch home launchApp gives the app (scratchHome): a fake Claude login, never the real one.
const home = join(scratch, 'home');
for (const dir of [dataDir, project, join(home, '.claude')]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, '.claude', '.credentials.json'), js({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 8 * HOUR, scopes: ['user:inference'], subscriptionType: 'max' } }));
writeFileSync(join(home, '.claude.json'), js({ oauthAccount: { emailAddress: 'rings@example.com', accountUuid: 'fake-uuid-rings', organizationUuid: 'fake-org' }, projects: {} }));
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p',
  projects: [{ id: 'p', name: 'Limit rings', path: project, color: '#3b82f6', archive: [], activeTabId: null, tabs: [] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  snippets: [], presets: [],
  settings: { language: 'en', agentModeIntroDismissed: true, fontSize: 13, shell: isMac ? 'zsh' : 'powershell', lastProfileId: 'shell', backgroundLoad: 'off', showAiUsage: true },
}));

let child = null;
let page = null;
const ok = (name) => console.log(`OK ${name}`);
function assert(cond, name) {
  if (!cond) throw new Error(`FAIL ${name}`);
  ok(name);
}
const has = (selector) => `!!document.querySelector(${js(selector)})`;
const box = (selector) => page.evaluate(`(() => { const el = document.querySelector(${js(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })()`);
const move = (x, y) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
const key = async (name, code) => {
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
};
const shot = async (name) => {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
};
const RING = tid('usage-ring-claude');
const label = `document.querySelector(${js(RING)})?.getAttribute('aria-label')`;
const cardText = `document.querySelector(${js(USAGE_HOVERCARD)})?.textContent ?? ''`;

let failed = false;
try {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: { CLAUDE_CONFIG_DIR: null, MC_USAGE_CLAUDE_URL: `${base}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `${base}/token`, MC_USAGE_CODEX_URL: `${base}/codex` } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'renderer ready');

  await waitFor(page, `/\\b8%/.test(${label} ?? '')`, 60000, 'the Claude ring with 8 % left');
  ok('the Claude ring says 8 % left, the lowest of the limits');
  assert(!(await page.evaluate(has('.usage-panel'))), 'the 1.2.8 limits panel is gone');
  assert(await page.evaluate(`document.querySelector(${js(RING)}).dataset.state === 'danger' && ${has(`${RING} .ui-ring--danger`)}`), 'under 10 % left the ring takes the danger tone');
  assert(await page.evaluate(has(`${RING} [data-provider-icon="claude"]`)), 'the provider mark is inside the ring');

  const drawn = await page.evaluate(`(() => {
    const svg = document.querySelector(${js(RING)}).querySelector('svg'), arcs = [...svg.querySelectorAll('circle')].slice(1), css = arcs[0] && getComputedStyle(arcs[0]);
    const place = svg.getBoundingClientRect(), r = Number(arcs[0]?.getAttribute('r')), width = Number(arcs[0]?.getAttribute('stroke-width')), middle = Number(arcs[0]?.getAttribute('cx'));
    const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--level-danger)'; const danger = getComputedStyle(probe).color; probe.remove();
    return { arcs: arcs.length, cap: css?.strokeLinecap, isDanger: css?.stroke === danger, edges: [place.x, place.y, place.width, middle - r - width / 2, middle - r + width / 2] };
  })()`);
  assert(drawn.arcs === 1 && drawn.cap === 'round' && drawn.isDanger, `one arc with round ends in the colour of the level (${js(drawn)})`);
  assert(drawn.edges.every(Number.isInteger), `the edges of the ring are on whole pixels (${drawn.edges})`);

  await openUsageCard(page, 'claude');
  await waitFor(page, `/Opus/.test(${cardText}) && /25% left/.test(${cardText}) && /76% left\\s*Extra usage/.test(${cardText})`, 5000, 'the Opus week, what is left and the extra usage in the card');
  ok('the hover card says what is left, also of the Opus week and the extra usage');
  assert(await page.evaluate(`${has(`${USAGE_HOVERCARD} .ui-meter--danger`)} && ${has(`${USAGE_HOVERCARD} .ui-meter--warning`)} && ${has(`${USAGE_HOVERCARD} .ui-meter--ok`)}`), 'the bars of the card have the colours of the rings');
  const cardBox = await box(USAGE_HOVERCARD);
  const innerHeight = await page.evaluate('innerHeight');
  const ringBox = await box(RING);
  assert(cardBox.left >= ringBox.right && cardBox.top >= 0 && cardBox.bottom <= innerHeight, 'the card sits to the right of the ring, inside the window');
  await shot('1-hover-card.png');

  await move(cardBox.left + 30, cardBox.bottom - 20);
  await sleep(400);
  assert(await page.evaluate(has(USAGE_HOVERCARD)), 'the card stays open while the pointer is on it');
  await page.evaluate(`document.querySelector(${js(`${USAGE_CARD} ${USAGE_CARD_MENU}`)}).click(), true`);
  await waitFor(page, has(tid('context-menu')), 5000, 'the account menu');
  await move(await page.evaluate('innerWidth - 40'), 200);
  await sleep(400);
  assert(await page.evaluate(has(USAGE_HOVERCARD)), 'the card stays under its open menu');
  await key('Escape', 27);
  await waitFor(page, `!${has(tid('context-menu'))}`, 5000, 'the account menu closed');
  await closeUsageCard(page);
  ok('leaving the ring and the card closes it');

  await page.evaluate(`document.querySelector(${js(RING)}).focus(), true`);
  await key('ArrowRight', 39);
  await waitFor(page, `document.querySelector(${js(USAGE_HOVERCARD)})?.contains(document.activeElement)`, 5000, 'the keyboard in the card');
  await key('Escape', 27);
  await waitFor(page, `!${has(USAGE_HOVERCARD)} && document.activeElement?.dataset.testid === 'usage-ring-claude'`, 5000, 'the focus back on the ring');
  ok('the keyboard goes into the card and Esc brings it back to the ring');

  // A short window: two providers share one overflow ring.
  await page.evaluate(`window.__mc.setProviderLimits('gemini', [{ kind: 'daily', usedPercent: 95, resetsAt: Math.floor(Date.now() / 1000) + 3600 }]), true`);
  await waitFor(page, has(tid('usage-ring-gemini')), 5000, 'a ring for limits a session reported');
  await page.send('Emulation.setDeviceMetricsOverride', { width: await page.evaluate('innerWidth'), height: 320, deviceScaleFactor: 0, mobile: false });
  await waitFor(page, `${has(tid('usage-ring-overflow'))} && !${has(RING)} && !${has(tid('usage-ring-gemini'))}`, 5000, 'one overflow ring');
  const more = await box(tid('rail-more'));
  const overflow = await box(tid('usage-ring-overflow'));
  assert(more.bottom <= overflow.top && overflow.bottom <= 320, 'the overflow ring sits under the "..." tile, inside the window');
  await openUsageCard(page, 'overflow');
  assert(await page.evaluate(`/rings@example\\.com/.test(${cardText}) && /Gemini/.test(${cardText})`), 'its card lists every provider');
  await shot('2-overflow.png');
  await closeUsageCard(page);
  await page.send('Emulation.clearDeviceMetricsOverride');
  await waitFor(page, has(RING), 5000, 'the Claude ring back');

  // The server fails: the last numbers stay on screen, the card says how old they are and why.
  const lastLabel = await page.evaluate(label);
  broken = true;
  const before = reads;
  // Past the guard that lets a manual refresh reuse a read of the last 30 s.
  await sleep(31_000);
  await openUsageCard(page, 'claude');
  await page.evaluate(`document.querySelector(${js(tid('usage-refresh'))}).click(), true`);
  const note = `document.querySelector(${js(`${USAGE_CARD} ${tid('usage-note')}`)})`;
  await waitFor(page, `!!${note}`, 30000, 'the age of the numbers');
  const after = await page.evaluate(`({ label: ${label}, note: ${note}.textContent, why: ${note}.title || ${note}.dataset.mcTitle || '', card: ${cardText} })`);
  assert(reads > before && /\b8%/.test(after.label) && after.label === lastLabel && /25% left/.test(after.card), 'after a 500 the ring and the card keep their last numbers');
  assert(/ ago$/.test(after.note) && /server is temporarily unavailable/.test(after.why) && /http-500/.test(after.why), `the card says how old they are and why (${after.note})`);
  await shot('3-server-error.png');
  console.log('verify-limits-rings: all checks passed');
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  try { page?.close(); } catch { /* already closed */ }
  await killAppTreeAndWait(child);
  server.close();
  if (!keep) removeScratch(scratch);
  else console.log(`scratch kept: ${scratch}`);
}
process.exit(failed ? 1 : 0);
