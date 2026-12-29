// The demo workspace of the README screenshots and the screen tour: everything scripts/capture-readme.mjs seeded before it
// became a module, plus the app launch and the CDP helpers of the scripts that drive it.
//
// Demo data (all in a temporary folder): an "Atlas storefront" project that is a scratch git repository, scripted stand-ins
// for the claude and codex commands (they print a fixed demo session, post status hooks and never contact a model), demo
// transcripts for the context meter, SSH hosts on the local test server scripts/ssh-test-server.mjs (status bar, SFTP and
// a fake shell), a second test server whose host key is not trusted yet (the connect card), a SQLite file, a local
// Postgres (scripts/pg-test-server.mjs) and Redis (scripts/redis-test-server.mjs), notes and snippets, and demo Claude and Codex
// accounts whose limits come from a local stand-in for the usage endpoints (MC_USAGE_*_URL).
//
//   const ws = await createDemoWorkspace({ language: 'en' });
//   const app = await launchDemoApp(ws, { extraEnv: { MC_FEATURES: 'agentMode=on' } });
//   ...; await app.quit(); await ws.stop();
//
// Later plans add their seeds inside createDemoWorkspace behind their feature switch (the app reads MC_FEATURES, extraEnv).
// The app gets a scratch home, so it never reads the real profile (~/.claude, ~/.codex, ~/.ssh, its appData).
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Redis } from 'ioredis';
import { scrubAppEnv } from './app-env.mjs';
import { freshUi } from './fresh-ui.mjs';
import { killTree, startTestServer, writeKnownHost } from './ssh-ui-lib.mjs';
import { ROOT, freePort, isMainPage, quitApp, sleep, spawnApp } from './real-app.mjs';
import { tid, tidStart } from './testids.mjs';
import { showTheme } from './tokens-lib.mjs';

const js = JSON.stringify;
export const isMac = process.platform === 'darwin';
/** The CDP modifier of the app's Mod key (2 Ctrl, 4 Meta). */
export const CTRL = isMac ? 4 : 2;
/** The page size of a capture at scale 1 (CSS pixels); setScale(s) keeps the physical size. */
export const WIDTH = 1600, HEIGHT = 1000;
/** A cell of a grid (CellView's root; its head, menu, body ... share the cell- prefix but carry no data-cell-id). */
export const CELL = `${tidStart('cell-')}[data-cell-id]`;
/** The tabs of files, notes and database views in the top strip (not grids, not Settings). */
export const FILE_TABS = ['file', 'db', 'note'].map((kind) => `${tidStart('workspace-tab-')}[data-kind="${kind}"]`).join(', ');
/** The store of the renderer (the test handle of main.tsx). */
export const STORE = 'window.__mc.useStore.getState()';

/**
 * Seeds the demo workspace in `root` (default: a new folder under MC_CAPTURE_ROOT or the OS temp folder) and starts its
 * servers. `language`: the app language of the seeded state (default 'en', what the README shows).
 * @returns {Promise<DemoWorkspace>}
 */
export async function createDemoWorkspace(opts = {}) {
  const language = opts.language ?? 'en';
  // Set MC_CAPTURE_ROOT to a generic path if your OS temp path contains a personal name.
  const temporaryBase = resolve(process.env.MC_CAPTURE_ROOT ?? tmpdir());
  mkdirSync(temporaryBase, { recursive: true });
  const root = opts.root ? resolve(opts.root) : mkdtempSync(join(temporaryBase, 'unimux-demo-'));
  mkdirSync(root, { recursive: true });
  const data = join(root, 'data'), project = join(root, 'atlas');
  // The app gets a scratch home as well, so it never reads the real profile (~/.claude, ~/.codex, ~/.ssh, its appData).
  const home = join(root, 'home');
  for (const dir of [data, project, join(project, 'src'), join(project, 'test'), join(project, 'data'), join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')]) mkdirSync(dir, { recursive: true });

  // ── the demo project ─────────────────────────────────────────────────────────
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'atlas-demo', private: true, type: 'module', scripts: { test: 'node --test', check: 'node --check src/catalog.mjs', 'test:e2e': 'node --test' } }, null, 2));
  writeFileSync(join(project, 'README.md'), [
    '# Atlas storefront',
    '',
    'A small product catalog shared by the storefront and API. **Six focused tests** cover filtering and price formatting.',
    '',
    '[Project checks](#project-checks) · [Browse the catalog source](src/catalog.mjs)',
    '',
    '## Catalog',
    '',
    '| Product | Category | Price |',
    '| --- | --- | ---: |',
    '| Orbit desk lamp | Lighting | $79 |',
    '| Folio notebook | Stationery | $12 |',
    '| Arc bookend | Workspace | $24 |',
    '',
    '> Keep the catalog API small. Review behavior beside the terminal before changing the implementation.',
    '',
    '## Quick start',
    '',
    '```javascript',
    "import { findProducts, formatPrice } from './src/catalog.mjs';",
    "console.log(findProducts('orbit'));",
    'console.log(formatPrice(79));',
    '```',
    '',
    '## Project checks',
    '',
    '- [x] Filter names and categories',
    '- [x] Format prices in USD',
    '- [ ] Review the next feature',
    '',
    'Run `npm test` to check filtering and price formatting.',
    '',
    '<details><summary>Preview sanitization fixture</summary>',
    '<p onclick="window.__markdownInjected=true">This text remains readable.</p>',
    '<script>window.__markdownInjected=true</script>',
    '<a href="javascript:window.__markdownInjected=true">Unsafe URL fixture</a>',
    '</details>',
    '',
  ].join('\n'));
  writeFileSync(join(project, 'src/catalog.mjs'), `/** A tiny catalog shared by the storefront and API. */
export const products = [
  { id: 'orbit', name: 'Orbit desk lamp', category: 'lighting', price: 79 },
  { id: 'folio', name: 'Folio notebook', category: 'stationery', price: 12 },
  { id: 'arc', name: 'Arc bookend', category: 'workspace', price: 24 },
];

export function findProducts(query, catalog = products) {
  const search = query.trim().toLowerCase();
  return catalog.filter(product =>
    product.name.toLowerCase().includes(search) ||
    product.category.toLowerCase().includes(search)
  );
}

export function formatPrice(amount) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
  }).format(amount);
}
`);
  writeFileSync(join(project, 'test/catalog.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findProducts, formatPrice } from '../src/catalog.mjs';
test('search finds a product by name', () => assert.equal(findProducts('orbit')[0].id, 'orbit'));
test('search is case insensitive', () => assert.equal(findProducts('FOLIO').length, 1));
test('search trims whitespace', () => assert.equal(findProducts(' arc ')[0].id, 'arc'));
test('search matches categories', () => assert.equal(findProducts('workspace').length, 1));
test('empty search returns the catalog', () => assert.equal(findProducts('').length, 3));
test('prices use US dollars', () => assert.equal(formatPrice(79), '$79.00'));
`);
  writeFileSync(join(project, 'inspect.mjs'), `import { products, formatPrice } from './src/catalog.mjs';
console.log('ATLAS / PRODUCT CATALOG\\n');
for (const p of products) console.log(p.name.padEnd(24) + formatPrice(p.price).padStart(8));
console.log('\\n3 products · 3 categories · USD');
`);
  writeFileSync(join(project, 'review.mjs'), `import { readFileSync } from 'node:fs';
const source = readFileSync('src/catalog.mjs', 'utf8');
console.log('ATLAS / SOURCE CHECK\\n');
console.log('Module:        src/catalog.mjs');
console.log('Exports:       ' + [...source.matchAll(/export (?:const|function) (\\w+)/g)].map(m => m[1]).join(', '));
console.log('Lines:         ' + source.trimEnd().split('\\n').length);
console.log('Dependencies:  JavaScript standard library');
console.log('\\nReady to review beside the terminal.');
`);
  // The demo project is a scratch git repository: a few commits (one merged branch) now, working-tree changes just before the git capture.
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Alex Demo', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex Demo', GIT_COMMITTER_EMAIL: 'alex@example.com' };
  writeFileSync(join(root, 'gitconfig'), '');
  function git(...args) { return execFileSync('git', args, { cwd: project, env: gitEnv, windowsHide: true, stdio: 'ignore' }); }
  let commitHours = 52;
  function commit(message, ...files) {
    git('add', ...files);
    const date = new Date(Date.now() - commitHours * 3600e3).toISOString(); commitHours -= 9;
    git('-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', 'commit', '-m', message, '--date', date);
  }
  git('init', '-q', '-b', 'main');
  commit('Add the product catalog module', 'package.json', 'src/catalog.mjs');
  commit('Cover catalog search and prices with tests', 'test/catalog.test.mjs');
  git('switch', '-q', '-c', 'feature/inspect');
  commit('Add a script that prints the catalog', 'inspect.mjs');
  git('switch', '-q', 'main');
  commit('Document the catalog in the README', 'README.md');
  git('merge', '-q', '--no-ff', '--no-edit', 'feature/inspect');
  commit('Add a source review script', 'review.mjs');
  // A CSV beside the code (not committed): the CSV table view.
  writeFileSync(join(project, 'data', 'orders.csv'), ['order_id,customer,product,quantity,total,status',
    ...Array.from({ length: 40 }, (_, i) => {
      const product = ['Orbit desk lamp', 'Folio notebook', 'Arc bookend'][i % 3];
      const price = [79, 12, 24][i % 3]; const quantity = 1 + (i * 7) % 4;
      return `${1001 + i},${['Northwind', 'Contoso', 'Fabrikam', 'Tailspin', 'Wingtip'][i % 5]},${product},${quantity},${(price * quantity).toFixed(2)},${['shipped', 'paid', 'shipped', 'returned', 'shipped'][i % 5]}`;
    })].join('\n') + '\n');

  // ── scripted stand-ins for the claude and codex commands ─────────────────────
  // They are found first (in ~/.local/bin of the scratch home), print a fixed demo session picked by the session id the app
  // resumes, post the status hooks a real Claude Code would (from the --settings file the app hands it) and stay open.
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  const sessions = {
    coordinator: { cli: 'claude', id: '5d0c1f6e-2b7a-4c11-9a3e-0f6d2c1b7a01' },
    review: { cli: 'codex', id: '019a2f4c-7d1e-7b20-8c55-3e9f1a6b2c02' },
    frontend: { cli: 'claude', id: '8b3e9a72-5c4d-4f0e-b1a6-7d2c9e0f3a03' },
  };
  const ESC = '\u001b';
  const c = (code, text) => `${ESC}[${code}m${text}${ESC}[0m`;
  // Lines stay within 36 columns: on Windows the scripted CLIs do not learn about a resize of their pseudo console, so they
  // never depend on the width of the cell.
  const demoScreens = {
    [sessions.coordinator.id]: {
      lines: [
        ` ${c('38;5;209', '✻')} ${c('1', 'Claude Code')}  ${c('2', 'demo session')}`,
        '',
        `${c('2', '>')} Add a category filter to the`,
        '  catalog and cover it with tests',
        '',
        `${c('38;5;209', '●')} I will add ${c('1', 'categories()')} to the`,
        '  catalog and two focused tests.',
        '',
        `${c('32', '●')} ${c('1', 'Read')}(src/catalog.mjs)`,
        `  ${c('2', '⎿  Read 20 lines')}`,
        '',
        `${c('32', '●')} ${c('1', 'Update')}(src/catalog.mjs)`,
        `  ${c('2', '⎿  Updated with 3 additions')}`,
        `     ${c('32', '+ export function categories() {')}`,
        `     ${c('32', '+   return [...set].sort();')}`,
        `     ${c('32', '+ }')}`,
        '',
      ],
      spin: { frames: ['✶', '✻', '✽', '✻'], line: `${c('38;5;209', '{s} Editing catalog.test.mjs…')} ${c('2', '(esc)')}` },
      hooks: [['prompt', {}], ['pre', { tool_name: 'Edit', tool_input: { file_path: 'test/catalog.test.mjs' } }]],
    },
    [sessions.frontend.id]: {
      lines: [
        ` ${c('38;5;209', '✻')} ${c('1', 'Claude Code')}  ${c('2', 'demo session')}`,
        '',
        `${c('2', '>')} Check the storefront build`,
        '  before the review',
        '',
        `${c('38;5;209', '●')} The catalog changed, so I will`,
        '  run the test suite first.',
        '',
        `${c('33', '●')} ${c('1', 'Bash')}(node --test)`,
        '',
        ` ${c('1', 'Do you want to run this command?')}`,
        '   node --test',
        '',
        ` ${c('36', '❯ 1. Yes')}`,
        '   2. Yes, and do not ask again',
        '   3. No, tell Claude what to do',
      ],
      hooks: [['prompt', {}], ['permission', { tool_name: 'Bash', tool_input: { command: 'node --test' } }]],
    },
    [sessions.review.id]: {
      lines: [
        `${c('1', '>_ Codex')}  ${c('2', 'demo session')}`,
        '',
        `${c('36', '›')} Review the catalog module for`,
        '  edge cases',
        '',
        `${c('1', '• Reviewed')} src/catalog.mjs and its`,
        '  tests',
        '',
        `  1. ${c('1', 'formatPrice')} accepts negative`,
        '     amounts without a check.',
        `  2. A ${c('1', 'price: 24.5')} test would pin`,
        '     the rounding.',
        `  3. ${c('32', 'No blocking issues.')}`,
        '',
        `${c('2', '─ Worked for 1m 12s ─────────────')}`,
        '',
        `${c('36', '›')} ${c('2', 'Ask Codex to do anything')}`,
      ],
      hooks: [],
    },
  };
  writeFileSync(join(bin, 'demo-sessions.json'), JSON.stringify(demoScreens));
  writeFileSync(join(bin, 'demo-agent.mjs'), `// Scripted stand-in for "${'claude'}" / "codex" in README screenshots: prints a fixed demo session, never calls a model.
import { readFileSync } from 'node:fs';
const [cli, ...args] = process.argv.slice(2);
if (args.includes('--version')) { console.log(cli === 'claude' ? '2.1.120 (Claude Code)' : 'codex-cli 0.60.0'); process.exit(0); }
// --demo-wait (a profile argument of the screen tour): stays silent, so the cell keeps its start card.
if (args.includes('--demo-wait')) { setInterval(() => {}, 1 << 30); await new Promise(() => {}); }
const screens = JSON.parse(readFileSync(new URL('./demo-sessions.json', import.meta.url), 'utf8'));
const after = (flag) => (args.indexOf(flag) >= 0 ? args[args.indexOf(flag) + 1] : undefined);
const id = cli === 'claude' ? after('--resume') ?? after('--session-id') : after('resume');
const screen = screens[id] ?? { lines: [cli + ' (demo)'], hooks: [] };
// The whole screen at once; a working session animates its spinner line like the real CLI.
let frame = 0;
const spinLine = () => screen.spin.line.replace('{s}', screen.spin.frames[frame % screen.spin.frames.length]);
const draw = () => process.stdout.write('\\u001b[2J\\u001b[3J\\u001b[H' + [...screen.lines, ...(screen.spin ? [spinLine()] : [])].join('\\r\\n'));
draw();
process.stdout.on('resize', draw);
if (screen.spin) setInterval(() => { frame++; draw(); }, 700);
// The status hooks of the app's --settings file: the same requests a real Claude Code posts.
const settingsAt = args.indexOf('--settings');
if (settingsAt >= 0 && screen.hooks.length) {
  const file = args[settingsAt + 1].replace(/^["']|["']$/g, '');
  const hooks = JSON.parse(readFileSync(file, 'utf8')).hooks ?? {};
  const names = { prompt: 'UserPromptSubmit', pre: 'PreToolUse', permission: 'PermissionRequest', stop: 'Stop' };
  for (const [event, body] of screen.hooks) {
    const hook = hooks[names[event]]?.[0]?.hooks?.[0];
    const url = hook?.url ?? hook?.args?.find((a) => /^http/.test(a));
    if (!url) continue;
    await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(hook.headers ?? {}) }, body: JSON.stringify({ hook_event_name: names[event], session_id: id, ...body }) }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
  }
}
process.stdin.resume();
setInterval(() => {}, 1 << 30);
`);
  for (const cli of ['claude', 'codex']) {
    if (process.platform === 'win32') writeFileSync(join(bin, `${cli}.cmd`), `@"${process.execPath}" "%~dp0demo-agent.mjs" ${cli} %*\r\n`);
    else { writeFileSync(join(bin, cli), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/demo-agent.mjs" ${cli} "$@"\n`); chmodSync(join(bin, cli), 0o755); }
  }
  // Demo transcripts: only token counts and the model, which is all the context meter reads.
  const claudeTranscript = (tokens, model) => [
    { type: 'user', sessionId: 'x', message: { role: 'user', content: 'demo' } },
    { type: 'assistant', message: { model, usage: { input_tokens: 12, cache_creation_input_tokens: 2048, cache_read_input_tokens: tokens - 2560, output_tokens: 500 } } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n';
  const claudeDir = join(home, '.claude', 'projects', 'atlas-demo');
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(join(claudeDir, `${sessions.coordinator.id}.jsonl`), claudeTranscript(64_400, 'claude-opus-4-5'));
  writeFileSync(join(claudeDir, `${sessions.frontend.id}.jsonl`), claudeTranscript(151_000, 'claude-sonnet-4-5'));
  const today = new Date();
  const codexDir = join(home, '.codex', 'sessions', String(today.getFullYear()), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0'));
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(join(codexDir, `rollout-${today.toISOString().slice(0, 19).replace(/:/g, '-')}-${sessions.review.id}.jsonl`), [
    { type: 'turn_context', payload: { model: 'gpt-5-codex' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 150_000, output_tokens: 7_800, total_tokens: 157_800 }, model_context_window: 272_000 } } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');

  // Demo AI accounts for the limit rings (fake tokens; their limits come from the local usage stand-in below).
  // Claude: alex is signed in to Claude Code (main), sam and robin are saved accounts; Codex: jordan.
  const claudeLogin = (name, plan, tier) => ({ claudeAiOauth: { accessToken: `fake-access-${name}`, refreshToken: `fake-refresh-${name}`, expiresAt: Date.now() + 30 * 86_400_000, scopes: ['user:inference'], subscriptionType: plan, rateLimitTier: tier } });
  const claudeWho = (name, org) => ({ emailAddress: `${name}@example.com`, organizationName: org, accountUuid: `demo-uuid-${name}`, organizationUuid: `demo-org-${name}` });
  const claudeAccounts = [
    { name: 'alex', org: 'Alex Demo', plan: 'max', tier: 'default_claude_max_5x', id: '6f1d2c3b-1a2b-4c3d-8e4f-000000000001', custody: 'live', family: 'live' },
    { name: 'sam', org: 'Atlas', plan: 'team', tier: 'default_claude_max_5x', id: '6f1d2c3b-1a2b-4c3d-8e4f-000000000002', custody: 'app', family: 'own' },
    { name: 'robin', org: 'Robin Demo', plan: 'pro', tier: 'default_claude_ai', id: '6f1d2c3b-1a2b-4c3d-8e4f-000000000003', custody: 'app', family: 'own' },
  ];
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify(claudeLogin('alex', 'max', 'default_claude_max_5x')));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: claudeWho('alex', 'Alex Demo'), projects: {} }));
  mkdirSync(join(data, 'accounts'), { recursive: true });
  writeFileSync(join(data, 'accounts', 'accounts.json'), JSON.stringify({
    version: 2,
    claude: claudeAccounts.map((a, i) => ({ id: a.id, addedAt: i + 1, email: `${a.name}@example.com`, org: a.org, accountUuid: `demo-uuid-${a.name}`, organizationUuid: `demo-org-${a.name}`, custody: a.custody, family: a.family })),
    live: { email: 'alex@example.com', org: 'Alex Demo', accountUuid: 'demo-uuid-alex', organizationUuid: 'demo-org-alex', recordId: claudeAccounts[0].id },
  }));
  for (const a of claudeAccounts) {
    const dir = join(data, 'accounts', 'claude', a.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify(claudeLogin(a.name, a.plan, a.tier)));
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: claudeWho(a.name, a.org) }));
  }
  {
    const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claim = { 'https://api.openai.com/auth': { chatgpt_user_id: 'user-jordan', chatgpt_account_id: 'ws-jordan', chatgpt_plan_type: 'plus' } };
    writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: `h.${b64({ email: 'jordan@example.com', ...claim })}.s`, access_token: `h.${b64({ exp: Math.floor(Date.now() / 1000) + 30 * 86_400, name: 'jordan', ...claim })}.s`, refresh_token: 'fake-refresh-jordan', account_id: 'ws-jordan' }, last_refresh: new Date().toISOString() }));
  }

  // ── servers: SSH (status bar, SFTP, a fake shell), a second SSH server with an untrusted key, Postgres, Redis ──────────
  const remote = join(root, 'remote');
  const remoteHome = join(remote, 'home', 'alice');
  for (const dir of ['site/assets/img', 'site/assets/css', 'site/include', 'logs', 'backups', '.config']) mkdirSync(join(remoteHome, dir), { recursive: true });
  mkdirSync(join(remote, 'etc', 'nginx', 'sites-enabled'), { recursive: true });
  const remoteFiles = {
    'site/index.html': '<!doctype html>\n<title>Atlas storefront</title>\n<link rel="stylesheet" href="assets/css/site.css">\n<h1>Atlas</h1>\n',
    'site/assets/css/site.css': 'body { font: 16px/1.5 system-ui; margin: 0 auto; max-width: 72rem; }\n',
    'site/robots.txt': 'User-agent: *\nAllow: /\n',
    'site/catalog.json': JSON.stringify({ products: 3, updated: '2026-10-20' }, null, 2) + '\n',
    'logs/access.log': Array.from({ length: 400 }, (_, i) => `127.0.0.1 - - [20/Oct/2026:10:${String(i % 60).padStart(2, '0')}:00 +0000] "GET /catalog HTTP/1.1" 200 ${512 + i}`).join('\n') + '\n',
    'logs/error.log': '[warn] upstream response buffered to a temporary file\n',
    'backups/atlas-2026-10-19.sql.gz': 'x'.repeat(48_000),
    'backups/atlas-2026-10-20.sql.gz': 'x'.repeat(51_000),
    'deploy.sh': '#!/bin/sh\nset -e\nrsync -a site/ /var/www/atlas/\n',
    '.bashrc': 'export EDITOR=vim\n',
    'notes.md': '# Server notes\n\n- nginx reloads on deploy\n',
  };
  for (const [file, text] of Object.entries(remoteFiles)) writeFileSync(join(remoteHome, file), text);
  writeFileSync(join(remote, 'etc', 'nginx', 'nginx.conf'), 'events {}\nhttp { include sites-enabled/*; }\n');
  const sshServer = await startTestServer(['--no-auth', '--bar', 'debian', '--sftp-root', remote, '--sftp-home', '/home/alice', '--shell-root', remote, '--shell-home', '/home/alice']);
  const newServer = await startTestServer(['--no-auth']);
  const servers = [sshServer, newServer];
  const startJsonServer = (script, args) => new Promise((resolveServer, reject) => {
    const server = spawn(process.execPath, [script, ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`${script} did not start`)), 30000);
    server.once('exit', (code) => { clearTimeout(timer); reject(new Error(`${script} exited (${code})`)); });
    server.stdout.on('data', (d) => { buf += d; const nl = buf.indexOf('\n'); if (nl >= 0) { clearTimeout(timer); resolveServer({ ...JSON.parse(buf.slice(0, nl)), stop: () => killTree(server.pid) }); } });
  });
  const pgSeed = `
CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, country text NOT NULL, created_at date NOT NULL DEFAULT current_date);
CREATE TABLE products (id serial PRIMARY KEY, sku text UNIQUE NOT NULL, name text NOT NULL, category text NOT NULL, price numeric(8,2) NOT NULL, stock int NOT NULL);
CREATE TABLE orders (id serial PRIMARY KEY, customer_id int REFERENCES customers(id), product_id int REFERENCES products(id), quantity int NOT NULL, status text NOT NULL, ordered_at timestamp NOT NULL);
CREATE INDEX orders_by_customer ON orders(customer_id);
CREATE VIEW order_totals AS SELECT o.id, c.name AS customer, p.name AS product, o.quantity * p.price AS total FROM orders o JOIN customers c ON c.id = o.customer_id JOIN products p ON p.id = o.product_id;
INSERT INTO customers (name, country, created_at) VALUES ('Northwind', 'US', '2026-01-12'), ('Contoso', 'DE', '2026-02-03'), ('Fabrikam', 'PL', '2026-03-21'), ('Tailspin', 'FR', '2026-04-08'), ('Wingtip', 'ES', '2026-05-30'), ('Litware', 'PT', '2026-06-14');
INSERT INTO products (sku, name, category, price, stock) VALUES ('ORB-01', 'Orbit desk lamp', 'lighting', 79.00, 42), ('FOL-02', 'Folio notebook', 'stationery', 12.00, 310), ('ARC-03', 'Arc bookend', 'workspace', 24.00, 88), ('LUM-04', 'Lumen strip', 'lighting', 35.50, 64), ('DOT-05', 'Dot grid pad', 'stationery', 6.90, 520), ('RIM-06', 'Rim cable tray', 'workspace', 18.00, 0), ('NOD-07', 'Node desk shelf', 'workspace', 129.00, 12), ('GLO-08', 'Glow night light', 'lighting', 22.00, 140), ('INK-09', 'Inkwell pen set', 'stationery', 15.50, 75), ('PAD-10', 'Felt desk pad', 'workspace', 32.00, 58), ('BEA-11', 'Beam floor lamp', 'lighting', 149.00, 9), ('TAB-12', 'Tab dividers', 'stationery', 4.20, 800);
INSERT INTO orders (customer_id, product_id, quantity, status, ordered_at) SELECT 1 + ((n * n + n / 4) % 6), 1 + ((n * 7) % 12), 1 + (n % 4), (ARRAY['paid','shipped','shipped','returned','paid'])[1 + (n % 5)], timestamp '2026-10-01 09:00' + n * interval '7 hours' FROM generate_series(1, 120) AS n;
`;
  const pg = await startJsonServer('scripts/pg-test-server.mjs', ['--sql', pgSeed]);
  servers.push(pg);
  const redis = await startJsonServer('scripts/redis-test-server.mjs', []);
  servers.push(redis);
  {
    const client = new Redis({ host: '127.0.0.1', port: redis.port, lazyConnect: true, maxRetriesPerRequest: 1 });
    await client.connect();
    const products = [['orb-01', 'Orbit desk lamp', '79.00', '42'], ['fol-02', 'Folio notebook', '12.00', '310'], ['arc-03', 'Arc bookend', '24.00', '88'], ['lum-04', 'Lumen strip', '35.50', '64'], ['bea-11', 'Beam floor lamp', '149.00', '9']];
    for (const [sku, name, price, stock] of products) await client.hset(`catalog:product:${sku}`, { name, price, stock, currency: 'USD' });
    await client.zadd('catalog:bestsellers', 412, 'fol-02', 318, 'orb-01', 177, 'arc-03', 96, 'lum-04', 41, 'bea-11');
    await client.rpush('queue:emails', 'order-1001-confirmation', 'order-1002-confirmation', 'order-1003-shipped');
    await client.sadd('catalog:categories', 'lighting', 'stationery', 'workspace');
    for (let i = 0; i < 6; i++) await client.set(`session:${(0x7f3a10 + i * 4099).toString(16)}`, JSON.stringify({ user: 1001 + i, cart: i % 3, locale: 'en-US' }), 'EX', 1800 + i * 300);
    await client.set('stats:visits:2026-10-24', '18342');
    await client.xadd('events:orders', '*', 'type', 'created', 'order', '1001');
    await client.xadd('events:orders', '*', 'type', 'paid', 'order', '1001');
    client.disconnect();
  }
  // A local stand-in for the Claude and Codex usage endpoints (the app reads them through MC_USAGE_*_URL, check build only), so the
  // limit rings show demo accounts without contacting Anthropic or OpenAI. The answer follows the fake bearer token.
  const usagePercents = { alex: [38, 61], sam: [12, 24], robin: [83, 47], jordan: [22, 9] };
  const usageServer = createHttpServer((req, res) => {
    const auth = String(req.headers.authorization ?? '');
    let jwtName;
    try { jwtName = JSON.parse(Buffer.from(auth.replace(/^Bearer /, '').split('.')[1] ?? '', 'base64url').toString('utf8')).name; } catch { /* a Claude token */ }
    const name = Object.keys(usagePercents).find((n) => auth.includes(`fake-access-${n}`) || jwtName === n) ?? 'alex';
    const [five, seven] = usagePercents[name];
    res.setHeader('content-type', 'application/json');
    if (req.url === '/claude/usage') {
      // The account in use also has a weekly limit of one model and paid usage beyond the plan.
      const more = name === 'alex' ? { seven_day_opus: { utilization: 44, resets_at: new Date(Date.now() + 3.2 * 86_400_000).toISOString() }, extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 900, utilization: 18 } } : {};
      res.end(JSON.stringify({ ...more, five_hour: { utilization: five, resets_at: new Date(Date.now() + 2.4 * 3_600_000).toISOString() }, seven_day: { utilization: seven, resets_at: new Date(Date.now() + 3.2 * 86_400_000).toISOString() } }));
    } else if (req.url === '/codex') {
      res.end(JSON.stringify({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: five, limit_window_seconds: 18_000, reset_after_seconds: 3 * 3600 }, secondary_window: { used_percent: seven, limit_window_seconds: 604_800, reset_after_seconds: 4 * 86_400 } } }));
    } else { res.writeHead(404); res.end('{}'); }
  });
  await new Promise((resolveListen) => usageServer.listen(0, '127.0.0.1', resolveListen));
  servers.push({ stop: () => usageServer.close() });
  const usageBase = `http://127.0.0.1:${usageServer.address().port}`;
  const stopServers = () => { for (const server of servers) server.stop(); };
  process.on('exit', stopServers);
  writeKnownHost(root, sshServer);
  // A SQLite file for the database panel.
  const shopFile = join(root, 'shop.sqlite');
  {
    const db = new DatabaseSync(shopFile);
    db.exec(`
    CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL, price REAL NOT NULL, stock INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE reviews (id INTEGER PRIMARY KEY, product_id INTEGER REFERENCES products(id), rating INTEGER, body TEXT);
    CREATE INDEX reviews_by_product ON reviews(product_id);
    CREATE VIEW low_stock AS SELECT sku, name, stock FROM products WHERE stock < 50;
    INSERT INTO products (sku, name, category, price, stock) VALUES ('ORB-01', 'Orbit desk lamp', 'lighting', 79, 42), ('FOL-02', 'Folio notebook', 'stationery', 12, 310), ('ARC-03', 'Arc bookend', 'workspace', 24, 88), ('LUM-04', 'Lumen strip', 'lighting', 35.5, 64), ('DOT-05', 'Dot grid pad', 'stationery', 6.9, 520), ('RIM-06', 'Rim cable tray', 'workspace', 18, 0);
    INSERT INTO reviews (product_id, rating, body) VALUES (1, 5, 'Warm light, sturdy base'), (1, 4, 'Great lamp, short cable'), (2, 5, 'Paper takes ink well'), (3, 3, 'Heavier than expected'), (5, 4, NULL);
  `);
    db.close();
  }

  // ── state.json ───────────────────────────────────────────────────────────────
  const now = Date.now();
  const sshHost = (label, address, port, group, tags, color, extra = {}) => ({ id: randomUUID(), label, address, port, username: 'alice', ...(group ? { group } : {}), ...(tags ? { tags } : {}), ...(color ? { color } : {}), createdAt: now, updatedAt: now, ...extra });
  const hosts = {
    web1: sshHost('web-1', '127.0.0.1', sshServer.port, 'production', ['web', 'nginx'], '#60a5fa'),
    web2: sshHost('web-2', '127.0.0.1', sshServer.port, 'production', ['web', 'nginx'], '#60a5fa'),
    db1: sshHost('db-1', '127.0.0.1', sshServer.port, 'production', ['postgres'], '#f59e0b'),
    stagingWeb: sshHost('staging-web', 'stg-web.example.com', 22, 'staging', ['web'], '#a78bfa'),
    stagingDb: sshHost('staging-db', 'stg-db.example.com', 22, 'staging', ['postgres'], '#a78bfa'),
    build: sshHost('build-box', 'build.example.com', 22, null, ['ci'], '#10b981', { theme: 'fjord' }),
    backup: sshHost('backup-1', '127.0.0.1', newServer.port, 'production', ['backups'], '#f472b6'),
  };
  const grid = (cols, rows, areas) => ({ cols, rows, areas: areas.map(([col, row, colSpan = 1, rowSpan = 1]) => ({ col, row, colSpan, rowSpan })) });
  const layout2x2 = grid(2, 2, [[0, 0], [1, 0], [0, 1], [1, 1]]);
  // The agents grid: three agents on top, a shell and an SSH session below.
  const agentCells = [
    { id: 'readme-claude-coordinator', name: 'Coordinator', profileId: 'claude', session: { cli: 'claude', id: sessions.coordinator.id, confirmed: true } },
    { id: 'readme-codex-review', name: 'API review', profileId: 'codex', session: { cli: 'codex', id: sessions.review.id, confirmed: true } },
    { id: 'readme-claude-frontend', name: 'Storefront', profileId: 'claude', color: '#f59e0b', session: { cli: 'claude', id: sessions.frontend.id, confirmed: true } },
    { id: 'readme-agents-tests', name: 'Tests', profileId: 'shell' },
    { id: randomUUID(), profileId: 'shell', ssh: { hostId: hosts.web1.id } },
  ];
  const agentsLayout = grid(6, 2, [[0, 0, 2], [2, 0, 2], [4, 0, 2], [0, 1, 2], [2, 1, 4]]);
  const cells = ['Tests', 'Catalog', 'Syntax check', 'Source review'].map((name, i) => ({ id: `readme-shell-${i}`, name, profileId: 'shell', color: ['#10b981', '#60a5fa', '#c084fc', '#fbbf24'][i] }));
  const demoProject = { id: 'atlas', name: 'Atlas storefront', path: project, color: '#60a5fa', icon: { kind: 'emoji', value: '🌐' }, archive: [], activeTabId: 'agents', tabs: [
    { id: 'agents', name: 'Agents', layout: agentsLayout, cells: agentCells },
    { id: 'development', name: 'Development', layout: layout2x2, cells },
    // SSH sessions: one connected with its status bar, one on a server whose host key is not trusted yet (the connect card).
    { id: 'logs', name: 'Logs', layout: grid(2, 1, [[0, 0], [1, 0]]), cells: [
      { id: randomUUID(), profileId: 'shell', ssh: { hostId: hosts.web2.id } },
      { id: randomUUID(), profileId: 'shell', ssh: { hostId: hosts.backup.id } },
    ] },
  ] };
  const notes = [
    { id: 'note-release', name: 'Release checklist', projectId: 'atlas', pinned: true, updatedAt: now - 3600e3, text: '# Release checklist #release\n\n- [x] Tests pass on Windows and macOS\n- [x] Update the changelog\n- [ ] Tag the release\n- [ ] Announce in #storefront\n\n```sh\nnpm test && npm run build\n```\n' },
    { id: 'note-api', name: 'Catalog API ideas', projectId: 'atlas', updatedAt: now - 86400e3, text: '# Catalog API ideas #api #backlog\n\n- Filter by **category** and price range\n- Load large catalogs page by page\n- Cache `formatPrice` per locale\n' },
    { id: 'note-standup', name: 'Standup 2026-10-24', updatedAt: now - 7200e3, text: '# Standup #daily\n\n- Coordinator finished the category filter\n- Review the API notes from Codex\n- [ ] Pair on the storefront build\n' },
    { id: 'note-servers', name: 'Server access', updatedAt: now - 3 * 86400e3, text: '# Server access #ops\n\nweb-1 and web-2 serve the storefront, db-1 runs Postgres.\n' },
  ];
  const snippets = [
    { id: 'review', name: 'Review changes', icon: '🔎', color: '#60a5fa', tags: ['review'], pinned: true, text: 'Review the diff on {{branch}}. Focus on {{focus:correctness and missing tests}}.', autoSend: false },
    { id: 'test', name: 'Add focused tests', icon: '🧪', color: '#10b981', tags: ['tests'], text: 'Add focused tests for {{area}} in {{project}}.', autoSend: false },
    { id: 'plan', name: 'Plan the next step', icon: '📋', color: '#c084fc', tags: ['planning'], text: 'Explain the next implementation step before editing.', autoSend: false },
  ];
  const dbConnection = (patch) => ({ id: randomUUID(), host: '127.0.0.1', port: 0, user: '', tls: 'disable', ssh: null, readOnly: false, createdAt: now, updatedAt: now, ...patch });
  const dbConnections = [
    dbConnection({ kind: 'postgres', name: 'atlas (local)', port: pg.port, user: 'postgres', database: 'postgres', group: 'Local' }),
    dbConnection({ kind: 'redis', name: 'cache (local)', port: redis.port, group: 'Local' }),
    dbConnection({ kind: 'sqlite', name: 'shop.sqlite', path: shopFile, host: '', group: 'Files' }),
    // Listed only (never opened): a tunnel through db-1 and a MariaDB server.
    dbConnection({ kind: 'postgres', name: 'atlas (production)', port: 5432, user: 'atlas', database: 'atlas', tls: 'require', readOnly: true, ssh: { hostId: hosts.db1.id, dbHost: '127.0.0.1', dbPort: 5432 }, group: 'Production' }),
    dbConnection({ kind: 'mysql', name: 'legacy shop', host: 'shop-db.example.com', port: 3306, user: 'shop', database: 'shop', flavor: 'mariadb', tls: 'prefer', readOnly: true, group: 'Production' }),
  ];
  const appState = {
    version: 1, activeProjectId: 'atlas', sshHosts: Object.values(hosts), notes, dbConnections, dbGroupColors: { Production: '#ef4444', Local: '#10b981' },
    sftp: { localPath: project, remotePaths: { [hosts.web1.id]: '/home/alice' } },
    projects: [demoProject,
      { id: 'design', name: 'Design system', path: project, color: '#c084fc', icon: { kind: 'emoji', value: '🎨' }, tabs: [], archive: [], activeTabId: null },
      { id: 'api', name: 'Catalog API', path: project, color: '#10b981', icon: { kind: 'emoji', value: '⚡' }, tabs: [], archive: [], activeTabId: null }],
    profiles: [{ id: 'claude', name: 'Claude Code', cli: 'claude', args: '', color: '#d97757' }, { id: 'codex', name: 'Codex', cli: 'codex', args: '', color: '#10a37f' }, { id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#7a7a7a' }],
    snippets,
    presets: [{ id: 'review-team', name: 'Review team', layout: layout2x2, cells: ['Coordinator', 'Frontend', 'Backend', 'Tests'].map((name, i) => ({ name, profileId: i % 2 ? 'codex' : 'claude', role: i ? 'worker' : 'coordinator', worktree: false, prompt: ['Plan and coordinate the review.', 'Review the storefront accessibility.', 'Review catalog validation.', 'Check edge cases and tests.'][i] })) }],
    settings: { language, appearance: { theme: 'dark' }, agentModeIntroDismissed: true, fontSize: 13, notifications: false, showAiUsage: false, usageCollapsed: false, usageIntervalMinutes: 15,
      accountSwitch: { enabled: true, codex: false, fiveHour: { enabled: true, percent: 95 }, sevenDay: { enabled: true, percent: 98 }, mode: 'switch', cooldownMinutes: 15, target: {}, primary: { claude: 'alex@example.com' }, returnHome: true },
      shell: process.platform === 'win32' ? 'cmd' : 'bash', lastProfileId: 'claude', sidePanels: { monitor: true } },
    sidebarCollapsed: false, snippetsOpen: false, notesOpen: false, sidebarWidth: 230, snippetsWidth: 260,
  };
  writeFileSync(join(data, 'state.json'), JSON.stringify(appState));

  // ── the app's environment (launchDemoApp adds MC_OFFSCREEN, MC_DEBUG_PORT and the extra variables) ─────────────────
  const env = { ...process.env, MC_DATA_DIR: data, MC_USAGE_CLAUDE_URL: `${usageBase}/claude/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `${usageBase}/claude/token`, MC_USAGE_CODEX_URL: `${usageBase}/codex`, USERPROFILE: home, HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') };
  scrubAppEnv(env); // never the real login folders or tokens
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${bin}${delimiter}${env[pathKey] ?? ''}`;
  // GitHub: a stand-in gh, signed out (where.exe exits 1 for "auth token"), so the real one never answers with the user's own
  // sign-in: it reads the Windows Credential Manager even with a scratch config folder.
  if (process.platform === 'win32') copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), join(bin, 'gh.exe'));
  else { writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'gh'), 0o755); }
  env.GH_CONFIG_DIR = join(home, 'gh');
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_HOST']) delete env[key];
  env.CLAUDE_CONFIG_DIR = null; // the login of the demo is in ~/.claude.json of its home
  let stopped = false;
  return {
    root, data, home, project, bin, env, language,
    ports: { ssh: sshServer.port, sshNew: newServer.port, pg: pg.port, redis: redis.port, usage: usageServer.address().port },
    /** The seeded state.json, the demo sessions and hosts, the cells of the Agents and Development grids. */
    state: appState, sessions, hosts, agentCells, devCells: cells,
    /** git in the demo project (its own empty global config, the demo author). */
    git,
    async stop() {
      if (stopped) return;
      stopped = true;
      process.off('exit', stopServers);
      stopServers();
    },
  };
}

// ── the app and its pages ─────────────────────────────────────────────────────────────────────────────────────────────
async function waitForTarget(port, match, proc, label, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (proc.exited()) throw new Error(`App exited: ${proc.log()}`);
    try {
      const found = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(match);
      if (found) return found;
    } catch { /* starting */ }
    await sleep(100);
  }
  throw new Error(`Timeout: ${label}\n${proc.log().slice(-3000)}`);
}

/** A DevTools connection to one page of the app with the helpers the capture scripts drive it with. */
async function connectPage(target, proc, theme) {
  await freshUi(target.webSocketDebuggerUrl);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { socket.addEventListener('open', r, { once: true }); socket.addEventListener('error', j, { once: true }); });
  const pending = new Map(), exceptions = [];
  let requestId = 0;
  let viewport = { width: WIDTH, height: HEIGHT }, currentScale = 1;
  socket.addEventListener('message', (e) => {
    const message = JSON.parse(e.data);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    const p = pending.get(message.id); if (p) { pending.delete(message.id); message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result); }
  });
  function cdp(method, params = {}) {
    const id = ++requestId;
    return new Promise((resolveRequest, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve: (r) => { clearTimeout(timer); resolveRequest(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  /** Waits until `fn` (an expression evaluated in the page, or a function) is truthy; returns its value. */
  async function until(fn, label, ms = 30000) {
    const end = Date.now() + ms;
    const check = typeof fn === 'string' ? () => evaluate(fn).catch(() => false) : fn;
    while (Date.now() < end) { const value = await check(); if (value) return value; if (proc.exited()) throw new Error(`App exited: ${proc.log()}`); await sleep(100); }
    throw new Error(`Timeout: ${label}\n${proc.log().slice(-3000)}`);
  }
  /** Clicks the first element of `selector` whose text is `text` (exactly, or containing it with `{ partial: true }`). */
  async function click(selector, text, { partial = false } = {}) {
    const match = text === undefined ? 'true' : partial ? `el.textContent.includes(${js(text)})` : `el.textContent.trim() === ${js(text)}`;
    await evaluate(`(() => { const el = [...document.querySelectorAll(${js(selector)})].find(el => ${match}); if (!el) throw new Error('Missing control: ' + ${js(`${selector} ${text ?? ''}`)}); el.click(); })()`);
  }
  /** An app shortcut as a synthetic keydown on the focused element (what the app's own handlers listen to). */
  async function keydown(keyName, code, modifiers = {}) {
    await evaluate(`(document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', ${js({ key: keyName, code, bubbles: true, cancelable: true, ...modifiers })}))`);
  }
  /** A real key press through CDP (modifiers: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift). */
  async function key(keyName, modifiers = 0, vk = 0) {
    const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Backspace: 8 };
    const code = keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName;
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: vk || codes[keyName] || (keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0), modifiers, ...(keyName === 'Enter' && type === 'keyDown' && !modifiers ? { text: '\r' } : {}) });
  }
  const insertText = (text) => cdp('Input.insertText', { text });
  async function setValue(selector, value) {
    await evaluate(`(() => { const el = document.querySelector(${js(selector)}); if (!el) throw new Error('Missing field: ' + ${js(selector)}); el.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${js(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  }
  const center = (selector, text) => evaluate(`(() => { const el = [...document.querySelectorAll(${js(selector)})].find(el => ${text ? `el.textContent.includes(${js(text)})` : 'true'}); if (!el) throw new Error('Missing: ' + ${js(selector)}); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
  async function hover(selector, text) { const p = await center(selector, text); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); return p; }
  /** A real right click on the element; waits for the context menu. */
  async function contextMenu(selector, text) {
    const p = await center(selector, text);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'right', buttons: 2, clickCount: 1 });
    await until(`!!document.querySelector(${js(tid('context-menu'))})`, `context menu of ${selector}`);
  }
  /** Clicks the item of the open context menu whose label contains `label`. */
  const menuItem = (label) => click(`${tid('context-menu')} [role=menuitem]`, label, { partial: true });
  const parkMouse = () => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: viewport.width - 2, y: viewport.height - 2 });
  /** A PNG of the page as it is now, written to `file` (fonts loaded, `settle` ms for animations). */
  async function screenshot(file, { settle = 600 } = {}) {
    await evaluate('document.fonts.ready'); await sleep(settle);
    const { data: png } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    mkdirSync(resolve(file, '..'), { recursive: true });
    writeFileSync(file, Buffer.from(png, 'base64'));
  }
  /** The page at `scale` device pixels per CSS pixel, the physical size staying 1600 x 1000. */
  async function setScale(scale, { width = WIDTH, height = HEIGHT } = {}) {
    viewport = { width: Math.round(width / scale), height: Math.round(height / scale) };
    currentScale = scale;
    await cdp('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: scale, mobile: false });
  }
  await showTheme({ send: cdp }, theme);
  const close = () => { try { socket.close(); } catch { /* closed */ } };
  return { socket, url: target.url, exceptions, cdp, evaluate, until, click, key, keydown, insertText, setValue, center, hover, contextMenu, menuItem, parkMouse, screenshot, setScale, close, viewport: () => viewport, scale: () => currentScale };
}

/**
 * Starts the check build on the demo workspace (off screen, its own debug port) and connects to its main window at
 * 1600 x 1000. `extraEnv` adds or overrides variables (a key set to null removes one), for example a second empty data dir
 * (MC_DATA_DIR) or feature switches (MC_FEATURES). `theme` (dark or light): every page of the app shows that one.
 * @returns {Promise<DemoApp>}
 */
export async function launchDemoApp(ws, opts = {}) {
  const port = await freePort();
  const env = { ...ws.env, MC_OFFSCREEN: '1', MC_DEBUG_PORT: String(port), ...(opts.extraEnv ?? {}) };
  const child = spawnApp({ cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', exited = false;
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  child.on('error', (e) => { log += e.message; exited = true; }); child.on('exit', (code) => { log += `exit code ${code}\n`; exited = true; });
  const proc = { exited: () => exited, log: () => log };
  let main;
  try {
    main = await connectPage(await waitForTarget(port, isMainPage, proc, 'debugger'), proc, opts.theme);
    await main.cdp('Runtime.enable');
    await main.cdp('Page.enable');
    // The page viewport is set over CDP; the window itself stays off screen (MC_OFFSCREEN).
    await main.setScale(1);
  } catch (error) {
    main?.close();
    if (!exited) killTree(child.pid);
    throw error;
  }
  return {
    ...main, port, child, log: () => log, exited: () => exited,
    /** Another page of the app (a detached window): the first target `match` accepts, with the same helpers. */
    async page(match, label = 'page') {
      return connectPage(await waitForTarget(port, (t) => t.type === 'page' && match(t), proc, label), proc, opts.theme);
    },
    /** A normal quit through the test bridge, then our own tree kill. An agent of the demo works: the app asks first. */
    async quit() {
      const yes = `document.querySelector(${js(tid('confirm-ok'))})`;
      if (main.socket.readyState === WebSocket.OPEN) void main.until(`(${yes}?.click(), false)`, 'the end of the page', 10000).catch(() => undefined);
      if (main.socket.readyState === WebSocket.OPEN) { await quitApp({ child, evaluate: main.evaluate }).catch(() => {}); main.close(); }
      for (let i = 0; i < 50 && !exited; i++) await sleep(100);
      if (!exited) killTree(child.pid);
    },
  };
}

// ── navigation shared by the capture scripts ─────────────────────────────────────────────────────────────────────────
/** Brings the grid tab `tabId` of the strip to the front. */
export async function selectGrid(app, tabId) {
  const tab = tid(`workspace-tab-${tabId}`);
  await app.evaluate(`(() => { const tab = document.querySelector(${js(tab)}); if (!tab) throw new Error('Missing tab ' + ${js(tabId)}); tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); return true; })()`);
  await app.until(`document.querySelector(${js(tab)})?.getAttribute('aria-selected') === 'true'`, `tab ${tabId}`, 5000).catch(() => undefined);
}

/** Closes the file, note and database tabs of the top strip. A SQL script asks before its text is lost: it may go. */
export async function closeFileTabs(app) {
  await app.evaluate(`[...document.querySelectorAll(${js(FILE_TABS)})].forEach((t) => t.querySelector(${js(tid('tab-close'))})?.click())`);
  await app.until(`(document.querySelector(${js(`${tid('dialog-confirm')} [data-value="discard"]`)})?.click(), !document.querySelector(${js(FILE_TABS)}))`, 'file tabs closed', 5000);
}

/** Shows the projects on the left (a click on the tile of the panel already shown would fold it). */
export async function openProjects(app) {
  const isShown = `document.querySelector(${js(tid('rail-tile-projects'))})?.getAttribute('aria-pressed') === 'true'`;
  if (!(await app.evaluate(isShown))) await app.click(tid('rail-tile-projects'));
  await app.until(isShown, 'the projects', 5000);
}

/** Waits until `expression` holds in the page of any helper that has `evaluate`. */
async function seen(app, expression, label, ms = 30000) {
  for (const end = Date.now() + ms; ;) {
    if (await app.evaluate(expression)) return;
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await sleep(100);
  }
}
const isThere = (sel) => `!!document.querySelector(${js(sel)})`;
const press = (app, sel) => app.evaluate(`(document.querySelector(${js(sel)})?.click(), true)`);

/** What each tab of the right panel shows. */
const RIGHT_CONTENT = {
  files: tid('files-view'), git: tid('git-panel'), db: tid('db-panel'), ssh: tid('ssh-panel'), monitor: tid('monitor-panel'), library: tid('library-panel'),
  agent: tid('agent-panel'), team: tid('team-panel'), history: tid('db-field-history'),
};

/** Presses the icon of a tab at the right edge, unless the tab is open with no detail over it: a second press closes the panel. */
const pressTab = (app, sel) => app.evaluate(`(() => { const el = document.querySelector(${js(sel)}); if (el?.getAttribute('aria-selected') !== 'true' || ${isThere(tid('right-panel-back'))}) el?.click(); return true; })()`);

/** Shows a tab of the right panel, the same in both modes (RIGHT_CONTENT; the tasks and the history only where there are any). `app`: any page helper with `evaluate`. */
export async function openRight(app, tab) {
  const content = `.right-panel-place:not(.is-aside) .right-panel__content:not([hidden]) ${RIGHT_CONTENT[tab]}`;
  if (await app.evaluate(isThere(content))) return;
  const own = tid(`right-tab-${tab}`);
  await seen(app, isThere(own), `the icon of ${tab} at the right edge`);
  await pressTab(app, own);
  await seen(app, isThere(content), `the tab ${tab} of the right panel`);
}

/** Closes the right panel with all it holds. */
export async function closeRight(app) {
  const shown = isThere('.right-panel-place:not(.is-aside)');
  // A detail over a tab has the way back, and the tab under it the X.
  for (let i = 0; i < 2 && (await app.evaluate(shown)); i++) { await press(app, `${tid('right-panel-back')}, ${tid('right-panel-close')}`); await sleep(200); }
  await seen(app, `!${shown}`, 'the right panel closed');
}

/** Shows the SSH tool with one of its lists: hosts or keys. */
export async function openSshList(app, section = 'hosts') {
  const word = tid(`ssh-section-${section}`);
  await openRight(app, 'ssh');
  await seen(app, isThere(word), 'the SSH panel');
  await press(app, word);
  await seen(app, `document.querySelector(${js(word)})?.getAttribute('aria-checked') === 'true'`, `the SSH list ${section}`);
}

/** Shows the SFTP tab: the files of this computer beside those of a host, or the list of hosts until one is connected. */
export async function openSftp(app) {
  const tab = tid('workspace-tab-sftp');
  if (await app.evaluate(isThere(tab))) await press(app, tab);
  else {
    // Without a host it opens from the palette.
    const entry = `[...document.querySelectorAll(${js(tid('palette-item'))})].map((e) => e.querySelector('[role="option"]') ?? e).find((e) => /SFTP/.test(e.textContent))`;
    await press(app, tid('titlebar-search'));
    await seen(app, isThere(tid('palette-input')), 'the palette');
    await app.evaluate(`(() => { const input = document.querySelector(${js(tid('palette-input'))}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'SFTP'); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await seen(app, `!!(${entry})`, 'SFTP in the palette');
    await app.evaluate(`((${entry}).click(), true)`);
  }
  await seen(app, `document.querySelector(${js(tab)})?.getAttribute('aria-selected') === 'true' && ${isThere(tid('sftp-pane-remote'))}`, 'the SFTP tab');
}

/** The main grid again: the Agents grid with the project list, no menu, dialog, palette, Settings or side panel in front. */
export async function resetView(app) {
  for (let i = 0; i < 3; i++) await app.key('Escape');
  await app.evaluate(`${STORE}.setUi({ palette: false, modal: null, dialog: null })`);
  await app.evaluate(`(document.querySelector('[data-testid="settings-screen"]:not([hidden]) [data-testid="settings-close"]')?.click(), true)`);
  await app.evaluate(`(() => { const s = ${STORE}; if (s.s.libraryOpen || s.s.snippetsOpen || s.s.notesOpen) s.update((st) => ({ ...st, libraryOpen: false, snippetsOpen: false, notesOpen: false })); })()`);
  await selectGrid(app, 'agents');
  await openProjects(app);
  // The details of a server or a connection stay over every work until they are closed.
  await closeRight(app);
  await app.parkMouse();
}
