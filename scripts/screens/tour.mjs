// The screen tour: every screen of the app, opened on the demo workspace (scripts/demo-workspace.mjs) through test ids and
// the renderer's test handle (window.__mc), never by our CSS classes or by translated texts, so it runs in every language.
// scripts/capture-screens.mjs takes a screenshot of each at each scale (the before and after screenshots of 1.3.0).
//
// ScreenDef = { name, mode: 'cli' | 'agent', feature?, fresh?, prepare?(ws), open(app), close?(app) }
//   name     kebab-case, unique (the PNG name)
//   mode     the app mode the screen belongs to (1.2.9 has the CLI mode only)
//   feature  the development feature switch it needs (capture-screens.mjs turns it on through MC_FEATURES)
//   fresh    true: runs on a second app over an empty data dir (the first start)
//   prepare  seeds more data and gives the variables of the app; screens with the same function share one launch
//   open     brings the screen up from the main grid; may return another page of the app (a detached window) to capture
//   close    returns to the main grid (capture-screens.mjs runs resetView of the demo module before every screen as well)
// Later plans append their screens (append-only).
import { CELL, CTRL, STORE, closeFileTabs, closeRight, openProjects, openRight, openSftp, openSshList, selectGrid } from '../demo-workspace.mjs';
import { tid, tidStart } from '../testids.mjs';
import { closeUsageCard, openUsageCard, USAGE_CARD } from '../usage-rings-lib.mjs';
import { AGENT_SCREENS } from './agent-demo.mjs';
import { prepareUsageDemo } from './usage-demo.mjs';

const js = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (selector) => `document.querySelector(${js(selector)})`;
const has = (selector) => `!!${q(selector)}`;
const count = (selector) => `document.querySelectorAll(${js(selector)}).length`;
const setUi = (app, patch) => app.evaluate(`${STORE}.setUi(${patch}), true`);
const updateState = (app, fn) => app.evaluate(`${STORE}.update(${fn}), true`);

// ── shared steps ─────────────────────────────────────────────────────────────────────────────────────────────────────
const SSH_CARD = tid('ssh-card');
const visibleSshCells = `[...document.querySelectorAll(${js(CELL)})].filter((c) => c.querySelector(${js(tid('ssh-host'))}) && c.offsetParent)`;
const DB_TREE_ROW = `${tid('db-tree')} [role=treeitem]`;
const DB_TAB = `${tidStart('db-tab-')}:not([hidden])`;
const dbRow = (name) => `[...document.querySelectorAll(${js(DB_TREE_ROW)})].find((r) => r.querySelector(${js(tid('db-name'))})?.textContent === ${js(name)})`;
const connectionId = (name) => `${STORE}.s.dbConnections.find((c) => c.name === ${js(name)}).id`;

/** Connects the SSH cells of the grid in front (their connect cards). */
async function connectSshCells(app, label) {
  await app.until(`${visibleSshCells}.some((c) => !!c.querySelector(${js(tid('ssh-card-connect'))}))`, `${label}: SSH connect button`);
  await app.evaluate(`${visibleSshCells}.forEach((c) => c.querySelector(${js(tid('ssh-card-connect'))})?.click()), true`);
}

/** Tasks of the Agents grid for the team panel: the coordinator gave them to the two other agents. None is queued, so nothing is sent. */
async function seedTeam(app) {
  await updateState(app, `(st) => {
    const ago = (minutes) => Date.now() - minutes * 60000;
    const task = (id, cellId, title, status, extra) => ({ id, projectId: 'atlas', cellId, fromCellId: 'readme-claude-coordinator', title, prompt: 'Read the plan in docs/plan.md and do this part of it. Report what you changed and which tests ran.', status, delivery: 'native', createdAt: ago(24), updatedAt: ago(6), ...extra });
    return { ...st, automation: { ...st.automation, tasks: [
      task('tour-t1', 'readme-claude-frontend', 'Filter bar on the catalog page', 'in_progress'),
      task('tour-t2', 'readme-codex-review', 'Review the price formatting', 'blocked', { blockedReason: 'Should a negative price be an error or a zero?' }),
      task('tour-t3', 'readme-claude-frontend', 'Read the category helper', 'completed', { result: { summary: 'categories() returns a sorted list without duplicates.', files: ['src/catalog.mjs'], tests: ['node --test: 4 passed'] } }),
    ] } };
  }`);
}

/** Closes the Library column (1.3.0: notes and prompts in one panel; the 1.2.8 flags follow it as setLibraryOpen writes them). */
const closeLibrary = (app) => updateState(app, '(st) => ({ ...st, libraryOpen: false, notesOpen: false, snippetsOpen: false })');

/** Opens the Library column on its list (an item left open by an earlier screen goes back to the list). */
async function openLibrary(app) {
  await openRight(app, 'library');
  if (await app.evaluate(has(tid('library-back')))) await app.click(tid('library-back'));
}

/** Opens the database tree of a connection until its row `child` shows. */
async function openConnection(app, name, child) {
  await openRight(app, 'db');
  await app.until(`!!${dbRow(name)}`, `connection ${name}`);
  if (!(await app.evaluate(`!!${dbRow(child)}`))) await app.evaluate(`${dbRow(name)}.click(), true`);
  await app.until(`!!${dbRow(child)}`, `${child} under ${name}`, 20000);
}

/** Opens the Files panel with the source folder unfolded. */
async function openSourceTree(app) {
  await openRight(app, 'files');
  await app.until(has(tid('explorer-row-src')), 'file tree');
  if (!(await app.evaluate(has(tid('explorer-row-src/catalog.mjs'))))) await app.click(tid('explorer-row-src'));
  await app.until(has(tid('explorer-row-src/catalog.mjs')), 'source file');
}

/** The Settings page with one section in front. */
async function openSettings(app, section) {
  const button = tid(`settings-section-${section}`);
  await app.click(tid('titlebar-settings'));
  await app.until(has(button), 'settings page');
  await app.click(button);
  await app.until(`${q(button)}?.getAttribute('aria-selected') === 'true'`, `settings section ${section}`);
  await app.parkMouse();
}

/** Opens the "..." menu of the Git panel and picks the item `item` (a test id selector). */
async function gitMenu(app, item) {
  await openRight(app, 'git');
  await app.until(`${count(tidStart('git-commit-'))} >= 6 && ${has(tid('git-more'))}`, 'git panel');
  // The menu says what could be done when it was opened: until the panel has read the repository that is less.
  const isReady = `${has(item)} && ${q(item)}.getAttribute('aria-disabled') !== 'true'`;
  for (let tries = 0; tries < 20; tries++) {
    await app.click(tid('git-more'));
    await app.until(has(item), `git menu item ${item}`);
    if (await app.evaluate(isReady)) break;
    await app.key('Escape');
    await sleep(250);
  }
  await app.click(item);
}

/** The tool on the right closed, the projects on the left. */
async function backToProjects(app) { await closeRight(app); await openProjects(app); }

/**
 * A one-cell grid of `profileId` in the Atlas project, opened as the app opens new grids (the automation create_grid);
 * returns its cell id. `closeGrid` closes it again (a question about a running agent is confirmed).
 */
async function openOneCellGrid(app, profileId, name) {
  const ids = await app.evaluate(`window.__mc.actions.openTab('atlas', { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, [{ profileId: ${js(profileId)}, worktree: false }], ${js(name)})`);
  if (!ids?.length) throw new Error(`the grid ${name} did not open`);
  return ids[0];
}
async function closeGrid(app, name) {
  const tabId = await app.evaluate(`${STORE}.s.projects.find((p) => p.id === 'atlas')?.tabs.find((t) => t.name === ${js(name)})?.id ?? null`);
  if (!tabId) return;
  await app.evaluate(`void window.__mc.actions.closeTab('atlas', ${js(tabId)}), true`);
  await sleep(300);
  if (await app.evaluate(has(tid('dialog-confirm')))) await app.click(`${tid('dialog-confirm')} ${tid('confirm-ok')}`);
  await app.until(`!${has(tid(`workspace-tab-${tabId}`))}`, `grid ${name} closed`, 10000);
  await app.until(`!${has(tid('toast'))}`, 'toast gone', 10000).catch(() => undefined);
}

let detached = null;

// ── the screens of 1.2.9 ─────────────────────────────────────────────────────────────────────────────────────────────
/** @type {import('./tour.d.mts').ScreenDef[]} */
export const SCREENS = [
  {
    name: 'main', mode: 'cli',
    async open(app) {
      await app.until(`${count(CELL)} === 5 && ${visibleSshCells}.length === 1`, 'the Agents grid');
      await sleep(500);
      // Connected once (the first scale); later runs find the session up.
      if (await app.evaluate(`${visibleSshCells}.some((c) => !!c.querySelector(${js(tid('ssh-card-connect'))}))`)) await connectSshCells(app, 'main');
      await app.until(`${visibleSshCells}.every((c) => !c.querySelector(${js(SSH_CARD)})) && ${has(`${tid('ssh-bar')} ${tid('ssh-bar-mem')}`)}`, 'SSH session and its status bar').catch(() => undefined);
      await sleep(1500);
    },
  },
  {
    name: 'empty-first-start', mode: 'cli', fresh: true,
    async open(app) {
      await app.until(`${has(tid('language-setup'))} || ${has(tid('titlebar'))}`, 'the first screen');
      await sleep(1000);
    },
  },
  {
    name: 'grid-dialog', mode: 'cli',
    async open(app) {
      await app.click(tid('workspace-tabs-add'));
      await app.until(has(tid('new-menu-grid')), 'the menu of the plus');
      await app.click(tid('new-menu-grid'));
      await app.until(has(tid('dialog-grid-counts')), 'grid dialog');
      if (await app.evaluate(has(tid('grid-template-chip')))) await app.click(tid('grid-template-chip'));
    },
  },
  {
    name: 'palette', mode: 'cli',
    async open(app) {
      await app.click(tid('titlebar-search'));
      await app.until(`${has(tid('palette'))} && ${count(tid('palette-item'))} > 0`, 'command palette');
    },
  },
  {
    name: 'tab-switcher', mode: 'cli',
    async open(app) {
      // Ctrl+Tab held: the shortcut steps the switcher, which shows after its delay while the modifier is down.
      await app.keydown('Tab', 'Tab', CTRL === 4 ? { metaKey: true } : { ctrlKey: true });
      await app.until(has(tid('tab-switcher')), 'tab switcher', 5000);
    },
    async close(app) { await app.keydown('Escape', 'Escape'); },
  },
  {
    name: 'context-menu-cell', mode: 'cli',
    async open(app) {
      await app.until(has(tidStart('cell-head-')), 'cell head');
      await app.contextMenu(tidStart('cell-head-'));
    },
  },
  {
    name: 'projects', mode: 'cli',
    async open(app) { await openProjects(app); await app.until(has(tidStart('project-item-')), 'projects'); },
  },
  {
    name: 'files', mode: 'cli',
    async open(app) { await openSourceTree(app); },
    close: backToProjects,
  },
  {
    name: 'file-editor', mode: 'cli',
    async open(app) {
      await openSourceTree(app);
      await app.click(tid('explorer-row-src/catalog.mjs'));
      await app.until(has(`${tid('file-editor')} .cm-content`), 'editor');
    },
    async close(app) { await closeFileTabs(app); await backToProjects(app); },
  },
  {
    name: 'file-preview', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'file', projectId: 'atlas', relativePath: 'README.md' } }`);
      await app.until(has(tid('dialog-file-preview')), 'file preview');
    },
  },
  {
    name: 'git', mode: 'cli',
    async open(app) {
      await openRight(app, 'git');
      await app.until(`${count(tidStart('git-commit-'))} >= 6`, 'git history');
    },
    close: backToProjects,
  },
  {
    name: 'git-history', mode: 'cli',
    async open(app) {
      await openRight(app, 'git');
      await app.until(`${count(tidStart('git-commit-'))} >= 6`, 'git history');
      await app.click(tidStart('git-commit-'));
      await app.until(has(tid('git-details')), 'commit details');
    },
    close: backToProjects,
  },
  {
    name: 'git-clone', mode: 'cli',
    async open(app) {
      await gitMenu(app, tid('git-menu-clone'));
      await app.until(has(tid('dialog-git-clone')), 'clone dialog');
      await app.setValue(`${tid('dialog-git-clone')} ${tid('git-clone-url')}`, 'https://github.com/example/atlas-api.git');
    },
    async close(app) { await app.key('Escape'); await backToProjects(app); },
  },
  {
    name: 'git-publish', mode: 'cli',
    async open(app) {
      await gitMenu(app, tid('git-menu-publish'));
      await app.until(has(tid('dialog-git-publish')), 'publish dialog');
      await app.until(`!${q(`${tid('dialog-git-publish')} .ui-spinner`)}`, 'the answer about the GitHub sign-in', 15000);
      await sleep(300);
    },
    async close(app) { await app.key('Escape'); await backToProjects(app); },
  },
  {
    name: 'database', mode: 'cli',
    async open(app) {
      await openConnection(app, 'atlas (local)', 'products');
      await app.evaluate(`${dbRow('products')}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true`);
      await app.until(`${count(`${DB_TAB} ${tid('db-gcell')}`)} > 0`, 'products rows', 20000);
      await app.parkMouse();
    },
    async close(app) { await closeFileTabs(app); await backToProjects(app); },
  },
  {
    name: 'sql', mode: 'cli',
    async open(app) {
      await openConnection(app, 'atlas (local)', 'products');
      await app.evaluate(`window.__mc.dbTabs.openSqlTab(${connectionId('atlas (local)')}, 'postgres', ${js('SELECT c.name AS customer, count(*) AS orders\nFROM orders o JOIN customers c ON c.id = o.customer_id\nGROUP BY c.name\nORDER BY orders DESC;')}), true`);
      const editor = `${DB_TAB} ${tid('db-sql-editor')} .cm-content`;
      await app.until(has(editor), 'SQL editor');
      await app.evaluate(`${q(editor)}.focus(), true`);
      await app.key('Enter', CTRL);
      await app.until(`${has(`${DB_TAB} ${tid('db-field-result-rows')}`)} && ${count(`${DB_TAB} ${tid('db-gcell')}`)} > 0`, 'query result', 20000);
      await app.parkMouse();
    },
    async close(app) { await closeFileTabs(app); await backToProjects(app); },
  },
  {
    name: 'redis', mode: 'cli',
    async open(app) {
      await openConnection(app, 'cache (local)', 'db0');
      await app.evaluate(`${dbRow('db0')}.click(), true`);
      // The keys are in the work: catalog, product, then the hash.
      for (const id of ['redis-folder-catalog:', 'redis-folder-catalog:product:', 'redis-key-catalog:product:orb-01']) {
        await app.until(`!!document.querySelector(${js(tid(id))})`, id, 20000);
        if (id.startsWith('redis-key-') || !(await app.evaluate(`document.querySelector(${js(tid(id))}).getAttribute('aria-expanded') === 'true'`))) await app.evaluate(`document.querySelector(${js(tid(id))}).click(), true`);
      }
      await app.until(`document.body.innerText.includes('Orbit desk lamp')`, 'the hash in the key browser');
      await app.parkMouse();
    },
    async close(app) { await closeFileTabs(app); await backToProjects(app); },
  },
  {
    name: 'db-connection', mode: 'cli',
    async open(app) {
      await openRight(app, 'db');
      // The trees opened before fold away: only the drawn rows of a long tree are there to press.
      for (const name of ['atlas (local)', 'cache (local)']) await app.evaluate(`(() => { const row = ${dbRow(name)}; if (row?.getAttribute('aria-expanded') === 'true') row.click(); return true; })()`);
      const edit = `document.querySelector('[data-testid="db-edit-' + ${connectionId('atlas (production)')} + '"]')`;
      await app.until(`!!${edit}`, 'production connection');
      await app.evaluate(`${edit}.click(), true`);
      await app.until(has(tid('dialog-db-connection')), 'connection form');
    },
    close: backToProjects,
  },
  {
    name: 'ssh', mode: 'cli',
    async open(app) {
      await openSshList(app);
      await app.until(has(tidStart('ssh-tile-')), 'the hosts');
      await app.parkMouse();
    },
  },
  {
    name: 'ssh-session', mode: 'cli',
    async open(app) {
      await selectGrid(app, 'logs');
      await app.until(`${visibleSshCells}.length === 2`, 'two SSH cells');
      if (await app.evaluate(`${visibleSshCells}.some((c) => !!c.querySelector(${js(tid('ssh-card-connect'))}))`)) await connectSshCells(app, 'ssh-session');
      await app.until(`${visibleSshCells}.some((c) => !c.querySelector(${js(SSH_CARD)})) && ${has(`${tid('ssh-bar')} ${tid('ssh-bar-mem')}`)}`, 'web-2 connected');
      await sleep(2000);
    },
    async close(app) {
      // An unanswered host key question would come back as a toast on later screens: trust the key once.
      await app.evaluate(`${visibleSshCells}.forEach((c) => c.querySelector(${js(tid('ssh-hostkey-once'))})?.click()), true`).catch(() => undefined);
    },
  },
  {
    name: 'sftp', mode: 'cli',
    async open(app) {
      await openSftp(app);
      const remoteList = `${tid('sftp-pane-remote')} ${tid('sftp-list')}`;
      if (!(await app.evaluate(has(remoteList)))) {
        await app.until(`${count(tid('sftp-host-option'))} > 0`, 'host picker');
        await app.click(tid('sftp-host-option'), 'web-1', { partial: true });
      }
      await app.until(`${count(`${remoteList} ${tidStart('sftp-row-remote-')}`)} > 0 && ${count(tidStart('sftp-row-local-'))} > 0`, 'both panes listed', 20000);
      await app.parkMouse();
    },
  },
  {
    name: 'notes', mode: 'cli',
    async open(app) {
      await openLibrary(app);
      await app.until(has(tid('library-card-note-release')), 'notes list');
      await app.click(tid('library-card-note-release'));
      await app.until(has(tid('library-editor')), 'note editor');
      await app.click(tid('note-mode-preview'));
      await app.until(has(tid('note-preview')), 'note preview');
    },
    async close(app) { await closeLibrary(app); },
  },
  {
    name: 'snippets', mode: 'cli',
    async open(app) {
      await openLibrary(app);
      await app.until(`${count(`${tidStart('library-card-')}[data-kind="prompt"]`)} === 3`, 'prompts');
    },
    async close(app) { await closeLibrary(app); },
  },
  {
    name: 'monitor', mode: 'cli',
    async open(app) { await openRight(app, 'monitor'); await app.until(has(tid('monitor-panel')), 'monitor'); await sleep(2500); },
    close: backToProjects,
  },
  {
    // Two agents of the project that is not in front ask: they are above the projects.
    name: 'waiting', mode: 'cli',
    async open(app) {
      await openProjects(app);
      await app.evaluate(`(window.__mc.actions.switchProject('api'), true)`);
      await sleep(500);
      const ask = (id, wait) => app.evaluate(`(${STORE}.setUi((ui) => ({ waits: { ...ui.waits, ${JSON.stringify(id)}: { ...${JSON.stringify(wait)}, since: Date.now() - 6 * 60000 } } })), true)`);
      await ask('readme-claude-coordinator', { kind: 'question' });
      await ask('readme-claude-frontend', { kind: 'permission', tool: 'Bash' });
      await app.until(`${has(tid('needs-group'))} && ${has(tid('need-cell-readme-claude-frontend'))}`, 'who needs the user');
      await app.parkMouse();
    },
    close: (app) => app.evaluate(`(window.__mc.actions.switchProject('atlas'), true)`),
  },
  {
    name: 'rail-more', mode: 'cli',
    async open(app) { await app.click(tid('rail-more')); await app.until(has(tid('rail-more-usage')), 'the "..." menu'); await app.parkMouse(); },
    async close(app) { await app.click(tid('rail-more')); await app.until(`!${has(tid('rail-more-usage'))}`, '"..." menu closed'); },
  },
  {
    // An app of its own: the usage of the demo belongs to this screen only.
    name: 'usage', mode: 'cli', feature: 'usageLedger', prepare: prepareUsageDemo,
    async open(app) {
      await app.click(tid('rail-more'));
      await app.until(has(tid('rail-more-usage')), 'the "..." menu');
      await app.click(tid('rail-more-usage'));
      await app.until(`${has(tid('usage-figure-tokens'))} && /Codex/.test(${q(tid('usage-page'))}.textContent) && /Claude/.test(${q(tid('usage-page'))}.textContent)`, 'the usage of Claude and Codex', 60000);
      await app.parkMouse();
      await sleep(2000);
    },
    close: backToProjects,
  },
  {
    name: 'provider-detail', mode: 'cli',
    async open(app) {
      await openSettings(app, 'providers');
      await app.until(has(tid('provider-row-gemini')), 'the provider list', 20000);
      await app.click(tid('provider-open-gemini'));
      await app.until(has(tid('provider-detail-gemini')), 'the provider page');
      await sleep(500);
    },
  },
  {
    name: 'team', mode: 'cli',
    async open(app) {
      await seedTeam(app);
      await openRight(app, 'team');
      // Without a task: the tab stays where it was opened.
      await updateState(app, `(st) => ({ ...st, automation: { ...st.automation, tasks: [] } })`);
      await app.until(has(tid('team-empty')), 'the tab without tasks');
    },
    close: closeRight,
  },
  {
    name: 'limits', mode: 'cli',
    async open(app) {
      await updateState(app, `(st) => ({ ...st, settings: { ...st.settings, showAiUsage: true } })`);
      await app.until(has(tid('usage-ring-codex')), 'limit rings', 30000);
      await openUsageCard(app, 'claude');
      await app.until(`${count(USAGE_CARD)} >= 3`, 'account cards', 30000);
      await sleep(1000);
    },
    async close(app) {
      await closeUsageCard(app);
      await updateState(app, `(st) => ({ ...st, settings: { ...st.settings, showAiUsage: false } })`);
    },
  },
  {
    name: 'accounts-switcher', mode: 'cli',
    async open(app) {
      await updateState(app, `(st) => ({ ...st, settings: { ...st.settings, showAiUsage: true } })`);
      await openUsageCard(app, 'codex');
      await app.until(has(tidStart('usage-card-menu-')), 'the accounts of Codex', 30000);
    },
    async close(app) {
      await closeUsageCard(app);
      await updateState(app, `(st) => ({ ...st, settings: { ...st.settings, showAiUsage: false } })`);
    },
  },
  {
    name: 'conv-search', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'conversations' } }`);
      await app.until(has(tid('dialog-conversation-search')), 'conversation search');
      await sleep(1500);
    },
  },
  {
    name: 'conv-export', mode: 'cli',
    async open(app) {
      // The coordinator's Claude session of the demo (its transcript is in the scratch home).
      await setUi(app, `{ modal: { kind: 'convExport', source: (({ cli, id }) => ({ cli, id }))(${STORE}.s.projects.find((p) => p.id === 'atlas').tabs.find((t) => t.id === 'agents').cells[0].session) } }`);
      await app.until(has(tid('dialog-conv-export')), 'conversation export');
      await sleep(1000);
    },
  },
  {
    name: 'install', mode: 'cli',
    async open(app) {
      await app.evaluate(`window.__mc.actions.offerInstall('codex'), true`);
      await app.until(has(tid('dialog-install')), 'install window');
    },
    async close(app) { if (await app.evaluate(has(tid('dialog-install-close')))) await app.click(tid('dialog-install-close')); await setUi(app, `{ install: null }`); },
  },
  {
    name: 'cell-start-card', mode: 'cli',
    async open(app) {
      // A Claude profile whose stand-in stays silent (--demo-wait), so its cell keeps the start card.
      await updateState(app, `(st) => ({ ...st, profiles: [...st.profiles.filter((p) => p.id !== 'tour-slow'), { id: 'tour-slow', name: 'Claude Code', cli: 'claude', args: '--demo-wait', color: '#d97757' }] })`);
      const cellId = await openOneCellGrid(app, 'tour-slow', 'Start');
      await app.until(has(`${tid(`cell-${cellId}`)} ${tid('cell-start')}`), 'start card', 15000);
    },
    async close(app) {
      await closeGrid(app, 'Start');
      await updateState(app, `(st) => ({ ...st, profiles: st.profiles.filter((p) => p.id !== 'tour-slow') })`);
    },
  },
  {
    name: 'cli-missing', mode: 'cli',
    async open(app) {
      // Codex counts as missing for a moment: a new Codex cell is held and shows its install card.
      await app.evaluate(`window.__mc.actions.applyCliStatus({ codex: { cli: 'codex', state: 'missing' } }), true`);
      const cellId = await openOneCellGrid(app, 'codex', 'Missing');
      await app.until(has(`${tid(`cell-${cellId}`)} ${tid('cli-missing')}`), 'install card', 15000);
    },
    async close(app) {
      await closeGrid(app, 'Missing');
      await app.evaluate(`window.__mc.actions.recheckCli('codex').then(() => true)`);
    },
  },
  ...['general', 'appearance', 'chat', 'voice', 'alerts', 'shortcuts', 'providers', 'behaviour', 'terminal', 'advanced'].map((section) => ({
    name: `settings-${section}`, mode: 'cli',
    open: (app) => openSettings(app, section),
  })),
  {
    name: 'detached-grid', mode: 'cli',
    async open(app) {
      await selectGrid(app, 'development');
      await app.evaluate(`window.__mc.detach.detachKey('grid:development', 'menu')`);
      detached = await app.page((t) => t.url.includes('detached='), 'detached window');
      await detached.setScale(app.scale());
      await detached.until(`${count(CELL)} === 4`, 'detached grid');
      await sleep(1500);
      return detached;
    },
    async close(app) {
      if (detached) {
        await detached.click(tid('detached-attach')).catch(() => undefined);
        detached.close();
        detached = null;
      }
      await app.until(`${q(tid('workspace-tab-development'))}?.dataset.kind === 'grid'`, 'grid back in the main window', 15000);
    },
  },
  {
    name: 'changelog', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'changelog' } }`);
      await app.until(has(`${tid('news-page')} .news-text`), 'changelog');
      await sleep(1000);
    },
  },
  // ── the other restyled screens of 1.3.0 ──
  {
    name: 'find-replace', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'search', projectId: 'atlas' } }`);
      await app.until(has(tid('dialog-find-replace')), 'find and replace');
      await app.setValue(tid('find-query'), 'product');
      await app.setValue(tid('find-replacement'), 'item');
      await app.until(`${count(tid('find-match'))} > 0 && !${q(tid('find-rerun'))}.disabled`, 'the matches', 20000);
      await sleep(300);
    },
  },
  {
    name: 'project-editor', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'project', projectId: 'atlas' } }`);
      await app.until(has(tid('dialog-project')), 'project editor');
    },
  },
  {
    name: 'history', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'history', projectId: 'atlas' } }`);
      await app.until(has(tid('dialog-history')), 'history');
      await sleep(1500);
    },
  },
  {
    name: 'agent-prompt', mode: 'cli',
    async open(app) {
      await setUi(app, `{ modal: { kind: 'agentPrompt', tabId: 'agents' } }`);
      await app.until(has(tidStart('agent-prompt-row-')), 'the agents to prompt');
    },
  },
  {
    name: 'team-task', mode: 'cli',
    async open(app) {
      await seedTeam(app);
      await openRight(app, 'team');
      await app.until(`${has(tidStart('team-task-'))} || ${has(tid('team-detail'))}`, 'the tasks');
      if (!(await app.evaluate(has(tid('team-detail'))))) await app.click(tidStart('team-task-'));
      await app.until(has(tid('team-detail')), 'the open task');
      await app.parkMouse();
    },
    async close(app) {
      await closeRight(app);
      await updateState(app, `(st) => ({ ...st, automation: { ...st.automation, tasks: [] } })`);
    },
  },
  {
    name: 'ssh-host-editor', mode: 'cli',
    async open(app) {
      await openSshList(app);
      await app.until(has(tid('ssh-host-edit')), 'the hosts');
      await app.evaluate(`${q(tid('ssh-host-edit'))}.click(), true`);
      await app.until(has(`${tid('ssh-detail')} [data-field=label]`), 'host editor');
      await app.parkMouse();
    },
  },
  // ── Agent mode (1.3.0) ──
  ...AGENT_SCREENS,
];
