// Capture the README screenshots from the real built app (the Tauri check build). Never uses an installed app's data or AI models.
// Run: npm run build:check && node scripts/capture-readme.mjs [output dir] [--only name,name] [--hold] [--verify]
// The demo data (an "Atlas storefront" project, scripted claude and codex stand-ins, SSH, SQLite, Postgres and Redis test
// servers, notes, prompts and demo accounts, all in a temporary folder) and the app launch live in scripts/demo-workspace.mjs.
// The screens of scripts/screens/readme-demo.mjs (Agent mode, usage, dashboard, providers) run on a second app over a copy of it.
// --only captures the named images only (the rest of the run is skipped); --hold keeps the app running after the setup and
// prints its debug port (for trying steps by hand), --verify runs scripts/verify-workspace-ui.mjs at the end.
// Requires Node >=22, installed dependencies, and a desktop session (the window is placed off screen).
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verifyWorkspaceUI } from './verify-workspace-ui.mjs';
import { CELL, CTRL, STORE, closeFileTabs, createDemoWorkspace, isMac, launchDemoApp, openPanel, resetView, selectGrid } from './demo-workspace.mjs';
import { appVersion, requireBuild, sleep } from './real-app.mjs';
import { resetAgentView } from './screens/agent-demo.mjs';
import { copyDemoData, README_SCREENS, prepareReadmeDemo } from './screens/readme-demo.mjs';
import { tid, tidStart } from './testids.mjs';
import { closeUsageCard, openUsageCard, USAGE_CARD } from './usage-rings-lib.mjs';

requireBuild();
const argv = process.argv.slice(2);
const flagValue = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const only = flagValue('--only')?.split(',').map((s) => s.trim()).filter(Boolean) ?? null;
const hold = argv.includes('--hold');
const output = resolve(argv.find((arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--only') ?? 'docs/screenshots');
mkdirSync(output, { recursive: true });
const js = JSON.stringify;
const store = STORE;
const mod = isMac ? { metaKey: true } : { ctrlKey: true };
const SSH_CARD = tid('ssh-card');
const SSH_CONNECT = tid('ssh-card-connect');
const SSH_MEM = `${tid('ssh-bar')} ${tid('ssh-bar-mem')}`;
const SSH_NET = `${tid('ssh-bar')} ${tid('ssh-bar-net')}`;
const SSH_SPARK = `${tid('ssh-bar-spark')} polyline`;
const visibleSshCells = `[...document.querySelectorAll(${js(CELL)})].filter(c => c.querySelector(${js(tid('ssh-host'))}) && c.offsetParent)`;

// Set once the demo workspace runs (below the steps).
let ws, app, project, cells, agentCells, appState, git;
let cdp, evaluate, until, click, key, press, insertText, setValue, center, hover, contextMenu, menuItem, parkMouse;
/** A PNG named `name` in the output folder, of the main window or of `page` (a detached window). */
async function screenshot(name, { page = app, settle } = {}) {
  await page.screenshot(join(output, `${name}.png`), settle === undefined ? {} : { settle });
  console.log(`Captured ${name}.png`);
}

const steps = [];
const step = (name, run) => steps.push({ name, run });

step('main', async () => {
  // The shell cell runs the tests; the SSH cell connects (the status bar fills in) and lists the site folder.
  await evaluate(`window.__mc.terminals.paste('readme-agents-tests', ${JSON.stringify(isMac ? 'clear; node --test --test-reporter=spec' : 'cls & node --test --test-reporter=spec')}, true)`);
  await until(`${visibleSshCells}.some(c => !!c.querySelector(${js(SSH_CONNECT)}))`, 'SSH connect button');
  await evaluate(`${visibleSshCells}.forEach(c => c.querySelector(${js(SSH_CONNECT)})?.click())`);
  await until(`${visibleSshCells}.every(c => !c.querySelector(${js(SSH_CARD)})) && !!document.querySelector(${js(SSH_MEM)})`, 'SSH session and its status bar');
  const sshCell = agentCells[4].id;
  await evaluate(`window.__mc.terminals.paste(${JSON.stringify(sshCell)}, 'cd site', true)`); await sleep(300);
  await evaluate(`window.__mc.terminals.paste(${JSON.stringify(sshCell)}, 'ls', true)`);
  await until(`!!document.querySelector(${js(SSH_SPARK)}) && !!document.querySelector(${js(SSH_NET)})`, 'status bar graph and network', 20000);
  await until(`${store}.ui.statusDetails['readme-claude-frontend'] && ${store}.ui.statuses['readme-claude-coordinator'] === 'working'`, 'agent statuses');
  await evaluate(`window.__mc.actions.focusCell?.('readme-claude-coordinator')`);
  await sleep(2500);
  await screenshot('main');
});

step('grid-dialog', async () => {
  await key('G', 'KeyG', { ...mod, shiftKey: true });
  await until(`!!document.querySelector(${js(tid('dialog-grid-cells'))})`, 'grid dialog');
  await click(tid('grid-template-chip'), 'Review team', { partial: true });
  await screenshot('grid-dialog');
});

step('palette', async () => {
  await key('k', 'KeyK', mod);
  await until(`!!document.querySelector(${js(tid('palette'))})`, 'command palette');
  await setValue(tid('palette-input'), 'new');
  await until(`document.querySelectorAll(${js(tid('palette-item'))}).length > 3 && [...document.querySelectorAll(${js(tid('palette-item'))})].some(item => /SSH: new host/.test(item.textContent))`, 'palette search results');
  await screenshot('palette');
});

/** Shows the SSH view (its rail tile) and one of its sections: hosts, keys, known or sftp. */
async function openSsh(section) {
  const nav = tid(`ssh-nav-${section}`);
  if (!(await evaluate(`!!document.querySelector(${js(tid('ssh-nav'))})`))) await click(tid('rail-tile-ssh'));
  await until(`!!document.querySelector(${js(nav)}) && !document.querySelector(${js(nav)}).disabled`, 'SSH view');
  await click(nav);
}

step('ssh', async () => {
  // A generated key, used by the staging hosts.
  const key = await evaluate(`window.mc.ssh.generateKey({ label: 'deploy key', type: 'ed25519', savePassphrase: false })`);
  if (!key.ok) throw new Error(`key generation failed: ${JSON.stringify(key)}`);
  await evaluate(`${store}.update((st) => ({ ...st, sshHosts: st.sshHosts.map((h) => h.group === 'staging' ? { ...h, keyId: ${JSON.stringify(key.key.id)} } : h) }))`);
  await openSsh('hosts');
  await until(`!!document.querySelector(${js(tidStart('ssh-tile-'))})`, 'host cards');
  await evaluate(`(() => { const tile = [...document.querySelectorAll(${js(tidStart('ssh-tile-'))})].find(c => c.textContent.includes('web-1')); tile.parentElement.querySelector(${js(tid('ssh-host-edit'))}).click(); })()`);
  await until(`document.querySelector(${js(`${tid('ssh-detail')} ${tid('ssh-detail-title')}`)})?.textContent === 'web-1'`, 'web-1 details');
  await parkMouse();
  await screenshot('ssh');
});

step('ssh-session', async () => {
  await selectGrid(app, 'servers');
  await until(`${visibleSshCells}.length === 2 && ${visibleSshCells}.every(c => !!c.querySelector(${js(SSH_CARD)}))`, 'two SSH cells');
  await evaluate(`${visibleSshCells}.forEach(c => c.querySelector(${js(SSH_CONNECT)})?.click())`);
  // web-2 connects (its key is trusted); backup-1 is a new server: the card asks to trust its host key.
  await until(`${visibleSshCells}.some(c => !c.querySelector(${js(SSH_CARD)})) && !!document.querySelector(${js(SSH_MEM)})`, 'web-2 connected');
  await until(`${visibleSshCells}.some(c => /SHA256/.test(c.querySelector(${js(SSH_CARD)})?.textContent ?? ''))`, 'host key question');
  const web2 = appState.projects[0].tabs.find(t => t.id === 'servers').cells[0].id;
  for (const command of ['cd site', 'ls', 'cd ..', 'ls']) { await evaluate(`window.__mc.terminals.paste(${JSON.stringify(web2)}, ${JSON.stringify(command)}, true)`); await sleep(250); }
  await until(`!!document.querySelector(${js(SSH_SPARK)}) && !!document.querySelector(${js(SSH_NET)})`, 'status bar graph', 20000);
  await sleep(3500);
  await hover(tid('ssh-bar-disk'));
  await until(`!!document.querySelector(${js(tid('ssh-bar-card'))})`, 'disk card', 5000);
  await screenshot('ssh-session');
  // An unanswered host key question would come back as a toast in later images (and Cancel as an error badge): trust it once.
  await evaluate(`${visibleSshCells}.forEach(c => c.querySelector(${js(`${SSH_CARD} ${tid('ssh-hostkey-once')}`)})?.click())`);
  await until(`${visibleSshCells}.every(c => !c.querySelector(${js(SSH_CARD)}))`, 'backup-1 connected');
});

step('sftp', async () => {
  await openSsh('sftp');
  if (!(await evaluate(`!!document.querySelector(${js(`${tid('sftp-pane-remote')} ${tid('sftp-list')}`)})`))) {
    await click(`${tid('sftp-connect')} button`, undefined);
    await until(`document.querySelectorAll(${js(tid('sftp-host-option'))}).length > 0`, 'host picker');
    await click(tid('sftp-host-option'), 'web-1', { partial: true });
  }
  const rows = (side) => `[...document.querySelectorAll(${js(`${tid(`sftp-pane-${side}`)} ${tid('sftp-list')} ${tidStart(`sftp-row-${side}-`)}`)})].map((r) => r.dataset.name)`;
  await until(`${rows('remote')}.includes('site') && ${rows('local')}.includes('README.md')`, 'both panes listed');
  // Two uploads finished in the transfer panel.
  for (const name of ['README.md', 'package.json']) {
    await click(tid(`sftp-row-local-${name}`));
    await contextMenu(tid(`sftp-row-local-${name}`));
    await menuItem('Upload to the server');
    await until(`${rows('remote')}.includes(${JSON.stringify(name)})`, `${name} uploaded`);
  }
  // A marquee over the local files (the mouse stays down), then a typed remote path with its folder suggestions.
  const from = await center(tid('sftp-row-local-review.mjs'));
  const to = await center(tid('sftp-row-local-inspect.mjs'));
  const x1 = from.right - 40, y1 = from.bottom + 30, x2 = to.left + 120, y2 = to.top + 6;
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 10; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + (x2 - x1) * i / 10, y: y1 + (y2 - y1) * i / 10, button: 'left', buttons: 1 });
  await until(`document.querySelectorAll(${js(`${tidStart('sftp-row-local-')}[aria-selected="true"]`)}).length >= 3`, 'marquee selection');
  const remotePane = tid('sftp-pane-remote');
  await evaluate(`(() => { const r = document.querySelector(${js(`${remotePane} ${tid('sftp-crumbs-rest')}`)}); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: b.left + 4, clientY: b.top + 4 })); })()`);
  await until(`!!document.querySelector(${js(`${remotePane} ${tid('sftp-path-input')}`)})`, 'remote path field');
  await evaluate(`(() => { const i = document.querySelector(${js(`${remotePane} ${tid('sftp-path-input')}`)}); i.focus(); i.select(); })()`);
  await insertText('/home/alice/site/');
  await until(`document.querySelectorAll(${js(`${remotePane} ${tid('sftp-path-suggestions')} li`)}).length >= 2`, 'path suggestions');
  await screenshot('sftp');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  await press('Escape');
});

// Notes and prompts are cards of the one Library column (the 1.2.8 flags follow libraryOpen as setLibraryOpen writes them).
const LIBRARY_OPEN = 'libraryOpen: true, notesOpen: true, snippetsOpen: false';
/** Back from an item open in the Library column to its list. */
const libraryList = async () => { if (await evaluate(`!!document.querySelector(${js(tid('library-back'))})`)) await click(tid('library-back')); };

step('library', async () => {
  await evaluate(`${store}.update((st) => ({ ...st, ${LIBRARY_OPEN}, snippetsWidth: 360 }))`);
  await libraryList();
  await until(`document.querySelectorAll(${js(`${tidStart('library-card-')}[data-kind="prompt"]`)}).length === 3 && !!document.querySelector(${js(tid('library-card-note-release'))})`, 'notes and prompts');
  await parkMouse();
  await screenshot('library');
});

step('git', async () => {
  // Working-tree changes on top of the committed history, one of them staged.
  const catalogSource = join(project, 'src/catalog.mjs');
  if (!readFileSync(catalogSource, 'utf8').includes('categories(')) {
    writeFileSync(catalogSource, readFileSync(catalogSource, 'utf8').replace('price: 24 }', 'price: 26 }') + `\nexport function categories(catalog = products) {\n  return [...new Set(catalog.map(product => product.category))].sort();\n}\n\nexport function byCategory(category, catalog = products) {\n  return catalog.filter(product => product.category === category);\n}\n`);
    appendFileSync(join(project, 'README.md'), '\nSee `inspect.mjs` for a printed overview of the catalog.\n');
    writeFileSync(join(project, 'CHANGELOG.md'), '# Changelog\n\n- Add a category list\n');
    git('add', 'README.md');
  }
  await openPanel(app, 'git');
  await until(`document.querySelectorAll(${js(tidStart('git-change-'))}).length >= 3 && document.querySelectorAll(${js(tidStart('git-commit-'))}).length >= 6`, 'git changes and history');
  await click(tid('git-change-src/catalog.mjs'));
  await until(`document.querySelectorAll(${js(`${tid('git-diff-line')}[data-kind="add"]`)}).length > 0`, 'working-tree diff');
  await parkMouse();
  await screenshot('git');
  await closeFileTabs(app);
});

step('git-clone', async () => {
  await openPanel(app, 'git');
  await until(`document.querySelectorAll(${js(tidStart('git-commit-'))}).length >= 6 && !!document.querySelector(${js(tid('git-more'))})`, 'git panel');
  await click(tid('git-more'));
  await until(`!!document.querySelector(${js(tid('context-menu'))})`, 'git menu');
  await click(tid('git-menu-clone'));
  await until(`!!document.querySelector(${js(`${tid('dialog-git-clone')} ${tid('git-clone-url')}`)})`, 'clone dialog');
  await setValue(tid('git-clone-url'), 'https://github.com/example/atlas-api.git');
  await screenshot('git-clone');
  await press('Escape');
});

// A row of the database tree by its name; a cell of the data grid of the database tab in front.
const DB_TREE_ROW = `${tid('db-tree')} [role=treeitem]`;
const DB_TAB = `${tidStart('db-tab-')}:not([hidden])`;
const dbRow = (name) => `[...document.querySelectorAll(${js(DB_TREE_ROW)})].find((r) => r.querySelector(${js(tid('db-name'))})?.textContent === ${JSON.stringify(name)})`;
const dbCell = (row, col) => `document.querySelector(${js(`${DB_TAB} ${tid('db-grid')} [aria-rowindex="${row + 2}"] ${tid('db-gcell')}[data-col="${col}"]`)})`;
async function openConnection(name, child) {
  await openPanel(app, 'db');
  await until(`!!${dbRow(name)}`, `connection ${name}`);
  if (!(await evaluate(`!!${dbRow(child)}`))) await evaluate(`${dbRow(name)}.click()`);
  await until(`!!${dbRow(child)}`, `${child} under ${name}`);
}

step('database', async () => {
  await openConnection('atlas (local)', 'products');
  await evaluate(`${dbRow('products')}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await until(`${dbCell(0, 2)}?.textContent === 'Orbit desk lamp'`, 'products rows');
  if (!(await evaluate(`!!${dbRow('price')}`))) await evaluate(`${dbRow('products')}.querySelector(${js(tid('db-chev-hit'))}).click()`);
  await until(`!!${dbRow('price')}`, 'columns of products');
  // Two staged edits (not saved): the changed cells stay highlighted until Save.
  for (const [row, col, value] of [[5, 5, '24'], [10, 4, '139.00']]) {
    await evaluate(`${dbCell(row, col)}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await until(`!!document.querySelector(${js(`${tid('db-cell-editor')} input`)})`, 'cell editor');
    await setValue(`${tid('db-cell-editor')} input`, value);
    await press('Enter');
    await until(`${dbCell(row, col)}?.dataset.state === 'changed'`, 'staged cell');
  }
  await parkMouse();
  await screenshot('database');
});

step('sql', async () => {
  await openConnection('atlas (local)', 'products');
  await contextMenu(`${DB_TREE_ROW} ${tid('db-name')}`, 'atlas (local)');
  await menuItem('New SQL editor');
  const sqlEditor = `${DB_TAB} ${tid('db-sql-editor')} .cm-content`;
  await until(`!!document.querySelector(${js(sqlEditor)})`, 'SQL editor');
  const run = async (sql) => {
    await evaluate(`document.querySelector(${js(sqlEditor)}).focus()`);
    await press('a', CTRL);
    await insertText(sql);
    await press('Enter', CTRL);
    await until(`!!document.querySelector(${js(`${DB_TAB} ${tid('db-result-tab')}`)}) && !document.querySelector(${js(`${DB_TAB} [data-action=cancel]:not([disabled])`)})`, 'query result');
    await sleep(400);
  };
  await run('SELECT count(*) FROM orders;');
  await run("SELECT sku, name, stock FROM products WHERE stock < 50 ORDER BY stock;");
  await run([
    'SELECT c.name AS customer,',
    '       count(*) AS orders,',
    '       sum(o.quantity * p.price) AS revenue',
    'FROM orders o',
    'JOIN customers c ON c.id = o.customer_id',
    'JOIN products p ON p.id = o.product_id',
    "WHERE o.status <> 'returned'",
    'GROUP BY c.name',
    'ORDER BY revenue DESC;',
  ].join('\n'));
  await until(`${dbCell(0, 0)}?.textContent.length > 0`, 'revenue rows');
  await click(`${DB_TAB} [data-action=history]`);
  await until(`document.querySelectorAll(${js(`${DB_TAB} ${tid('db-history-item')}`)}).length >= 3`, 'query history');
  await evaluate(`document.querySelectorAll(${js(`${DB_TAB} ${tid('db-history-item')} ${tid('db-history-star')}`)})[1]?.click()`);
  await parkMouse();
  await screenshot('sql');
});

step('redis', async () => {
  await openConnection('cache (local)', 'catalog');
  // The Postgres tree of the previous steps folds away, so the Redis tree has the room.
  if (await evaluate(`${dbRow('atlas (local)')}.getAttribute('aria-expanded') === 'true'`)) await evaluate(`${dbRow('atlas (local)')}.click()`);
  const row = (type, text) => `[...document.querySelectorAll(${js(tid(`db-node-${type}`))})].find((r) => r.textContent.startsWith(${JSON.stringify(text)}))`;
  if (!(await evaluate(`!!${row('redisFolder', 'product')}`))) await evaluate(`${row('redisFolder', 'catalog')}.click()`);
  await until(`!!${row('redisFolder', 'product')}`, 'catalog keys');
  if (!(await evaluate(`!!${row('redisKey', 'orb-01')}`))) await evaluate(`${row('redisFolder', 'product')}.click()`);
  await until(`!!${row('redisKey', 'orb-01')}`, 'product keys');
  await evaluate(`${row('redisKey', 'orb-01')}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await until("document.body.innerText.includes('Orbit desk lamp')", 'the hash in the key browser');
  await parkMouse();
  await screenshot('redis');
});

step('db-connection', async () => {
  // The read-only production connection (never opened): its tunnel through db-1 and TLS in the connection form.
  await openPanel(app, 'db');
  await until(`!!${dbRow('atlas (production)')}`, 'production connection');
  await contextMenu(`${DB_TREE_ROW} ${tid('db-name')}`, 'atlas (production)');
  await menuItem('Edit');
  await until(`!!document.querySelector(${js(tid('dialog-db-connection'))})`, 'connection form');
  await click(`${tid('dialog-db-connection')} [role=tab]`, 'SSH and TLS');
  await parkMouse();
  await screenshot('db-connection');
  await press('Escape');
});

step('monitor', async () => {
  await evaluate(`${store}.update((st) => ({ ...st, sidebarWidth: 340 }))`);
  await openPanel(app, 'monitor');
  await sleep(3000);
  await screenshot('monitor');
  await evaluate(`${store}.update((st) => ({ ...st, sidebarWidth: 230 }))`);
});

step('settings', async () => {
  await click(tid('titlebar-settings'));
  await until(`!!document.querySelector(${js(tidStart('settings-section-'))})`, 'settings page');
  await click(tid('settings-section-ssh'));
  await until('!!document.querySelector("#settings-ssh-bar")', 'SSH settings');
  await screenshot('settings');
});

step('find', async () => {
  await openPanel(app, 'files');
  await until(`!!document.querySelector(${js(tid('explorer-row-src'))})`, 'file tree');
  if (!(await evaluate(`!!document.querySelector(${js(tid('explorer-row-src/catalog.mjs'))})`))) await click(tid('explorer-row-src'));
  await until(`!!document.querySelector(${js(tid('explorer-row-src/catalog.mjs'))})`, 'source file');
  await click(tid('explorer-row-src/catalog.mjs'));
  await until('!!document.querySelector(".cm-editor .cm-content")', 'editor');
  await evaluate('document.querySelector(".cm-editor .cm-content").focus()');
  await press('f', CTRL);
  await until(`!!document.querySelector(${js(`${tid('find-widget')} input`)})`, 'find widget');
  await insertText('product');
  await sleep(500);
  await screenshot('find');
  await closeFileTabs(app);
  await press('Escape');
});

/** The text of a terminal (its xterm buffer: the WebGL renderer draws on a canvas). */
const termText = (id) => `(() => { const t = window.__mc.terminals.xterm(${JSON.stringify(id)}); if (!t) return ''; const b = t.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\\n'; return s; })()`;
let developmentDemo = false;
/** The Development grid in front with the demo output of its four shells (tests, the catalog, a syntax check, a source review). */
async function runDevelopmentDemo() {
  await selectGrid(app, 'development');
  await until(`document.querySelectorAll(${js(CELL)}).length === 4`, 'Development cells');
  if (!developmentDemo) {
    await until(cells.map((c) => `/>|\\$ ?$/m.test(${termText(c.id)}.trim())`).join(' && '), 'Development shells ready');
    const commands = ['node --test --test-reporter=spec', 'node inspect.mjs', 'node --check src/catalog.mjs && echo JavaScript syntax checks passed.', 'node review.mjs'];
    for (let i = 0; i < cells.length; i++) await evaluate(`window.__mc.terminals.paste(${JSON.stringify(cells[i].id)}, ${JSON.stringify(`${isMac ? 'clear;' : 'cls &'} ${commands[i]}`)}, true)`);
    developmentDemo = true;
  }
  await until(`${termText(cells[0].id)}.includes('pass 6') && ${termText(cells[3].id)}.includes('Ready to review')`, 'Development demo output');
}

step('split', async () => {
  await runDevelopmentDemo();
  await openPanel(app, 'files');
  await until(`!!document.querySelector(${js(tid('explorer-row-README.md'))})`, 'README in the tree');
  await click(tid('explorer-row-README.md'));
  await until('!!document.querySelector("[data-action=split-view]")', 'file header');
  await click('[data-action=split-view]');
  await evaluate(`${store}.update((st) => ({ ...st, sidebarCollapsed: true }))`);
  await sleep(1500);
  await parkMouse();
  await screenshot('split');
  await click('[data-action=split-view]');
  await closeFileTabs(app);
  await evaluate(`${store}.update((st) => ({ ...st, sidebarCollapsed: false }))`);
});

// 1.2.8: a file dragged from the Files panel over the grid shows the zone at the grid's edge (a drop there opens it beside the
// grid). The drag is synthetic (DragEvents with the app's own payload, as scripts/verify-file-drop.mjs does) and is kept moving
// while the screenshot is taken, because the zone goes away when a drag stops moving.
step('file-drop', async () => {
  await openPanel(app, 'files');
  await until(`!!document.querySelector(${js(tid('explorer-row-README.md'))})`, 'README in the tree');
  await evaluate(`(() => { const el = document.querySelector(${js(tid('explorer-row-README.md'))}); el.classList.add('selected'); el.setAttribute('aria-selected', 'true'); })()`);
  const box = await evaluate(`(() => { const b = document.querySelector(${js(tid('terminal-workspace'))}).getBoundingClientRect(); return { r: b.right, t: b.top, b: b.bottom }; })()`);
  const x = Math.round(box.r - 60), y = Math.round(box.t + (box.b - box.t) * 0.45);
  const payload = JSON.stringify({ v: 1, items: [{ kind: 'file', projectId: 'atlas', relPath: 'README.md' }] });
  await evaluate(`(() => {
    const dt = window.__readmeDrag = new DataTransfer(); dt.setData('application/x-ajz-path', ${JSON.stringify(payload)});
    const fire = (type) => document.elementFromPoint(${x}, ${y}).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: ${x}, clientY: ${y}, dataTransfer: dt }));
    fire('dragenter'); fire('dragover');
    window.__readmeDragTimer = setInterval(() => { fire('dragenter'); fire('dragover'); }, 120);
    return true;
  })()`);
  try {
    await until(`!!document.querySelector(${js(`${tid('file-drop-zone')}[data-state="over"]`)})`, 'the drop zone beside the grid', 5000);
    // A real drag leaves the cell it crossed on its way to the zone: its own drop hint goes away.
    await evaluate(`(() => { const zone = document.querySelector(${js(tid('file-drop-zone'))}); document.querySelectorAll(${js(CELL)}).forEach((cell) => cell.dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: zone, dataTransfer: window.__readmeDrag }))); return true; })()`);
    await until(`!document.querySelector(${js(tid('cell-path-drop'))})`, 'no cell drop hint', 3000);
    await sleep(400);
    await screenshot('file-drop', { settle: 200 });
  } finally {
    await evaluate(`(() => { clearInterval(window.__readmeDragTimer); const zone = document.querySelector(${js(tid('file-drop-zone'))}); zone?.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: window.__readmeDrag })); return true; })()`);
  }
  await until(`!document.querySelector(${js(tid('file-drop-zone'))})`, 'the drop zone gone', 5000).catch(() => undefined);
});

// The limit rings of the rail with the hover card of the Claude ring: demo accounts (fake logins, limits from the local usage
// stand-in).
step('limits', async () => {
  const cards = js(USAGE_CARD);
  const shown = (names) => `${js(names)}.every((n) => [...document.querySelectorAll(${cards})].some((c) => c.textContent.includes(n + '@example.com') && /\\d+%/.test(c.textContent)))`;
  await openUsageCard(app, 'codex');
  await until(shown(['jordan']), 'the Codex account with limits', 30000);
  await openUsageCard(app, 'claude');
  await until(shown(['alex', 'sam', 'robin']), 'the Claude accounts with limits', 30000);
  await sleep(1500);
  await screenshot('limits');
  await closeUsageCard(app).catch(() => undefined);
});

step('detached', async () => {
  await runDevelopmentDemo();
  await contextMenu(tid('workspace-tab-development'));
  await menuItem('Move to new window');
  const page = await app.page((t) => t.url.includes('detached='), 'detached window');
  try {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 860, deviceScaleFactor: 1, mobile: false });
    await until(() => page.evaluate(`document.querySelectorAll(${js(CELL)}).length === 4 && ${termText(cells[3].id)}.includes('Ready to review')`).catch(() => false), 'detached grid output');
    await sleep(1500);
    await screenshot('detached', { page });
    await page.click(tid('detached-attach')).catch(() => undefined);
  } finally { page.close(); }
  await until(`!!document.querySelector(${js(tid('workspace-tab-development'))})`, 'grid back in the main window');
});

for (const [name, open] of Object.entries(README_SCREENS)) steps.push({ name, demo: true, run: async () => { await open(app); await screenshot(name); } });

// The SSH view comes after the sessions, so its host cards show which hosts are connected.
const ORDER = ['main', 'ssh-session', 'ssh', 'sftp', 'git', 'git-clone', 'library', 'monitor', 'limits', 'settings', 'find', 'split', 'file-drop', 'grid-dialog', 'palette', 'database', 'sql', 'redis', 'db-connection', 'detached', 'agent-chat', 'threads', 'agent-editor', 'workflows', 'dashboard', 'usage', 'providers'];
steps.sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
const runSteps = steps.filter(s => !only || only.includes(s.name));
if (only && runSteps.length !== only.length) throw new Error(`Unknown step in --only: ${only.filter(n => !steps.some(s => s.name === n)).join(', ')} (steps: ${steps.map(s => s.name).join(', ')})`);
/** Runs the steps on the app in front, each from the view `reset` brings back. */
async function capture(list, reset) {
  for (const { name, run } of list) {
    await reset(app);
    try { await run(); } catch (error) { throw new Error(`Step ${name}: ${error.message}`); }
  }
  if (app.exceptions.length) throw new Error(`Renderer exceptions: ${app.exceptions.join('; ')}`);
}
// Set MC_CAPTURE_ROOT to a generic path if your OS temp path contains a personal name.
const temporaryBase = resolve(process.env.MC_CAPTURE_ROOT ?? tmpdir());
mkdirSync(temporaryBase, { recursive: true });
ws = await createDemoWorkspace({ root: mkdtempSync(join(temporaryBase, 'unimux-readme-')), language: 'en' });
({ project, state: appState, agentCells, devCells: cells, git } = ws);
/** Starts the app on the demo workspace and points the helpers above at it. */
async function launch(extraEnv = {}) {
  app = await launchDemoApp(ws, { extraEnv });
  ({ cdp, evaluate, until, click, insertText, setValue, center, hover, contextMenu, menuItem, parkMouse } = app);
  key = app.keydown; // the app shortcut as a synthetic keydown (key, code, modifiers)
  press = app.key; // a real key press through CDP (key, modifier bits)
}
try {
  copyDemoData(ws);
  await launch();
  if (hold) {
    console.log(JSON.stringify({ port: app.port, pid: process.pid, root: ws.root, ssh: ws.ports.ssh, pg: ws.ports.pg, redis: ws.ports.redis }));
    await new Promise(() => {});
  }
  await until(`!!window.mc && !!window.__mc && document.querySelectorAll(${js(CELL)}).length === 5`, 'the Agents grid');
  // The README shows the version the screenshots were taken with (the release bumps the version later); the Tauri app takes
  // its version from tauri.conf.json, not package.json.
  const version = appVersion();
  await until(`document.querySelector(${js(tid('status-version'))})?.textContent.includes(${JSON.stringify(`v${version}`)})`, `status bar shows v${version}`);
  console.log(`Capturing with version ${version}`);
  // Since 1.2.4 the title bar shows only the logo (a button named unimux), no "unimux" text.
  if (await evaluate(`document.title !== "unimux" || !document.querySelector(${js(`${tid('brand-trigger')}[aria-label=unimux]`)})`)) throw new Error('Expected Unimux branding');
  // The limit rings are on in the app by default; the demo workspace of the screen tour starts without them.
  await evaluate(`${store}.update((st) => ({ ...st, settings: { ...st.settings, showAiUsage: true } }))`);
  await until(`!!document.querySelector(${js(tid('usage-ring-claude'))}) && !!document.querySelector(${js(tid('usage-ring-codex'))})`, 'the limit rings');
  await capture(runSteps.filter((s) => !s.demo), resetView);
  if (argv.includes('--verify')) {
    await resetView(app);
    await selectGrid(app, 'development');
    await evaluate(`${store}.update((st) => ({ ...st, ${LIBRARY_OPEN}, snippetsWidth: 260 }))`);
    await libraryList();
    await verifyWorkspaceUI({ cdp, evaluate, click, key, until, project, cells, screenshot });
    if (app.exceptions.length) throw new Error(`Renderer exceptions: ${app.exceptions.join('; ')}`);
  }
  const demoSteps = runSteps.filter((s) => s.demo);
  if (demoSteps.length) {
    await app.quit();
    await launch(await prepareReadmeDemo(ws));
    await until(`!!window.__mc && ${store}.ready === true`, 'the app on the copy of the demo workspace', 60000);
    await capture(demoSteps, resetAgentView);
  }
  console.log(`Screenshots: ${output}\nIsolated demo data: ${ws.root}`);
} catch (error) {
  console.error(error); process.exitCode = 1;
  if (app?.socket.readyState === WebSocket.OPEN) await screenshot('failure').catch(() => undefined);
} finally {
  await ws.stop();
  await app?.quit();
}
