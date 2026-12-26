// Real-app check of 1.0.0 "grid tabs across projects" (npm run build:check first). No real Claude or Codex runs: the grids hold shell
// cells whose profile is switched to "claude" in Settings after they started (the running shells stay shells), and the agent
// status is faked with the 'cell:hook' event main sends for a real hook (the technique of verify-agent-close.mjs). PATH is cut to
// the Windows folders, so even a restarted cell could not find a real CLI.
// The cells are cmd shells (cmd.exe is in the cut PATH), so they start and the screenshots show working terminals.
// Checks: the grids of two projects are tabs of one strip (project colour bar, project name in the tooltip, the project name as a
// prefix when two grids share a name); clicking a grid of the other project switches the project (sidebar and Files follow);
// Ctrl+Tab goes to the recently used tabs across projects (1.1.1); a drag across projects reorders the strip and the order survives a restart
// (state.json); closing a grid with a working agent asks (Cancel keeps it); Mod+Shift+W with a file tab in front closes only
// the file tab, not the grid with the working agent behind it; "All tabs" groups by project.
// Screenshots: D:\Projekty\_shots\100-tabs-*.png
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp, scratchRoot, sleep, writeState } from './ssh-ui-lib.mjs';
import { removeScratch } from './app-env.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const TAB = tidStart('workspace-tab-');
const ACTIVE_TAB = `${TAB}[aria-selected="true"]`;
const GRID_TAB = `${TAB}[data-kind="grid"]`;
const SETTINGS_TAB = tid('workspace-tab-settings');
const ACTIVE_PROJECT_NAME = `${tidStart('project-item-')}[aria-current="true"] ${tid('project-name')}`;

const P = { alpha: randomUUID(), beta: randomUUID() };
const T = { alphaMain: randomUUID(), alphaNotes: randomUUID(), betaBuild: randomUUID(), betaMain: randomUUID() };
const C = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID() };
const layout = (n) => ({ cols: n, rows: 1, areas: Array.from({ length: n }, (_, i) => ({ col: i, row: 0, colSpan: 1, rowSpan: 1 })) });

const root = scratchRoot('gridtabs');
const alphaPath = join(root, 'project');
const betaPath = join(root, 'beta');
mkdirSync(betaPath, { recursive: true });
writeFileSync(join(alphaPath, 'notes.txt'), 'alpha notes\n');
writeFileSync(join(betaPath, 'beta-only.txt'), 'beta\n');
writeState(root, {
  version: 1, settings: { language: 'en', agentModeIntroDismissed: true, backgroundLoad: 'visible', shell: 'cmd' }, activeProjectId: P.alpha,
  profiles: [{ id: 'fake', name: 'Fake agent', cli: 'shell', args: '', color: '#8b5cf6' }],
  projects: [
    { id: P.alpha, name: 'Alpha', path: alphaPath, color: '#3b82f6', archive: [], activeTabId: T.alphaMain, tabs: [
      { id: T.alphaMain, name: 'Main', layout: layout(1), cells: [{ id: C.a, profileId: 'fake', name: 'Reviewer' }] },
      { id: T.alphaNotes, name: 'Notes', layout: layout(1), cells: [{ id: C.b, profileId: 'fake' }] },
    ] },
    { id: P.beta, name: 'Beta', path: betaPath, color: '#22c55e', archive: [], activeTabId: T.betaBuild, tabs: [
      { id: T.betaBuild, name: 'Build', layout: layout(1), cells: [{ id: C.c, profileId: 'fake', name: 'Builder' }] },
      { id: T.betaMain, name: 'Main', layout: layout(1), cells: [{ id: C.d, profileId: 'fake' }] },
    ] },
  ],
});

const env = { PATH: ['C:\\Windows\\System32', 'C:\\Windows', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0'].join(';'), Path: null };
let app;
let main;
const results = [];
const ok = (name) => { results.push(name); console.log(`OK ${name}`); };
const fail = (message) => { throw new Error(message); };
/** The state is written to disk with a delay, a longer one while the computer is busy: waits until `read(state)` is `expected`. */
async function savedAs(read, expected, label) {
  let got;
  for (const end = Date.now() + 15000; Date.now() < end; await sleep(250)) {
    // Not whole while it is being replaced.
    try { got = JSON.stringify(read(JSON.parse(readFileSync(join(root, 'data', 'state.json'), 'utf8')))); } catch { continue; }
    if (got === JSON.stringify(expected)) return;
  }
  fail(`${label} in state.json: ${got}, expected ${JSON.stringify(expected)}`);
}
try {
  app = await launchApp(root, env, [], { main: true });
  main = app.main;
  const tabSel = (tabId) => `document.querySelector(${js(tid(`workspace-tab-${tabId}`))})`;
  const selectTab = (tabId) => app.evaluate(`${tabSel(tabId)}.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })), true`);
  /** The strip as the user sees it: workspace ids left to right. */
  const strip = () => app.evaluate(`[...document.querySelectorAll(${js(`${tid('workspace-tabs')} ${TAB}`)})].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((el) => el.dataset.workspaceId)`);
  const activeKey = () => app.evaluate(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId ?? null`);
  // The rail tile of the open panel collapses it, so a panel is only clicked when it is not the shown one.
  const showPanel = async (id) => { if (!(await app.evaluate(`document.querySelector('#${id}-view')?.getAttribute('aria-selected') === 'true'`))) await app.click(`#${id}-view`); };
  const activeProject = async () => { await showPanel('projects'); return app.evaluate(`document.querySelector(${js(ACTIVE_PROJECT_NAME)})?.textContent ?? null`); };
  const projectIs = async (name, label) => { await showPanel('projects'); await app.until(`document.querySelector(${js(ACTIVE_PROJECT_NAME)})?.textContent === ${JSON.stringify(name)}`, label); };
  const filesShow = async (path, label) => { await showPanel('files'); await app.until(`!!document.querySelector(${js(tid(`explorer-row-${path}`))})`, label); };
  const dialogText = () => app.evaluate(`document.querySelector(${js(tid('dialog-confirm'))})?.textContent ?? ''`);
  const key = async (code, keyName, vk, modifiers) => {
    for (const type of ['rawKeyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  };
  const CTRL = 2;
  const SHIFT = 8;
  /** 1.1.1: Ctrl+Tab switches when Ctrl is released (held, it walks further through the recently used tabs). */
  const ctrlTab = async (modifiers) => {
    await app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: CTRL });
    await key('Tab', 'Tab', 9, modifiers);
    await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 });
  };

  // 1. Both projects' grids are tabs of the strip.
  await app.until(`document.querySelectorAll(${js(GRID_TAB)}).length === 4`, 'four grid tabs');
  const tabs = await app.evaluate(`[...document.querySelectorAll(${js(GRID_TAB)})].map((t) => ({ id: t.dataset.workspaceId, project: t.dataset.projectId, label: t.querySelector(${js(tid('tab-label'))})?.textContent, title: t.title, icon: getComputedStyle(t.querySelector(${js(tid('tab-type-icon'))})).color }))`);
  const byId = Object.fromEntries(tabs.map((t) => [t.id.slice(5), t]));
  if (byId[T.betaBuild].project !== P.beta || byId[T.alphaNotes].project !== P.alpha) fail(`project ids: ${JSON.stringify(tabs)}`);
  if (byId[T.alphaMain].label !== 'Alpha · Main' || byId[T.betaMain].label !== 'Beta · Main' || byId[T.betaBuild].label !== 'Build') fail(`labels: ${JSON.stringify(tabs)}`);
  if (!byId[T.betaBuild].title.includes('Project: Beta')) fail(`tooltip: ${byId[T.betaBuild].title}`);
  if (byId[T.alphaNotes].icon !== 'rgb(59, 130, 246)' || byId[T.betaBuild].icon !== 'rgb(34, 197, 94)') fail(`icon colours: ${JSON.stringify(tabs)}`);
  ok('the grids of both projects are tabs of one strip with the project colour, tooltip and a prefix for the shared name');

  // Every grid once so its shell starts (only shown cells start), ending on Alpha / Main.
  for (const id of [T.alphaNotes, T.betaMain, T.betaBuild, T.alphaMain]) { await selectTab(id); await sleep(1200); }
  await app.until(`document.querySelectorAll(${js(`${tidStart('cell-')}[data-cell-id] .xterm`)}).length >= 1`, 'terminals');
  await app.screenshot('100-tabs-strip.png');

  // 2. A click on a grid of the other project switches the project (sidebar and Files follow) and the grid.
  await filesShow('notes.txt', 'Alpha files');
  await selectTab(T.betaBuild);
  await filesShow('beta-only.txt', 'Files follow to Beta');
  await projectIs('Beta', 'Beta active in the sidebar');
  if ((await activeKey()) !== `grid:${T.betaBuild}`) fail(`active tab after the click: ${await activeKey()}`);
  if ((await app.evaluate(`document.querySelectorAll(${js(GRID_TAB)}).length`)) !== 4) fail('switching closed a grid');
  await app.screenshot('100-tabs-switch.png');
  ok('a click on a grid of the other project switches the project, the sidebar and Files');

  // 3. Ctrl+Tab goes to the recently used tabs across projects (1.1.1; until 1.1.0 it walked the strip order).
  // The strip starts in the sidebar order (no saved order yet): Alpha / Main, Alpha / Notes, Beta / Build, Beta / Main.
  const initial = await strip();
  if (JSON.stringify(initial) !== JSON.stringify([T.alphaMain, T.alphaNotes, T.betaBuild, T.betaMain].map((id) => `grid:${id}`))) fail(`initial strip: ${JSON.stringify(initial)}`);
  await selectTab(T.alphaNotes);
  await projectIs('Alpha', 'Alpha / Notes in front');
  await app.evaluate(`(document.activeElement?.blur(), true)`);
  // Used most recently: Alpha / Notes, Beta / Build, Alpha / Main, Beta / Main.
  await ctrlTab(CTRL);
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId === ${JSON.stringify(`grid:${T.betaBuild}`)}`, 'Ctrl+Tab from Alpha / Notes to Beta / Build', 5000);
  await projectIs('Beta', 'Ctrl+Tab switched to Beta');
  await ctrlTab(CTRL);
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId === ${JSON.stringify(`grid:${T.alphaNotes}`)}`, 'Ctrl+Tab back to Alpha / Notes', 5000);
  await ctrlTab(CTRL | SHIFT);
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId === ${JSON.stringify(`grid:${T.betaMain}`)}`, 'Ctrl+Shift+Tab to the least recently used tab', 5000);
  await selectTab(T.betaBuild);
  ok('Ctrl+Tab toggles between the two recently used tabs across projects, Ctrl+Shift+Tab goes to the least recent one');

  // 4. Drag Beta / Build before Alpha / Main (across projects); the order is saved in state.json.
  const dragCard = async (source, target, after) => {
    await app.evaluate(`window.cardTransfer = new DataTransfer(); document.querySelector('[data-workspace-id="${source}"]').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.cardTransfer })), true`);
    await app.until(`!!document.querySelector('[data-dragging]')`, 'drag started');
    const drop = (type) => `(() => { const el = document.querySelector('[data-workspace-id="${target}"]'); const b = el.getBoundingClientRect(); el.dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: window.cardTransfer, clientX: ${after} ? b.right - 2 : b.left + 2 })); return true; })()`;
    await app.evaluate(drop('dragover'));
    await app.until(`!!document.querySelector('[data-drop]')`, 'drop indicator');
    await app.evaluate(drop('drop'));
    await app.until(`!document.querySelector('[data-dragging], [data-drop]')`, 'drag cleanup');
  };
  await dragCard(`grid:${T.betaBuild}`, `grid:${T.alphaMain}`, false);
  const moved = await strip();
  if (moved.indexOf(`grid:${T.betaBuild}`) !== moved.indexOf(`grid:${T.alphaMain}`) - 1) fail(`order after the drag: ${JSON.stringify(moved)}`);
  const grids = (ids) => ids.filter((id) => id.startsWith('grid:'));
  await savedAs((state) => grids(state.workspaceOrder), grids(moved), 'order');
  // Inside a project too, and the project's grid list (the sidebar and its "last 3") follows the strip.
  await dragCard(`grid:${T.alphaNotes}`, `grid:${T.alphaMain}`, false);
  await app.until(`(() => { const ids = [...document.querySelectorAll(${js(`${tid('workspace-tabs')} ${TAB}`)})].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((el) => el.dataset.workspaceId); return ids.indexOf('grid:${T.alphaNotes}') === ids.indexOf('grid:${T.alphaMain}') - 1; })()`, 'Notes before Main');
  await showPanel('projects');
  await app.until(`(() => { const names = [...document.querySelectorAll(${js(tidStart('project-item-'))})].find((p) => p.querySelector(${js(tid('project-name'))})?.textContent === 'Alpha').parentElement.querySelectorAll(${js(`${tidStart('project-grid-')} ${tid('grid-name')}`)}); return [...names].map((n) => n.textContent).join(',') === 'Notes,Main'; })()`, 'sidebar follows the strip');
  await savedAs((state) => state.projects.find((p) => p.id === P.alpha).tabs.map((t) => t.id), [T.alphaNotes, T.alphaMain], 'Alpha grids');
  await app.screenshot('100-tabs-reordered.png');
  ok('a drag across projects reorders the strip and the order is in state.json; the sidebar list follows the strip');

  // 5. "All tabs", there while the tabs do not fit, lists the entries grouped by project.
  if (await app.evaluate(`!!document.querySelector(${js(tid('workspace-tabs-all'))})`)) fail('the list of all tabs shows though every tab fits');
  await app.cdp('Emulation.setDeviceMetricsOverride', { width: 620, height: 700, deviceScaleFactor: 1, mobile: false });
  await app.until(`!!document.querySelector(${js(tid('workspace-tabs-all'))})`, 'the list of all tabs in a narrow window');
  await app.click(tid('workspace-tabs-all'));
  await app.until(`!!document.querySelector(${js(tid('context-menu'))})`, 'all tabs menu');
  const menu = await app.evaluate(`(document.querySelector(${js(tid('context-menu'))})).innerText`);
  const lines = menu.split('\n').map((l) => l.trim()).filter(Boolean);
  const alphaAt = lines.indexOf('Alpha');
  const betaAt = lines.indexOf('Beta');
  if (alphaAt < 0 || betaAt < 0 || !lines.slice(alphaAt, alphaAt + 3).some((l) => l.startsWith('Notes')) || !lines.slice(betaAt).includes('Build') || betaAt < alphaAt) fail(`all tabs menu: ${JSON.stringify(lines)}`);
  await app.screenshot('100-tabs-all-menu.png');
  await app.press('Escape');
  await app.evaluate(`(document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), true)`);
  await app.cdp('Emulation.clearDeviceMetricsOverride');
  ok(`"All tabs" groups the entries by project: ${JSON.stringify(lines)}`);

  // 6. The cells become "agents" (profile cli claude in Settings; the running shells stay shells).
  await app.click(tid('titlebar-settings'));
  await app.until(`!!document.querySelector(${js(tid('settings-section-advanced'))})`, 'settings page');
  await app.click(tid('settings-section-advanced'));
  await app.until(`!!document.querySelector('[data-settings-row="advanced.profiles"] button')`, 'terminal commands row');
  await app.click('[data-settings-row="advanced.profiles"] button');
  await app.until(`!!document.querySelector('#settings-profile-cli-fake')`, 'profile card');
  await app.click('#settings-profile-cli-fake');
  await app.click('[role=option]', 'Claude Code');
  await sleep(300);
  // Settings is a tab of the strip: Mod+Tab leaves it (it used to be blocked there).
  if ((await activeKey()) !== 'settings') fail(`Settings not in front: ${await activeKey()}`);
  await app.evaluate(`(document.activeElement?.blur(), true)`);
  await ctrlTab(CTRL);
  await app.until(`!!document.querySelector(${js(ACTIVE_TAB)}) && document.querySelector(${js(ACTIVE_TAB)}).dataset.workspaceId !== 'settings'`, 'Mod+Tab leaves Settings', 5000);
  if (!(await app.evaluate(`!!document.querySelector(${js(SETTINGS_TAB)})`))) fail('Mod+Tab closed Settings');
  ok(`Mod+Tab leaves Settings (now ${await activeKey()})`);
  await app.click(SETTINGS_TAB);
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId === 'settings'`, 'Settings in front again');
  // Mod+Shift+W with Settings in front closes Settings only.
  await key('KeyW', 'W', 87, CTRL | SHIFT);
  await app.until(`!document.querySelector(${js(SETTINGS_TAB)})`, 'Settings closed by Mod+Shift+W');
  if ((await app.evaluate(`document.querySelectorAll(${js(GRID_TAB)}).length`)) !== 4) fail('Mod+Shift+W in Settings closed a grid');

  // 7. Closing a grid of the other project with a working agent asks; Cancel keeps it.
  await selectTab(T.betaBuild);
  await projectIs('Beta', 'Beta again');
  await main.hook(C.a, 'prompt'); // Reviewer in Alpha / Main works
  await sleep(600);
  await app.evaluate(`${tabSel(T.alphaMain)}.querySelector(${js(tid('tab-close'))}).click(), true`);
  await app.until(`!!document.querySelector(${js(tid('dialog-confirm'))})`, 'close question');
  const text = await dialogText();
  if (!text.includes('Close a tab where agents are working?') || !text.includes('Reviewer')) fail(`dialog: ${text}`);
  await app.screenshot('100-tabs-close-asks.png');
  await app.click(tid('confirm-cancel'), 'Cancel');
  await sleep(400);
  if (!(await app.evaluate(`!!${tabSel(T.alphaMain)}`))) fail('Cancel closed the grid');
  ok('closing a grid with a working agent asks (also from another project); Cancel keeps it');

  // 8. Mod+Shift+W with a file tab in front closes only the file tab (no question, the grid with the working agent stays).
  await selectTab(T.alphaMain);
  await projectIs('Alpha', 'Alpha again');
  await filesShow('notes.txt', 'Alpha files again');
  await app.click(tid('explorer-row-notes.txt'));
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.kind === 'file'`, 'file tab in front');
  // The file tab of Alpha stays in the strip while Beta is on screen; clicking it switches back to Alpha.
  const fileSel = `document.querySelector(${js(`${tid('workspace-tabs')} ${TAB}[data-kind="file"]`)})`;
  await selectTab(T.betaBuild);
  await projectIs('Beta', 'Beta with the Alpha file open');
  const fileTab = await app.evaluate(`(() => { const t = ${fileSel}; return t && { project: t.dataset.projectId, title: t.title }; })()`);
  if (!fileTab || fileTab.project !== P.alpha || !fileTab.title.includes('Project: Alpha')) fail(`Alpha file tab while Beta is shown: ${JSON.stringify(fileTab)}`);
  await app.screenshot('100-tabs-file-other-project.png');
  await app.evaluate(`${fileSel}.click(), true`);
  await projectIs('Alpha', 'the file tab switches to Alpha');
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.kind === 'file' && !!document.querySelector(${js(tid('file-editor'))})`, 'file in front again');
  ok('a file tab of another project stays in the strip and names it in its tooltip; clicking it switches the project');
  await app.screenshot('100-tabs-file-front.png');
  await app.evaluate(`(document.activeElement?.blur(), true)`);
  await key('KeyW', 'W', 87, CTRL | SHIFT);
  await app.until(`!document.querySelector(${js(`${TAB}[data-kind="file"]`)})`, 'file tab closed', 5000);
  await sleep(600);
  if (await app.evaluate(`!!document.querySelector(${js(tid('dialog-confirm'))})`)) fail(`Mod+Shift+W asked about the grid: ${await dialogText()}`);
  if (!(await app.evaluate(`!!${tabSel(T.alphaMain)}`))) fail('Mod+Shift+W closed the grid behind the file');
  if ((await activeKey()) !== `grid:${T.alphaMain}`) fail(`after closing the file: ${await activeKey()}`);
  ok('Mod+Shift+W with a file tab in front closes only the file tab');
  await main.hook(C.a, 'stop');
  await sleep(500);

  // The profile goes back to a plain shell, so the cells start again after the restart (no real CLI is ever looked for).
  await app.click(tid('titlebar-settings'));
  await app.until(`!!document.querySelector(${js(tid('settings-section-advanced'))})`, 'settings page (back to shell)');
  await app.click(tid('settings-section-advanced'));
  await app.until(`!!document.querySelector('[data-settings-row="advanced.profiles"] button')`, 'terminal commands row');
  await app.click('[data-settings-row="advanced.profiles"] button');
  await app.until(`!!document.querySelector('#settings-profile-cli-fake')`, 'profile card (back to shell)');
  await app.click('#settings-profile-cli-fake');
  await app.click('[role=option]', 'shell');
  await sleep(300);
  await app.click(`${SETTINGS_TAB} ${tid('tab-close')}`);
  await app.until(`!document.querySelector(${js(SETTINGS_TAB)})`, 'Settings closed');
  await sleep(1500); // the state is written to disk with a short delay

  // 9. Restart: the order of the strip is the same.
  const orderBefore = await strip();
  main.close();
  main = undefined;
  await app.close();
  app = undefined;
  await sleep(1500);
  app = await launchApp(root, env);
  await app.until(`document.querySelectorAll(${js(GRID_TAB)}).length === 4`, 'four grid tabs after the restart');
  await sleep(500);
  const orderAfter = await strip();
  if (JSON.stringify(orderAfter) !== JSON.stringify(orderBefore)) fail(`order after the restart ${JSON.stringify(orderAfter)} vs ${JSON.stringify(orderBefore)}`);
  if ((await activeProject()) !== 'Alpha') fail(`active project after the restart: ${await activeProject()}`);
  await app.screenshot('100-tabs-after-restart.png');
  ok('the order of the strip survives a restart');

  // 10. Closing the grid in front brings its strip neighbour to the front, also when that one belongs to another project.
  const owners = await app.evaluate(`[...document.querySelectorAll(${js(`${tid('workspace-tabs')} ${GRID_TAB}`)})].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((el) => [el.dataset.workspaceId, el.dataset.projectId])`);
  const at = owners.findIndex(([, project], i) => owners[i + 1] && owners[i + 1][1] !== project);
  if (at < 0) fail(`no neighbours of different projects: ${JSON.stringify(owners)}`);
  const [closing, closingProject] = owners[at];
  const [neighbour, neighbourProject] = owners[at + 1];
  const closingId = closing.slice(5);
  await selectTab(closingId);
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId === ${JSON.stringify(closing)}`, 'grid to close in front');
  await app.evaluate(`${tabSel(closingId)}.querySelector(${js(tid('tab-close'))}).click(), true`);
  await app.until(`!${tabSel(closingId)}`, 'grid closed');
  await app.until(`document.querySelector(${js(ACTIVE_TAB)})?.dataset.workspaceId === ${JSON.stringify(neighbour)}`, 'the strip neighbour in front', 5000);
  await projectIs(neighbourProject === P.alpha ? 'Alpha' : 'Beta', 'the neighbour project is active');
  if (closingProject === neighbourProject) fail('the neighbour is of the same project');
  await app.screenshot('100-tabs-close-neighbour.png');
  ok('closing the grid in front brings its strip neighbour (of the other project) to the front');
  console.log(`ALL OK (${results.length})`);
} finally {
  main?.close();
  if (app) await app.close();
  removeScratch(root);
}
