// Real-app check (1.1.2) of the automatic account switch and several Codex accounts in the hover cards of the limit rings (1.3.0). Fake home,
// fake tokens, a local fake usage endpoint for Claude and Codex and a fake `codex` stand-in for `codex login`; never the real
// ~/.claude, ~/.codex, cswap data or the app data folder. OS notifications are not shown (Notification.show is replaced; the Tauri check build keeps them in the test bridge).
// Checks: the main Claude account at 96 % (threshold 95 %) is switched at once to the saved account with room, with one
// notification naming both; the card opens the account in use and keeps the other on one line; the card fits
// the window also zoomed; "Dodaj konto" signs in a second Codex account into its own profile; switching
// to a Codex account copies its auth.json into ~/.codex and saves the outgoing login into its own card; the card's
// "Przełączanie kont…" opens "Konta i limity" at the switcher; the thresholds are sliders of what is left (keys, and a drag saved once
// on release); the settings search finds the moved rows.
// Run: npm run build:check && node scripts/verify-auto-switch-ui.mjs [shots dir]   (default: <tmp>/unimux-auto-switch-shots)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { runnerImport } from 'vite';
import { removeScratch } from './app-env.mjs';
import { launchApp, scratchRoot, sleep, sshState, writeState } from './ssh-ui-lib.mjs';
import { tid } from './testids.mjs';
import { closeUsageCard, inUse, openUsageCard, USAGE_CARD, USAGE_CARD_MENU, USAGE_HOVERCARD } from './usage-rings-lib.mjs';

const js = JSON.stringify;
const CARD = USAGE_CARD;

const repo = resolve(import.meta.dirname, '..');
const fromSource = async (file) => (await runnerImport(join(repo, file), { configFile: false, logLevel: 'silent', root: repo })).module;
const { SETTINGS_SECTIONS } = await fromSource('src/renderer/src/settings/registry.ts');
const { isCodexLeftOut } = await fromSource('src/shared/autoSwitch.ts');

const shots = process.argv[2] ?? join(tmpdir(), 'unimux-auto-switch-shots');
mkdirSync(shots, { recursive: true });
const shoot = async (app, name, selector = USAGE_HOVERCARD) => {
  await sleep(300);
  const r = selector ? await app.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`) : null;
  const { data } = await app.cdp('Page.captureScreenshot', { format: 'png', ...(r ? { clip: { ...r, scale: 1 } } : {}) });
  writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
};

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (claims) => `h.${b64(claims)}.s`;
const codexAuth = (name) => {
  const claim = { 'https://api.openai.com/auth': { chatgpt_user_id: `user-${name}`, chatgpt_account_id: `ws-${name}`, chatgpt_plan_type: 'plus' } };
  return JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: jwt({ email: `${name}@example.com`, ...claim }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 86_400, name, ...claim }), refresh_token: `fake-refresh-${name}`, account_id: `ws-${name}` }, last_refresh: new Date().toISOString() });
};
const who = (name) => ({ emailAddress: `${name}@example.com`, organizationName: 'Rossmann', accountUuid: `fake-uuid-${name}`, organizationUuid: 'fake-org' });
const login = (name) => ({ claudeAiOauth: { accessToken: `fake-access-${name}`, refreshToken: `fake-refresh-${name}`, expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'], subscriptionType: 'max' } });
const ids = { daniel: '11111111-1111-4111-8111-111111111111', support: '22222222-2222-4222-8222-222222222222' };
const codexId = '33333333-3333-4333-8333-333333333333';

// Per account (from the bearer token): Claude daniel 96 %, support 10 %; Codex alice 40 %, bob 5 %, carol 20 %.
const percents = { daniel: 96, support: 10, alice: 40, bob: 5, carol: 20 };
const seen = [];
let delayMs = 300;
const server = createServer((req, res) => {
  const auth = String(req.headers.authorization ?? '');
  seen.push({ path: req.url, auth: auth.slice(-24) });
  setTimeout(() => {
    if (req.url === '/usage') {
      const name = Object.keys(percents).find((n) => auth.includes(`fake-access-${n}`)) ?? 'daniel';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ five_hour: { utilization: percents[name], resets_at: new Date(Date.now() + 2 * 3_600_000).toISOString() }, seven_day: { utilization: 30, resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString() } }));
      return;
    }
    if (req.url === '/codex') {
      const token = auth.replace(/^Bearer /, '');
      let name = 'alice';
      try { name = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).name; } catch { /* default */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: percents[name] ?? 1, limit_window_seconds: 18_000, reset_after_seconds: 3600 }, secondary_window: { used_percent: 12, limit_window_seconds: 604_800, reset_after_seconds: 86_400 } } }));
      return;
    }
    res.writeHead(404); res.end();
  }, req.url === '/usage' ? delayMs : 100);
});

const root = scratchRoot('auto-switch');
const ok = (text) => console.log(`OK ${text}`);
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const home = join(root, 'home');
  const data = join(root, 'data');
  // Claude: daniel is main (the live login), support is a saved account the app signed in itself.
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify(login('daniel')));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: who('daniel'), projects: {} }));
  mkdirSync(join(data, 'accounts'), { recursive: true });
  writeFileSync(join(data, 'accounts', 'accounts.json'), JSON.stringify({ version: 2, claude: [
    { id: ids.daniel, addedAt: 1, email: 'daniel@example.com', org: 'Rossmann', accountUuid: 'fake-uuid-daniel', organizationUuid: 'fake-org', custody: 'live', family: 'live' },
    { id: ids.support, addedAt: 2, email: 'support@example.com', org: 'Rossmann', accountUuid: 'fake-uuid-support', organizationUuid: 'fake-org', custody: 'app', family: 'own' },
  ], live: { email: 'daniel@example.com', org: 'Rossmann', accountUuid: 'fake-uuid-daniel', organizationUuid: 'fake-org', recordId: ids.daniel } }));
  for (const [name, id] of Object.entries(ids)) {
    const dir = join(data, 'accounts', 'claude', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify(login(name)));
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: who(name) }));
  }
  // Codex: alice in ~/.codex (with config and a session that must stay), bob saved in its own profile.
  mkdirSync(join(home, '.codex', 'sessions', '2026', '11', '03'), { recursive: true });
  writeFileSync(join(home, '.codex', 'auth.json'), codexAuth('alice'));
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-5"\n');
  writeFileSync(join(home, '.codex', 'sessions', '2026', '11', '03', 'rollout-x.jsonl'), '{}\n');
  mkdirSync(join(data, 'codex-accounts', 'profiles', codexId), { recursive: true });
  writeFileSync(join(data, 'codex-accounts', 'profiles', codexId, 'auth.json'), codexAuth('bob'));
  writeFileSync(join(data, 'codex-accounts', 'accounts.json'), JSON.stringify({ version: 1, accounts: [{ id: codexId, addedAt: 1, email: 'bob@example.com', userId: 'user-bob', accountId: 'ws-bob' }] }));
  // The fake `codex` for `codex login`: writes a login for carol into $CODEX_HOME/auth.json after a moment.
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'fake-codex.cjs'), `const fs = require('fs'); const path = require('path');
if (process.argv[2] !== 'login') { console.log('codex-cli 0.174.0'); process.exit(0); }
console.log('fake codex ' + process.argv.slice(2).join(' '));
console.log('CODEX_HOME=' + process.env.CODEX_HOME);
setTimeout(() => { fs.writeFileSync(path.join(process.env.CODEX_HOME, 'auth.json'), ${JSON.stringify(codexAuth('carol'))}); console.log('Successfully logged in'); }, 1500);
`);
  writeFileSync(join(bin, 'codex.cmd'), `@echo off\r\nnode "%~dp0fake-codex.cjs" %*\r\n`);
  const state = sshState({ projectPath: join(root, 'project') });
  state.settings = {
    ...state.settings, showAiUsage: true, usageCollapsed: false, usageIntervalMinutes: 15,
    accountSwitch: { enabled: true, codex: false, fiveHour: { enabled: true, percent: 95 }, sevenDay: { enabled: true, percent: 98 }, mode: 'switch', cooldownMinutes: 15, target: {}, primary: { claude: 'daniel@example.com' }, returnHome: true },
  };
  writeState(root, state);
  const env = {
    MC_USAGE_CLAUDE_URL: `http://127.0.0.1:${port}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `http://127.0.0.1:${port}/token`, MC_USAGE_CODEX_URL: `http://127.0.0.1:${port}/codex`,
    CLAUDE_CONFIG_DIR: null, CLAUDE_CODE_OAUTH_TOKEN: null, ANTHROPIC_API_KEY: null, CODEX_HOME: null,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  };
  const card = (name) => `[...document.querySelectorAll(${js(CARD)})].find((c) => c.textContent.includes('${name}@example.com'))`;
  const app = await launchApp(root, env, [], { main: true });
  const main = app.main;
  await main.stubToasts();
  const shown = async () => (await main.toasts()).map((n) => ({ title: n.title, body: n.body }));
  try {
    // A fixed size, set before a card opens (a resize closes it).
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    // 1. The automatic switch: daniel at 96 % -> support.
    await openUsageCard(app, 'claude');
    await app.until(`!!${card('support')} && !!${card('daniel')}`, 'cards', 30_000);
    const switched = async () => JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).oauthAccount?.emailAddress === 'support@example.com';
    for (let i = 0; i < 60 && !(await switched()); i++) await sleep(500);
    if (!(await switched())) throw new Error(`no automatic switch: ${JSON.stringify(await shown())} ${JSON.stringify(await app.evaluate('window.mc.getUsage().then((s) => s.providers.map((p) => [p.accountId, p.email, p.status, p.source, p.active, p.managed, p.heldBy, p.error, p.windows.map((w) => w.usedPercent).join("/")]))'))}`);
    const creds = JSON.parse(readFileSync(join(home, '.claude', '.credentials.json'), 'utf8'));
    if (creds.claudeAiOauth.accessToken !== 'fake-access-support') throw new Error('the live credentials are not support\'s');
    ok('daniel at 96 % (threshold 95 %): Claude Code\'s live login is now support (credentials and .claude.json)');
    await sleep(1000);
    let notes = await shown();
    const expected = 'Przełączono na support@example.com. Na koncie daniel@example.com zostało 4% limitu 5 godzin.';
    if (!notes.some((n) => n.body === expected)) throw new Error(`notification: ${JSON.stringify(notes)}`);
    ok(`one notification: "${expected}"`);
    // Its backup of daniel's login: the record holds the live copy that left.
    const danielCopy = JSON.parse(readFileSync(join(data, 'accounts', 'claude', ids.daniel, '.credentials.json'), 'utf8'));
    if (danielCopy.claudeAiOauth.accessToken !== 'fake-access-daniel') throw new Error('daniel\'s login was not kept on its card');
    ok('daniel\'s login is kept on its card');
    await app.until(`${inUse(card('support'))} && ${card('support')}.textContent.includes('Zostało 90%')`, 'support in use, 90 % left', 30_000);
    const other = await app.evaluate(`({ line: ${card('daniel')}.textContent, bars: ${card('daniel')}.querySelectorAll('[role=meter],[role=progressbar]').length })`);
    if (other.line !== 'daniel@example.comzostało 4%Przełącz' || other.bars) throw new Error(`the line of daniel: ${JSON.stringify(other)}`);
    ok('the card opens the account in use and says 4 % left on the other, with "Przełącz"');
    await sleep(1500);
    notes = await shown();
    if (notes.filter((n) => n.body.startsWith('Przełączono')).length !== 1) throw new Error(`repeated switch notices: ${JSON.stringify(notes)}`);
    await shoot(app, '1-after-auto-switch.png');

    // 2. Zoom 125 % and 150 % (smaller CSS viewport): the card stays in the window.
    for (const zoom of [1, 1.25, 1.5]) {
      await closeUsageCard(app);
      await app.cdp('Emulation.setDeviceMetricsOverride', { width: Math.round(1280 / zoom), height: Math.round(1000 / zoom), deviceScaleFactor: zoom, mobile: false });
      await sleep(300);
      await openUsageCard(app, 'claude');
      await sleep(200);
      const b = await app.evaluate(`(() => { const r = document.querySelector(${js(USAGE_HOVERCARD)}).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight }; })()`);
      if (b.left < 0 || b.right > b.vw + 0.5 || b.top < 0 || b.bottom > b.vh + 0.5) throw new Error(`zoom ${zoom}: the card leaves the window ${JSON.stringify(b)}`);
      ok(`${zoom * 100} %: the card fits (${Math.round(b.left)},${Math.round(b.top)}..${Math.round(b.right)},${Math.round(b.bottom)} of ${b.vw}x${b.vh})`);
      await shoot(app, `2-card-zoom${zoom * 100}.png`, null);
    }
    await closeUsageCard(app);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(300);

    // 3. A second Codex account: "Dodaj konto" runs `codex login` with CODEX_HOME at a new profile.
    await openUsageCard(app, 'codex');
    await app.until(`!!${card('bob')} && !!${card('alice')}`, 'codex cards', 30_000);
    await app.evaluate(`${card('alice')}.querySelector(${js(USAGE_CARD_MENU)}).click(), true`);
    await app.until(`!!document.querySelector(${js(tid('usage-add'))})`, 'the entry of a new account');
    await app.click(tid('usage-add'));
    await app.until(`document.querySelector(${js(tid('dialog-auth-title'))})?.textContent === 'Dodaj konto Codex'`, 'auth modal');
    await app.until(`document.querySelector(${js(tid('dialog-auth-status'))})?.textContent.includes('Zalogowano jako carol@example.com')`, 'codex login success', 40_000)
      .catch(async (error) => { throw new Error(`${error.message}: ${await app.evaluate(`document.querySelector(${js(tid('dialog-auth'))})?.innerText ?? 'no dialog'`)}`); });
    await shoot(app, '4-codex-login.png', tid('dialog-auth'));
    ok('"Dodaj konto": the fake codex wrote the login into the new profile, the dialog says "Zalogowano jako carol@example.com"');
    await app.click(tid('dialog-auth-cancel'));
    await app.until(`!document.querySelector(${js(tid('dialog-auth'))})`, 'auth modal closed');
    await openUsageCard(app, 'codex');
    await app.until(`!!${card('carol')}`, 'carol card', 30_000);
    const codexFile = JSON.parse(readFileSync(join(data, 'codex-accounts', 'accounts.json'), 'utf8'));
    if (codexFile.accounts.length !== 2 || JSON.stringify(codexFile).includes('fake-refresh')) throw new Error(`codex accounts.json: ${JSON.stringify(codexFile)}`);
    if (JSON.parse(readFileSync(join(home, '.codex', 'auth.json'), 'utf8')).tokens.refresh_token !== 'fake-refresh-alice') throw new Error('the live ~/.codex login changed during a profile login');
    ok('carol saved in its own profile; ~/.codex/auth.json untouched; accounts.json holds no token');

    // 4. Switch Codex to bob.
    const result = await app.evaluate(`window.mc.makeMainCodexAccount(${JSON.stringify(codexId)})`);
    if (!result.ok) throw new Error(`codex switch: ${JSON.stringify(result)}`);
    const liveCodex = JSON.parse(readFileSync(join(home, '.codex', 'auth.json'), 'utf8'));
    if (liveCodex.tokens.refresh_token !== 'fake-refresh-bob') throw new Error('~/.codex/auth.json is not bob\'s');
    if (readFileSync(join(home, '.codex', 'config.toml'), 'utf8') !== 'model = "gpt-5"\n' || !existsSync(join(home, '.codex', 'sessions', '2026', '11', '03', 'rollout-x.jsonl'))) throw new Error('config or sessions changed');
    const after5 = JSON.parse(readFileSync(join(data, 'codex-accounts', 'accounts.json'), 'utf8'));
    const alice = after5.accounts.find((a) => a.email === 'alice@example.com');
    if (!alice || JSON.parse(readFileSync(join(data, 'codex-accounts', 'profiles', alice.id, 'auth.json'), 'utf8')).tokens.refresh_token !== 'fake-refresh-alice') throw new Error('alice was not saved into a card of her own');
    ok('Codex switched: bob in ~/.codex/auth.json, config.toml and sessions unchanged, alice saved on her own card');
    await app.until(`!!${card('alice')} && ${inUse(card('bob'))}`, 'codex cards after the swap', 30_000);
    await shoot(app, '5-codex-after-switch.png');

    // 5. The settings through the menu of the account.
    await openUsageCard(app, 'claude');
    await app.evaluate(`${card('support')}.querySelector(${js(USAGE_CARD_MENU)}).click(), true`);
    await app.until(`!!document.querySelector(${js(tid('usage-switcher-settings-claude'))})`, 'the entry of the switching');
    await app.click(tid('usage-switcher-settings-claude'));
    await app.until(`!document.querySelector(${js(USAGE_HOVERCARD)})`, 'card closed by its menu');
    await app.until(`document.querySelector(${js(tid('settings-content-title'))})?.textContent === 'Konta i limity' && !!document.querySelector('#settings-switch-enabled')`, 'the page Konta i limity');
    await app.until(`document.activeElement?.id === 'settings-switch-enabled'`, 'switcher row focused');
    const nav = await app.evaluate(`[...document.querySelectorAll(${js(`${tid('settings-nav')} [role=tab]`)})].map((t) => t.textContent + (t.getAttribute('aria-selected') === 'true' ? '*' : ''))`);
    if (!nav.includes('Dostawcy i konta*')) throw new Error(`settings navigation: ${nav.join(', ')}`);
    // The sections in the order of the registry; only one behind a feature may be missing.
    const sections = nav.map((title) => title.replace(/\*$/, ''));
    const expectSections = SETTINGS_SECTIONS.filter((section) => !section.feature || sections.includes(section.titleKey)).map((section) => section.titleKey);
    if (sections.join('|') !== expectSections.join('|')) throw new Error(`settings navigation: ${sections.join(', ')}, the registry has ${expectSections.join(', ')}`);
    ok(`the account menu opens Settings > Dostawcy i konta > Konta i limity at the switcher (${nav.join(' | ')})`);
    const openRows = await app.evaluate(`[...document.querySelectorAll(${js(`${tid('settings-content')} [data-settings-row]`)})].map((el) => el.dataset.settingsRow)`);
    // The switcher of this state is on and leaves the accounts of Codex out: only then do they have a switch of their own.
    if (!isCodexLeftOut(state.settings.accountSwitch)) throw new Error('isCodexLeftOut no longer holds for the state of this check');
    const expectOpen = ['providers.switch-enabled', 'providers.switch-codex', 'providers.switch-mode', 'providers.switch-sessions', 'providers.limits-enabled', 'providers.account-groups', 'providers.account-groups-add'];
    if (openRows.join('|') !== expectOpen.join('|')) throw new Error(`rows in the open: ${openRows.join('|')}, expected ${expectOpen.join('|')}`);
    const switches = await app.evaluate(`['enabled', 'codex'].map((id) => document.querySelector('#settings-switch-' + id)?.getAttribute('aria-checked'))`);
    if (switches.join('|') !== 'true|false') throw new Error(`the switcher and the accounts of Codex: ${switches.join('|')}`);
    await shoot(app, '6-settings-accounts.png', null);
    await app.click(tid('accounts-advanced'));
    await app.until(`!!document.querySelector('#settings-switch-fiveHour-percent')`, 'the rows behind "Zaawansowane"');
    const titles = await app.evaluate(`[...document.querySelectorAll(${js(`${tid('settings-content')} ${tid('settings-group-title')}`)})].map((t) => t.textContent)`);
    if (titles.join('|') !== 'Grupy kont|Przełączanie|Na jakie konto przełączać|Ostrzeżenia|Pierścienie limitów') throw new Error(`groups: ${titles.join('|')}`);
    ok(`${openRows.length} rows in the open (Codex left out has its own switch, off), behind "Zaawansowane": ${titles.join(' | ')}`);
    const sliders = await app.evaluate(`[...document.querySelectorAll(${js(`${tid('settings-content')} input[type=range]`)})].map((r) => r.id + '=' + r.value + ' [' + r.min + '-' + r.max + '/' + r.step + ']')`);
    const expectSliders = ['settings-limits-percent=20 [0-99/1]', 'settings-switch-fiveHour-percent=5 [0-99/1]', 'settings-switch-sevenDay-percent=2 [0-99/1]', 'settings-limit-fiveHour-percent=20 [0-99/1]', 'settings-limit-sevenDay-percent=10 [0-99/1]'];
    if (JSON.stringify(sliders) !== JSON.stringify(expectSliders)) throw new Error(`sliders: ${JSON.stringify(sliders)}`);
    if (await app.evaluate(`document.querySelectorAll(${js(`${tid('settings-content')} [id$="-percent"]${tid('select-trigger')}`)}).length`)) throw new Error('a threshold select is still there');
    ok(`the threshold sliders say what is left: ${sliders.join(', ')}`);
    const savedPercent = (path) => app.evaluate(`window.mc.loadSnapshot().then((snap) => snap.state.settings.${path}.percent)`);
    const key = async (key, code) => {
      await app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code });
      await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
    };
    // Keyboard: PageUp steps by 10, an arrow by 1; saved once after the short pause, as what was used.
    await app.evaluate(`document.querySelector('#settings-switch-fiveHour-percent').focus()`);
    await key('PageUp', 33);
    await key('ArrowRight', 39);
    const shownValue = await app.evaluate(`document.querySelector('#settings-switch-fiveHour-percent').value + '|' + document.querySelector('#settings-switch-fiveHour-percent').closest(${js(tid('threshold-slider'))}).textContent`);
    if (shownValue !== '16|16%') throw new Error(`after PageUp and ArrowRight: ${shownValue}`);
    const beforePause = await savedPercent('accountSwitch.fiveHour');
    await app.until(`window.mc.loadSnapshot().then((snap) => snap.state.settings.accountSwitch.fiveHour.percent === 84)`, 'switcher 5 h saved at 84', 5000);
    ok(`keyboard: PageUp +10, ArrowRight +1 -> 16 % left (saved as 84 % used after the pause; right after the keys the state still had ${beforePause} %)`);
    // Mouse: a drag across the slider in many small moves; nothing is saved until the button is released, then once.
    const r = await app.evaluate(`(() => { const el = document.querySelector('#settings-limit-fiveHour-percent'); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.x, y: b.y + b.height / 2, w: b.width }; })()`);
    const xAt = (percent) => r.x + 7 + (r.w - 14) * percent / 99;
    const mouse = (type, x, buttons) => app.cdp('Input.dispatchMouseEvent', { type, x, y: r.y, button: 'left', buttons, clickCount: 1 });
    await mouse('mousePressed', xAt(20), 1);
    for (let i = 0; i <= 30; i++) { await mouse('mouseMoved', xAt(20 + i), 1); await sleep(8); }
    const midDrag = await savedPercent('alerts.limits.fiveHour');
    const draggedTo = Number(await app.evaluate(`document.querySelector('#settings-limit-fiveHour-percent').value`));
    if (midDrag !== 80) throw new Error(`the drag already saved ${midDrag}`);
    await mouse('mouseReleased', xAt(50), 0);
    await app.until(`window.mc.loadSnapshot().then((snap) => snap.state.settings.alerts.limits.fiveHour.percent === ${100 - draggedTo})`, `limit warning 5 h saved at ${draggedTo}`, 3000);
    if (Math.abs(draggedTo - 50) > 1) throw new Error(`dragged to ${draggedTo}, expected about 50`);
    ok(`mouse drag 20 -> ${draggedTo} % left: the state kept 80 % used during the drag and was saved on release`);
    const group = (id) => `[...document.querySelectorAll(${js(tid('settings-group'))})].find((g) => g.querySelector('#${id}'))`;
    await app.evaluate(`(() => { const g = ${group('settings-switch-fiveHour')}; g.id = 'switch-group'; g.scrollIntoView(); return true; })()`);
    await shoot(app, '7-settings-switcher.png', '#switch-group');
    await app.evaluate(`(() => { const g = ${group('settings-limits-resets')}; g.id = 'limits-group'; g.scrollIntoView(); return true; })()`);
    await shoot(app, '8-settings-limit-warnings.png', '#limits-group');
    await app.evaluate(`(() => { document.querySelector('#settings-limit-fiveHour-percent').focus(); document.querySelector('#limits-group').scrollIntoView(); return true; })()`);
    await key('ArrowRight', 39);
    await shoot(app, '9-slider-focused.png', '#limits-group');
    await app.evaluate(`(() => { document.querySelector(${js(tid('settings-content'))}).scrollTo({ top: 0 }); return true; })()`);
    await shoot(app, '10-settings-section.png', null);
    // The settings search finds the moved rows and leaves the keyboard navigation of the sections alone.
    await app.setValue(`${tid('settings-search')} input`, 'switcher');
    await app.until(`!!document.querySelector(${js(tid('settings-hit-providers.switch-enabled'))})`, 'search: switcher');
    await app.setValue(`${tid('settings-search')} input`, 'ostrzeżenia o limitach');
    await app.until(`!!document.querySelector(${js(tid('settings-hit-providers.limits-enabled'))})`, 'search: limit warnings');
    ok('settings search finds the switcher and the limit warnings');
    await shoot(app, '11-settings-search.png', null);
    await app.setValue(`${tid('settings-search')} input`, '');
    await app.evaluate(`document.querySelector(${js(`${tid('settings-nav')} [role=tab][aria-selected="true"]`)}).focus()`);
    const below = sections[sections.indexOf('Dostawcy i konta') + 1];
    if (!below) throw new Error('no section after Dostawcy i konta');
    await key('ArrowDown', 40);
    const afterDown = await app.evaluate(`document.querySelector(${js(tid('settings-content-title'))}).textContent`);
    if (afterDown !== below) throw new Error(`ArrowDown from Dostawcy i konta opened ${afterDown}, not ${below}`);
    ok(`the section navigation: ArrowDown from Dostawcy i konta opens ${below}`);
  } finally { main.close(); await app.close(); }
  console.log(`screenshots: ${shots}`);
} finally {
  server.close();
  removeScratch(root);
}
