// Real-app check of 0.9.7 "everyday work with many agents" (npm run build:check first).
// No real Claude or Codex runs: the grids hold shell cells whose profile is switched to "claude" in Settings after they started
// (the running shells stay shells), and the agent status is faked by sending the 'cell:hook' event main sends for a real hook
// (prompt = working, stop = turn finished) from the main side (scripts/real-app.mjs mainControl: the test bridge of the Tauri
// check build, Electron's main inspector). PATH is cut to the Windows folders, so even a restarted cell could not find a real CLI.
// Checks: closing a tab with a working agent asks and Cancel keeps it; "do not ask again" skips the question afterwards; the
// notification text names the cell and a burst becomes one notification; the Files tree shows a file made during the turn
// once the turn ends (no manual refresh); closing the window asks whether unimux stays in the background and its X keeps the
// window; a quit asks about the working agents and Cancel keeps the app.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bridgeCall } from './real-app.mjs';
import { launchApp, scratchRoot, sleep, writeState } from './ssh-ui-lib.mjs';
import { openRight } from './demo-workspace.mjs';
import { removeScratch } from './app-env.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const DIALOG = tid('dialog-confirm');

const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID() };
const tabs = { main: randomUUID(), other: randomUUID(), third: randomUUID() };
const layout = (n) => ({ cols: n, rows: 1, areas: Array.from({ length: n }, (_, i) => ({ col: i, row: 0, colSpan: 1, rowSpan: 1 })) });

function state(project) {
  const projectId = randomUUID();
  return {
    version: 1, settings: { language: 'en' }, activeProjectId: projectId,
    profiles: [{ id: 'fake', name: 'Fake agent', cli: 'shell', args: '', color: '#8b5cf6' }],
    projects: [{ id: projectId, name: 'Project X', path: project, color: '#3b82f6', archive: [], activeTabId: tabs.other, tabs: [
      { id: tabs.main, name: 'Main', layout: layout(2), cells: [{ id: ids.a, profileId: 'fake', name: 'Reviewer' }, { id: ids.b, profileId: 'fake' }] },
      { id: tabs.other, name: 'Other', layout: layout(1), cells: [{ id: ids.c, profileId: 'fake', name: 'Writer' }] },
      { id: tabs.third, name: 'Third', layout: layout(1), cells: [{ id: ids.d, profileId: 'fake', name: 'Tester' }] },
    ] }],
  };
}

const root = scratchRoot('agentclose');
let app;
let main;
const results = [];
const ok = (name) => { results.push(name); console.log(`OK ${name}`); };
try {
  writeState(root, state(join(root, 'project')));
  const path = ['C:\\Windows\\System32', 'C:\\Windows', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0'].join(';');
  app = await launchApp(root, { PATH: path, Path: null }, [], { main: true });
  main = app.main;
  const tabEl = (name) => `[...document.querySelectorAll(${js(`${tidStart('workspace-tab-')}[data-kind="grid"]`)})].find((t) => t.querySelector(${js(tid('tab-label'))})?.textContent === ${JSON.stringify(name)})`;
  const selectTab = (name) => app.evaluate(`(${tabEl(name)}).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })), true`);
  const dialogText = () => app.evaluate(`document.querySelector(${js(DIALOG)})?.textContent ?? ''`);
  const clickDialog = (text) => app.click(`${tid('dialog-confirm-foot')} button`, text);
  // Every grid once, so each cell's shell starts (only shown cells start).
  for (const name of ['Third', 'Main', 'Other']) { await selectTab(name); await sleep(1500); }
  await app.until(`document.querySelectorAll('.xterm').length >= 1`, 'terminals');
  // The profile becomes an agent profile (the running shells are not restarted).
  await app.click(tid('titlebar-settings'));
  await app.until(`!!document.querySelector(${js(tid('settings-section-advanced'))})`, 'settings page');
  await app.click(tid('settings-section-advanced'));
  await app.until(`!!document.querySelector('[data-settings-row="advanced.profiles"] button')`, 'terminal commands row');
  await app.click('[data-settings-row="advanced.profiles"] button');
  await app.until(`!!document.querySelector('#settings-profile-cli-fake')`, 'profile card');
  await app.click('#settings-profile-cli-fake');
  await app.click('[role=option]', 'Claude Code');
  await sleep(300);
  await app.click(tid('settings-close'));
  await selectTab('Main');
  await sleep(500);

  // 1. A working agent: closing its tab asks, names it, and Cancel keeps the tab.
  await main.hook(ids.a, 'prompt');
  await sleep(500);
  await app.evaluate(`(${tabEl('Main')}).querySelector(${js(tid('tab-close'))}).click(), true`);
  await app.until(`!!document.querySelector(${js(DIALOG)})`, 'close dialog');
  const text = await dialogText();
  if (!text.includes('Close a tab where agents are working?') || !text.includes('Reviewer') || !text.includes('Do not ask again')) throw new Error(`dialog text: ${text}`);
  await clickDialog('Cancel');
  await sleep(300);
  if (!(await app.evaluate(`!!(${tabEl('Main')})`))) throw new Error('Cancel closed the tab');
  ok('closing a tab with a working agent asks; Cancel keeps it');

  // 2. The notification names the cell (project and tab in the title), and a burst becomes one notification. A file the agent made
  // during the turn shows in the Files tree after the turn ends (debounced, about 1.5 s).
  await openRight(app, 'files');
  await app.until(`!!document.querySelector(${js(tid('explorer-tree'))})`, 'files tree');
  await sleep(800);
  writeFileSync(join(root, 'project', 'agent-made.txt'), 'x');
  const fileShown = `[...document.querySelectorAll(${js(`${tid('explorer-tree')} ${tidStart('explorer-row-')}`)})].some((e) => e.textContent.includes('agent-made.txt'))`;
  await sleep(1000);
  if (await app.evaluate(fileShown)) throw new Error('the tree showed the file before the turn ended (no check possible)');
  await main.notes();
  await main.hook(ids.a, 'stop');
  await app.until(fileShown, 'file in the tree after the turn', 5000);
  ok('the Files tree shows a file made during the turn after the turn ends');
  await sleep(1000);
  const single = await main.notes();
  if (single.length !== 1 || !/^Done: Reviewer( · Worked for [0-9]+ (s|min))?$/.test(single[0].body) || single[0].title !== 'Project X · Main' || single[0].cellId !== ids.a) throw new Error(`single notification: ${JSON.stringify(single)}`);
  ok(`notification names the cell: "${single[0].title}" / "${single[0].body}"`);
  await main.hook(ids.a, 'prompt');
  await main.hook(ids.b, 'prompt');
  await sleep(600);
  await main.hook(ids.a, 'stop');
  await main.hook(ids.b, 'stop');
  await sleep(2000);
  const combined = await main.notes();
  if (combined.length !== 1 || combined[0].body !== 'Done (2): Reviewer, Fake agent' || combined[0].cellId !== ids.a) throw new Error(`combined notification: ${JSON.stringify(combined)}`);
  ok(`a burst is one notification: "${combined[0].body}"`);

  // 4. "Do not ask again" + Close anyway closes the tab and turns the question off.
  await main.hook(ids.a, 'prompt');
  await sleep(500);
  await app.evaluate(`(${tabEl('Main')}).querySelector(${js(tid('tab-close'))}).click(), true`);
  await app.until(`!!document.querySelector(${js(DIALOG)})`, 'close dialog 2');
  await app.click(tid('dialog-confirm-check'));
  await clickDialog('Close anyway');
  await app.until(`!(${tabEl('Main')})`, 'tab closed');
  await selectTab('Other');
  await sleep(500);
  await main.hook(ids.c, 'prompt');
  await sleep(500);
  await app.evaluate(`(${tabEl('Other')}).querySelector(${js(tid('tab-close'))}).click(), true`);
  await sleep(800);
  if (await app.evaluate(`!!document.querySelector(${js(DIALOG)})`)) throw new Error('asked although "do not ask again" was ticked');
  if (await app.evaluate(`!!(${tabEl('Other')})`)) throw new Error('the tab did not close');
  ok('"do not ask again" skips the question');

  // 5. The setting shows off in Settings and turns back on there.
  await app.click(tid('titlebar-settings'));
  await app.until(`!!document.querySelector(${js(tid('settings-section-advanced'))})`, 'settings page 2');
  await app.click(tid('settings-section-general'));
  await app.click(tid('settings-section-advanced'));
  await app.until(`!!document.querySelector('#settings-confirm-close')`, 'setting switch');
  if (await app.evaluate(`document.querySelector('#settings-confirm-close').getAttribute('aria-checked') === 'true'`)) throw new Error('the setting is still on');
  await app.click('#settings-confirm-close');
  await sleep(300);
  if (!(await app.evaluate(`document.querySelector('#settings-confirm-close').getAttribute('aria-checked') === 'true'`))) throw new Error('the setting did not turn on');
  ok('the setting is off in Settings and turns back on');
  await app.click(tid('settings-close'));

  // 6. Closing the window while an agent works asks whether unimux stays in the background; the X of the question keeps the window.
  const isQuestion = (t) => t.includes('Keep unimux in the background?') && t.includes('Tester') && t.includes('The work goes on in the background.');
  const keepWindow = () => app.click(tid('dialog-confirm-close'));
  await selectTab('Third');
  await sleep(500);
  await main.hook(ids.d, 'prompt');
  await sleep(800);
  await main.requestClose();
  await app.until(`!!document.querySelector(${js(DIALOG)})`, 'close question');
  const closeText = await dialogText();
  if (!isQuestion(closeText)) throw new Error(`close question: ${closeText}`);
  const buttons = await app.evaluate(`[...document.querySelectorAll(${js(`${tid('dialog-confirm-foot')} button`)})].map((b) => b.dataset.testid + '=' + b.textContent.trim()).join('|')`);
  if (buttons !== 'close-quit=Quit unimux|close-to-background=Keep in the background') throw new Error(`buttons of the close question: ${buttons}`);
  const closeLabel = await app.evaluate(`document.querySelector(${js(tid('dialog-confirm-close'))}).getAttribute('aria-label')`);
  if (closeLabel !== 'Keep the window open') throw new Error(`the X of the close question: ${closeLabel}`);
  await keepWindow();
  await sleep(1000);
  const kept = await main.windows();
  if (kept.length !== 1 || !kept[0].visible) throw new Error(`the window did not stay: ${JSON.stringify(kept)}`);
  ok('closing the window with a working agent asks about the background; the X of the question keeps the window');

  // 6a. A quit asks about the agents instead; closing the window is no answer to it, and Cancel keeps the app.
  await bridgeCall(app.evaluate, 'quit');
  await app.until(`!!document.querySelector(${js(DIALOG)})`, 'quit question');
  const quitText = await dialogText();
  if (!quitText.includes('Quit while agents are working?') || !quitText.includes('Tester')) throw new Error(`quit question: ${quitText}`);
  await main.requestClose();
  await sleep(1000);
  if ((await dialogText()) !== quitText) throw new Error('closing the window changed the quit question');
  await clickDialog('Cancel');
  await sleep(1000);
  if ((await main.windows()).length !== 1) throw new Error('the window closed after Cancel');
  ok('a quit with a working agent asks; Cancel keeps the app');

  // 6b. A close while the window is minimized brings the window up with the question; a second Close while it is open does not get
  // stuck (the question stays, the app neither quits nor ignores the answer); the X keeps the app.
  await main.minimize();
  await sleep(800);
  if (!(await main.windows())[0].minimized) throw new Error('the window did not minimize');
  await main.requestClose();
  await app.until(`!!document.querySelector(${js(DIALOG)})`, 'close question (minimized)');
  await sleep(500);
  const shown = (await main.windows())[0];
  if (shown.minimized || !shown.visible) throw new Error(`the question is not visible: ${JSON.stringify(shown)}`);
  ok('a close while minimized brings the window up with the question');
  const firstDialog = await dialogText();
  if (!isQuestion(firstDialog)) throw new Error(`close question (minimized): ${firstDialog}`);
  await main.requestClose();
  await sleep(4000); // past the 3 s acknowledgement fallback
  if ((await main.windows()).length !== 1) throw new Error('the second Close quit while the question was open');
  if ((await app.evaluate(`document.querySelectorAll(${js(DIALOG)}).length`)) !== 1 || (await dialogText()) !== firstDialog) throw new Error('the second Close changed the question');
  await keepWindow();
  await sleep(1000);
  if ((await main.windows()).length !== 1) throw new Error('the window closed after the X of the question (second Close)');
  if (await app.evaluate(`!!document.querySelector(${js(DIALOG)})`)) throw new Error('the question stayed open after its X');
  // Not stuck: the next Close asks again at once.
  await main.requestClose();
  await app.until(`!!document.querySelector(${js(DIALOG)})`, 'close question after its X');
  await keepWindow();
  await sleep(800);
  ok('a second Close while the question is open does not get stuck; its X keeps the app');

  // 7. A waiting agent does not count: the window close goes through without a question.
  await main.hook(ids.d, 'stop');
  await sleep(800);
  // Quit: the process ended or its DevTools endpoint is gone (the app is shutting down; 1.1.4 watched its inspector port).
  const exited = (async () => {
    for (const t0 = Date.now(); Date.now() - t0 < 15000; await sleep(200)) {
      if (app.child.exitCode !== null || app.child.signalCode !== null) return true;
      try { await fetch(`http://127.0.0.1:${app.debugPort}/json/list`); } catch { return true; }
    }
    return false;
  })();
  await main.requestClose().catch(() => undefined);
  if (!(await exited)) throw new Error('the app did not quit with only waiting agents');
  ok('with only waiting agents the app quits without asking');
  console.log(`ALL OK (${results.length})`);
} finally {
  main?.close();
  if (app) await app.close();
  removeScratch(root);
}
