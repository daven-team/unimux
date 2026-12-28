// Real-app check (1.1.2) of the first Claude login on a machine that had only Claude Desktop (Windows):
// A) Claude Desktop left an identity in ~/.claude.json without any Claude login, and 1.1.1 had adopted it as a hidden card.
//    The Claude Code page of Settings (no account, so no limit ring) has "Zaloguj się" and no second account to add. Adding one
//    is then opened from the store, for the sake of the leftover: a fake `claude` CLI prints the paste prompt, waits for the
//    pasted code and writes fake credentials into CLAUDE_CONFIG_DIR; the account is added (no "already added"), offered as
//    main, made main, and its limits show.
// B) No `claude` anywhere: the page has only "Zainstaluj". The install (a fake command copying the fake CLI into ~/.local/bin)
//    succeeds, its window goes on to the sign-in of Claude Code itself, and the page then names the account.
// Fake home, fake tokens, a local fake usage endpoint, cmd as the shell, PATH without the real CLI, MC_CLI_NO_REGISTRY=1.
// Run: npm run build:check && node scripts/verify-first-login-ui.mjs [shots dir]   (default: <tmp>/unimux-first-login-shots)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { launchApp, scratchRoot, sleep, sshState, writeState } from './ssh-ui-lib.mjs';
import { tid, tidStart } from './testids.mjs';
import { openUsageCard, USAGE_CARD } from './usage-rings-lib.mjs';

const js = JSON.stringify;

if (process.platform !== 'win32') throw new Error('Windows only (cmd fake CLI)');
const shots = process.argv[2] ?? join(tmpdir(), 'unimux-first-login-shots');
mkdirSync(shots, { recursive: true });
const EMAIL = 'maksy@example.com';
const CLI_VERSION = '2.1.99';
const shoot = async (app, name) => {
  await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const { data } = await app.cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
};
/** A stand-in for `claude`: version, auth status and an `auth login` that waits for a pasted code like the real one. */
const FAKE_CLAUDE = [
  '@echo off',
  'set "DIR=%CLAUDE_CONFIG_DIR%"',
  'set "CONF=%CLAUDE_CONFIG_DIR%\\.claude.json"',
  'if not defined CLAUDE_CONFIG_DIR set "DIR=%USERPROFILE%\\.claude"',
  'if not defined CLAUDE_CONFIG_DIR set "CONF=%USERPROFILE%\\.claude.json"',
  `if "%1"=="--version" ( echo ${CLI_VERSION} ^(Claude Code^) & exit /b 0 )`,
  'if not "%1"=="auth" exit /b 1',
  'if "%2"=="status" (',
  '  if exist "%DIR%\\.credentials.json" ( echo {"loggedIn":true,"email":"maksy@example.com","orgName":"Org"} ) else ( echo {"loggedIn":false} )',
  '  exit /b 0',
  ')',
  'if not "%2"=="login" exit /b 1',
  'echo Opening browser to sign in...',
  'set CODE=',
  'set /p CODE=Paste code here if prompted ^> ',
  'if not "%CODE%"=="fake-code#fake-state" ( echo Invalid code & exit /b 1 )',
  'if not exist "%DIR%" mkdir "%DIR%"',
  'echo {"claudeAiOauth":{"accessToken":"fake-access-maksy","refreshToken":"fake-refresh-maksy","expiresAt":9999999999999,"scopes":["user:inference"],"subscriptionType":"pro"}}> "%DIR%\\.credentials.json"',
  'echo {"oauthAccount":{"emailAddress":"maksy@example.com","accountUuid":"fake-uuid-maksy","organizationUuid":"fake-org-1","organizationName":"Org"}}> "%CONF%"',
  'echo Login successful.',
  'echo Your organization may apply global configuration to Claude Code.',
  'exit /b 0',
].join('\r\n');

const seen = [];
const server = createServer((req, res) => {
  seen.push({ path: req.url, auth: String(req.headers.authorization ?? '') });
  if (req.url !== '/usage') { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ five_hour: { utilization: 23, resets_at: new Date(Date.now() + 3_600_000).toISOString() }, seven_day: { utilization: 41, resets_at: new Date(Date.now() + 86_400_000).toISOString() } }));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const PATH = ['C:\\Windows\\System32', 'C:\\Windows', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0'];

async function launch(root, binDirs) {
  const state = sshState({ projectPath: join(root, 'project') });
  state.settings = { ...state.settings, showAiUsage: true, usageCollapsed: false, shell: 'cmd' };
  writeState(root, state);
  const probe = join(root, 'probe.ps1');
  writeFileSync(probe, '# empty profile for the CLI probe\r\n');
  // The newest version is the one of the fake CLI: the real registry would make the page offer an update instead of "connected".
  const versions = join(root, 'versions.json');
  writeFileSync(versions, js({ claude: CLI_VERSION }));
  return launchApp(root, {
    PATH: [...binDirs, ...PATH].join(';'), Path: null,
    MC_CLI_NO_REGISTRY: '1', MC_CLI_PROBE_PROFILE: probe, MC_PROVIDER_VERSIONS_FILE: versions,
    MC_USAGE_CLAUDE_URL: `http://127.0.0.1:${port}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `http://127.0.0.1:${port}/token`,
    MC_INSTALL_COMMAND_OVERRIDE: `copy /y "${join(root, 'fakesrc', 'claude.cmd')}" "${join(root, 'home', '.local', 'bin', 'claude.cmd')}"`,
    CLAUDE_CONFIG_DIR: null, CLAUDE_CODE_OAUTH_TOKEN: null, ANTHROPIC_API_KEY: null, CODEX_HOME: null,
  });
}

/** Puts the code the browser "showed" into the field of the sign-in window; the login terminal stays out of sight. */
async function pasteCode(app, viaKeys = false) {
  await app.until(`!!document.querySelector(${js(tid('signin-code'))})`, 'the field for the code', 30_000);
  await app.until(`document.querySelector(${js(tid('dialog-auth-status'))})?.textContent.includes('Dokończ logowanie w przeglądarce')`, 'the fake CLI asks for the code', 30_000);
  if (await app.evaluate(`!!document.querySelector(${js(`${tid('dialog-auth')} ${tid('auth-terminal')}`)})`)) throw new Error('the sign-in shows its terminal');
  // The field takes what the browser copy put around the code; as typed keys it must hold the keyboard focus on its own.
  if (!viaKeys) await app.click(tid('signin-code'));
  await app.cdp('Input.insertText', { text: viaKeys ? 'fake-code#fake-state' : '  fake-code#fake-state ' });
  await sleep(300);
  if (viaKeys) await app.press('Enter');
  else await app.click(tid('signin-code-send'));
}

/** No account, no ring: the first step is on the provider's page in Settings, and it is the only one there. */
async function openClaude(app, button, shot, press = true) {
  await app.until(`!!document.querySelector(${js(tid('rail-more'))})`, 'the rail');
  if (await app.evaluate(`!!document.querySelector(${js(tidStart('usage-ring-'))})`)) throw new Error('a limit ring without an account');
  await app.click(tid('titlebar-settings'));
  await app.until(`!!document.querySelector(${js(tid('settings-section-providers'))})`, 'settings');
  await app.click(tid('settings-section-providers'));
  await app.until(`!!document.querySelector(${js(tid('provider-open-claude'))})`, 'the provider list');
  await app.click(tid('provider-open-claude'));
  await app.until(`!!document.querySelector(${js(tid(button))})`, `the button ${button}`, 30_000);
  // A second account makes no sense before the first one, and red is for what went wrong.
  if (await app.evaluate(`!!document.querySelector(${js(`${tid('provider-account-add')}, ${tid('provider-detail-claude')} .ui-callout`)})`)) throw new Error('more than the first step on the page');
  await shoot(app, shot);
  if (press) await app.click(tid(button));
}

const card = (name) => `[...document.querySelectorAll(${js(USAGE_CARD)})].find((c) => c.textContent.includes('${name}'))`;
let failed = false;
// ── A: the Claude Desktop leftover ──
const rootA = scratchRoot('first-login');
try {
  const home = join(rootA, 'home');
  const data = join(rootA, 'data');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(join(rootA, 'fakebin'), { recursive: true });
  writeFileSync(join(rootA, 'fakebin', 'claude.cmd'), FAKE_CLAUDE);
  // What Claude Desktop leaves: an identity in ~/.claude.json, no Claude login in ~/.claude/.credentials.json.
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ numStartups: 2, oauthAccount: { emailAddress: EMAIL, accountUuid: 'fake-uuid-maksy', organizationUuid: 'fake-org-1', organizationName: 'Org' } }));
  // What 1.1.1 made of it: an adopted record (custody live) with an empty profile, never shown (signed out).
  const adopted = '12121212-1212-4121-8121-121212121212';
  mkdirSync(join(data, 'accounts', 'claude', adopted), { recursive: true });
  writeFileSync(join(data, 'accounts', 'accounts.json'), JSON.stringify({ version: 2, claude: [{ id: adopted, addedAt: 1, email: EMAIL, org: 'Org', accountUuid: 'fake-uuid-maksy', organizationUuid: 'fake-org-1', custody: 'live', family: 'live' }], live: { email: EMAIL, org: 'Org', accountUuid: 'fake-uuid-maksy', organizationUuid: 'fake-org-1', recordId: adopted } }));
  const app = await launch(rootA, [join(rootA, 'fakebin')]);
  try {
    await openClaude(app, 'provider-signin-claude', 'A1-signed-out.png', false);
    await app.evaluate(`(window.__mc.useStore.getState().setUi({ modal: { kind: 'auth', provider: 'claude', target: { type: 'new' } } }), true)`);
    await app.until(`document.querySelector(${js(tid('dialog-auth-title'))})?.textContent === 'Dodaj konto Claude'`, 'add account dialog');
    await pasteCode(app);
    await shoot(app, 'A2-code-pasted.png');
    // The adopted empty record had no saved login: no "signed out, the app kept its copy" notice for it.
    if (await app.evaluate(`document.body.textContent.includes('wylogowano z Claude Code')`)) throw new Error('a signed-out notice for a record without a login');
    try {
      await app.until(`!!document.querySelector(${js(tid('dialog-auth-make-main'))})`, 'offered as main', 30_000);
    } catch (error) {
      console.log(await app.evaluate(`document.querySelector(${js(tid('dialog-auth'))})?.textContent`));
      throw error;
    }
    if (await app.evaluate(`document.body.textContent.includes('już dodane')`)) throw new Error('"already added" shown');
    await shoot(app, 'A3-added-offer-main.png');
    await app.click(tid('dialog-auth-make-main'));
    await app.until(`document.body.textContent.includes('Claude Code używa teraz konta ${EMAIL}')`, 'made main', 30_000);
    // The rings are under Settings.
    await app.click(tid('settings-close'));
    await openUsageCard(app, 'claude');
    await app.until(`!!${card(EMAIL)}?.textContent.includes('Zostało 77%')`, 'limits of the new main account', 30_000);
    await shoot(app, 'A4-main-with-limits.png');
  } finally { await app.close(); }
  const stored = readFileSync(join(data, 'accounts', 'accounts.json'), 'utf8');
  if (/fake-access|fake-refresh/.test(stored)) throw new Error('accounts.json contains a token');
  const records = JSON.parse(stored).claude;
  if (records.length !== 1 || records[0].id === adopted || records[0].email !== EMAIL) throw new Error(`records: ${stored}`);
  const live = JSON.parse(readFileSync(join(home, '.claude', '.credentials.json'), 'utf8'));
  if (live.claudeAiOauth?.refreshToken !== 'fake-refresh-maksy') throw new Error('the new account is not the live login');
  console.log('OK A: first login over a Claude Desktop leftover');
} catch (error) { failed = true; console.error('FAIL A:', error.message); } finally { removeScratch(rootA); }

// ── B: no Claude Code installed ──
const rootB = scratchRoot('first-login-install');
try {
  const home = join(rootB, 'home');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  mkdirSync(join(rootB, 'fakesrc'), { recursive: true });
  writeFileSync(join(rootB, 'fakesrc', 'claude.cmd'), FAKE_CLAUDE);
  const app = await launch(rootB, []);
  try {
    await openClaude(app, 'provider-install-claude', 'B1-install-offered.png');
    await app.until(`!!document.querySelector(${js(tid('dialog-install-install'))}) && !document.querySelector(${js(tid('dialog-install-install'))}).disabled`, 'install window');
    await shoot(app, 'B2-install-window.png');
    await app.click(tid('dialog-install-install'));
    await app.until(`!!document.querySelector(${js(tid('dialog-install-login'))})`, 'install succeeded, login offered', 60_000);
    await shoot(app, 'B3-installed.png');
    await app.click(tid('dialog-install-login'));
    await app.until(`document.querySelector(${js(tid('dialog-auth-title'))})?.textContent === 'Zaloguj się do Claude' && !document.querySelector(${js(tid('dialog-install'))})`, 'the login of Claude Code itself', 15_000);
    await pasteCode(app, true);
    await app.until(`!document.querySelector(${js(tid('dialog-auth'))})`, 'signed in, the window closed', 30_000);
    await app.until(`document.querySelector(${js(tid('provider-detail-claude'))})?.textContent.includes('${EMAIL}')`, 'the page names the account', 30_000);
    await shoot(app, 'B4-signed-in-after-install.png');
  } finally { await app.close(); }
  const main = JSON.parse(readFileSync(join(home, '.claude', '.credentials.json'), 'utf8'));
  if (main.claudeAiOauth?.refreshToken !== 'fake-refresh-maksy') throw new Error('Claude Code itself is not signed in');
  console.log('OK B: installed from the page and signed in');
} catch (error) { failed = true; console.error('FAIL B:', error.message); } finally { removeScratch(rootB); server.close(); }

if (seen.some((r) => r.path !== '/usage')) { failed = true; console.error(`unexpected request: ${seen.map((r) => r.path).join(', ')}`); }
console.log(failed ? 'FAILED' : `OK; screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
