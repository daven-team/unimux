// Real-app check of the groups of accounts (1.3.1). A scratch home, fake tokens, a local stand-in for the usage endpoint and a
// scripted `claude` that notes who is signed in when it starts; never the real ~/.claude, ~/.codex or the app data folder.
// Checks: the app starts with the accounts read; a group is made in Settings and used: its first account becomes the one in use;
// a cell with a group of its own starts on an account of that group; while another agent works it is refused with the reason;
// with "sessions": "continue" the CLI gets the variable that lets open conversations go on; the choice in the menu of a cell.
// Run: npm run build:check && node scripts/verify-account-groups-ui.mjs [shots dir]   (default: <tmp>/unimux-account-groups-shots)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { launchApp, scratchRoot, sleep, sshState, writeState } from './ssh-ui-lib.mjs';
import { tid } from './testids.mjs';
import { openUsageCard, USAGE_CARD, USAGE_CARD_MENU } from './usage-rings-lib.mjs';

if (process.platform !== 'win32') { console.log('Claude accounts are switched on Windows only: nothing to check.'); process.exit(0); }
const js = JSON.stringify;
const shots = process.argv[2] ?? join(tmpdir(), 'unimux-account-groups-shots');
mkdirSync(shots, { recursive: true });
const ok = (text) => console.log(`OK ${text}`);
const check = (value, text, seen) => { if (!value) throw new Error(`${text}${seen === undefined ? '' : `: ${js(seen)}`}`); ok(text); };

const names = ['ala', 'ola', 'ewa'];
const idOf = (name) => `${String(names.indexOf(name) + 1).repeat(8)}-1111-4111-8111-111111111111`;
const who = (name) => ({ emailAddress: `${name}@example.com`, organizationName: 'Studio', accountUuid: `fake-uuid-${name}`, organizationUuid: 'fake-org' });
const login = (name) => ({ claudeAiOauth: { accessToken: `fake-access-${name}`, refreshToken: `fake-refresh-${name}`, expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'], subscriptionType: 'max' } });
const used = { ala: 40, ola: 10, ewa: 70 };
const server = createServer((req, res) => {
  const name = names.find((n) => String(req.headers.authorization ?? '').includes(`fake-access-${n}`));
  if (req.url !== '/usage' || !name) { res.writeHead(404); res.end(); return; }
  const at = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(js({ five_hour: { utilization: used[name], resets_at: at(2) }, seven_day: { utilization: 30, resets_at: at(72) } }));
});

const root = scratchRoot('account-groups');
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const [home, data, bin, project] = ['home', 'data', join('home', '.local', 'bin'), 'project'].map((dir) => join(root, dir));
  for (const dir of [join(home, '.claude'), join(data, 'accounts'), bin, project]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, '.claude', '.credentials.json'), js(login('ala')));
  writeFileSync(join(home, '.claude.json'), js({ oauthAccount: who('ala'), projects: {} }));
  const record = (name) => ({ email: `${name}@example.com`, org: 'Studio', accountUuid: `fake-uuid-${name}`, organizationUuid: 'fake-org' });
  writeFileSync(join(data, 'accounts', 'accounts.json'), js({
    version: 2, claude: names.map((name, i) => ({ id: idOf(name), addedAt: i + 1, ...record(name), ...(name === 'ala' ? { custody: 'live', family: 'live' } : { custody: 'app', family: 'own' }) })),
    live: { ...record('ala'), recordId: idOf('ala') },
  }));
  for (const name of names) {
    const dir = join(data, 'accounts', 'claude', idOf(name));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.credentials.json'), js(login(name)));
    writeFileSync(join(dir, '.claude.json'), js({ oauthAccount: who(name) }));
  }
  // `claude`: one line per start in starts.jsonl; the session "busy" says over its hook that a turn runs.
  const starts = join(root, 'starts.jsonl');
  const busy = '00000000-0000-4000-8000-000000000001';
  writeFileSync(join(bin, 'fake-claude.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.358 (Claude Code)'); process.exit(0); }
const after = (flag) => (args.indexOf(flag) >= 0 ? args[args.indexOf(flag) + 1] : undefined);
const id = after('--resume') ?? after('--session-id');
const signedIn = JSON.parse(readFileSync(${js(join(home, '.claude', '.credentials.json'))}, 'utf8')).claudeAiOauth.accessToken.replace('fake-access-', '');
appendFileSync(${js(starts)}, JSON.stringify({ id, signedIn, goesOn: process.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG ?? null }) + '\\n');
console.log('claude (stand-in): ' + signedIn);
const hooks = after('--settings') ? JSON.parse(readFileSync(after('--settings').replace(/^["']|["']$/g, ''), 'utf8')).hooks ?? {} : {};
const post = async (event) => {
  const hook = hooks[event]?.[0]?.hooks?.[0];
  const url = hook?.url ?? hook?.args?.find((a) => /^http/.test(a));
  if (url) await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(hook.headers ?? {}) }, body: JSON.stringify({ hook_event_name: event, session_id: id }) }).catch(() => undefined);
};
if (id === ${js(busy)}) { setTimeout(() => post('UserPromptSubmit'), 1000); process.stdin.on('data', (d) => { if (/done/.test(String(d))) void post('Stop'); }); }
process.stdin.resume();
setInterval(() => {}, 1 << 30);
`);
  writeFileSync(join(bin, 'claude.cmd'), `@"${process.execPath}" "%~dp0fake-claude.mjs" %*\r\n`);

  const cell = (id, name, n, extra = {}) => ({ id, profileId: 'claude', name, session: { cli: 'claude', id: `00000000-0000-4000-8000-00000000000${n}`, confirmed: true }, ...extra });
  const grid = (id, name, cells) => ({ id, name, color: '#60a5fa', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells });
  const state = sshState({ projectPath: project });
  state.profiles = [{ id: 'claude', name: 'Claude Code', cli: 'claude', args: '', color: '#d97757' }];
  state.projects[0].tabs = [grid('tab-a', 'Praca', [cell('c-busy', 'Zajęty', 1)]), grid('tab-b', 'Prywatne', [cell('c-own', 'Prywatny', 2, { accountGroup: 'g-home' })]), grid('tab-c', 'Inne', [cell('c-other', 'Inny', 3)])];
  state.projects[0].activeTabId = 'tab-c';
  state.settings = {
    ...state.settings, showAiUsage: true, usageCollapsed: false, usageIntervalMinutes: 15, alerts: { enabled: false }, backgroundLoad: 'visible',
    accountSwitch: { enabled: true, codex: false, fiveHour: { enabled: true, percent: 95 }, sevenDay: { enabled: true, percent: 98 }, mode: 'switch', cooldownMinutes: 15, target: {}, primary: {}, returnHome: false,
      groups: [{ id: 'g-home', provider: 'claude', name: 'Dom', accounts: ['ala@example.com'] }] },
  };
  writeState(root, state);
  const app = await launchApp(root, {
    MC_USAGE_CLAUDE_URL: `${base}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `${base}/token`, MC_USAGE_CODEX_URL: `${base}/codex`,
    CLAUDE_CONFIG_DIR: null, CLAUDE_CODE_OAUTH_TOKEN: null, ANTHROPIC_API_KEY: null, CODEX_HOME: null, CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: null,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  });
  const size = (width, height) => app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const shoot = async (name) => {
    await sleep(900);
    writeFileSync(join(shots, name), Buffer.from((await app.cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  };
  const theme = (value) => app.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, theme: ${js(value)} } } })), 0`);
  const looks = async (name) => {
    for (const [value, [w, h]] of [['dark', [1400, 900]], ['light', [1400, 900]], ['light', [800, 500]]]) { await theme(value); await size(w, h); await shoot(`${name}-${value}-${w}.png`); }
    await theme('dark'); await size(1400, 900);
  };
  const signedIn = () => JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).oauthAccount.emailAddress.split('@')[0];
  const started = () => (existsSync(starts) ? readFileSync(starts, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  const until = async (test, label, ms = 30_000) => { for (const end = Date.now() + ms; ; await sleep(200)) { if (test()) return; if (Date.now() > end) throw new Error(`timeout: ${label}: ${js(started())} ${signedIn()}`); } };
  const card = (name) => `[...document.querySelectorAll(${js(USAGE_CARD)})].find((c) => c.textContent.includes('${name}@example.com'))`;
  const has = (selector) => `!!document.querySelector(${js(selector)})`;
  const toTab = (id) => app.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, projects: s.projects.map((p) => ({ ...p, activeTabId: ${js(id)} })) })), 0`);
  try {
    await size(1400, 900);
    await until(() => started().some((s) => s.id.endsWith('3')), 'the first cell');
    check(started()[0].signedIn === 'ala' && started()[0].goesOn === null, 'a cell without a group starts on the account in use, and Claude Code asks as ever', started());

    // Settings: a group, its look and its use.
    await openUsageCard(app, 'claude');
    await app.until(names.map((name) => `!!${card(name)}`).join(' && '), 'the three accounts');
    await app.evaluate(`${card('ala')}.querySelector(${js(USAGE_CARD_MENU)}).click(), true`);
    await app.until(has(tid('usage-switcher-settings-claude')), 'the entry of the switching');
    await app.click(tid('usage-switcher-settings-claude'));
    await app.until(has(tid('account-group-add')), 'the groups in the settings');
    await app.click(tid('account-group-add'));
    await app.until(has(tid('dialog-account-group')), 'the editor');
    await app.click(tid('account-group-save'));
    await app.until(`document.querySelector(${js(tid('dialog-account-group'))}).textContent.includes('Wybierz co najmniej jedno konto')`, 'what is missing is said');
    await looks('1-editor-empty');
    await app.setValue(`${tid('dialog-account-group')} input:not([type]), ${tid('dialog-account-group')} input[type=text]`, 'Praca');
    const pick = (name) => app.evaluate(`(() => { const box = document.querySelector(${js(tid(`account-group-pick-${name}@example.com`))}); (box.matches('input') ? box : box.querySelector('input') ?? box).click(); return true; })()`);
    for (const name of ['ewa', 'ola']) await pick(name);
    await app.click(tid('account-group-up-ola@example.com'));
    await looks('2-editor');
    await app.click(tid('account-group-save'));
    await app.until(`!${has(tid('dialog-account-group'))}`, 'saved');
    const groups = await app.evaluate(`window.mc.loadSnapshot().then((snap) => snap.state.settings.accountSwitch.groups)`);
    const made = groups.find((g) => g.name === 'Praca');
    check(made && made.accounts.join() === 'ola@example.com,ewa@example.com', 'the group is saved with its accounts in the chosen order', groups);
    await app.click(tid(`account-group-use-${made.id}`));
    await app.until(has(tid('sessions-ask')), 'the question about the open conversations');
    await app.click(tid('sessions-ask'));
    await until(() => signedIn() === 'ola', 'the first account of the group in use');
    ok('"Używaj" puts the first account of the group in use');
    await app.until(`document.querySelector(${js(tid(`account-group-account-ola@example.com`))}).textContent.includes('w użyciu')`, 'the group says who works');
    await app.evaluate(`document.querySelector(${js(tid(`account-group-${made.id}`))}).scrollIntoView({ block: 'center' }), true`);
    await looks('3-groups');
    await app.click(tid('settings-close'));

    // A cell of another group: its account first, and a conversation that goes on after a switch.
    await app.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, accountSwitch: { ...s.settings.accountSwitch, sessions: 'continue' } } })), 0`);
    await sleep(500);
    await toTab('tab-b');
    await until(() => started().some((s) => s.id.endsWith('2')), 'the cell with a group');
    const own = started().find((s) => s.id.endsWith('2'));
    check(own.signedIn === 'ala' && signedIn() === 'ala', 'a cell with a group of its own starts on an account of that group', own);
    check(own.goesOn === '1', 'with "Idą dalej na nowym koncie" the CLI lets its conversation go on', own);

    // The menu of the cell.
    await app.click(tid('cell-menu-c-own'));
    await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((i) => i.textContent.includes('Więcej'))`, 'the menu of the cell');
    await shoot('4-cell-menu.png');
    await app.press('Escape');

    // The limits card names the group.
    await openUsageCard(app, 'claude');
    await sleep(500);
    await shoot('5-limits.png');
    await app.press('Escape');

    // Another agent works: nothing moves under it, and the reason is on the screen.
    await toTab('tab-a');
    await until(() => started().some((s) => s.id.endsWith('1')), 'the busy cell');
    const base1 = started().find((s) => s.id.endsWith('1'));
    ok(`the cell without a group started on ${base1.signedIn}`);
    await sleep(3000);
    await app.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, projects: s.projects.map((p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === 'tab-c' ? { ...t, cells: [...t.cells.map((c) => ({ ...c, id: 'c-new', session: { cli: 'claude', id: '00000000-0000-4000-8000-000000000004', confirmed: true }, accountGroup: ${js(signedInGroup(base1.signedIn, made.id))} }))] } : t)), activeTabId: 'tab-c' })) })), 0`);
    await app.until(`document.body.textContent.includes('Nic się nie uruchomiło')`, 'the refusal in the cell');
    check(!started().some((s) => s.id.endsWith('4')) && signedIn() === base1.signedIn, 'while another agent works, a cell that needs another account is refused and nothing moves', { started: started(), now: signedIn() });
    await looks('6-refused');
  } catch (error) { await shoot('error.png').catch(() => {}); throw error; } finally { await app.close(); }
  console.log(`screenshots: ${shots}`);
} finally {
  server.close();
  removeScratch(root);
}

/** The group that does not have `name`. */
function signedInGroup(name, work) { return name === 'ala' ? work : 'g-home'; }
