// Real-app workspace checks, run by capture-readme.mjs --verify against the disposable demo workspace (demo-workspace.mjs).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appVersion } from './real-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const TAB = tidStart('workspace-tab-');
const ACTIVE = '[aria-selected="true"]';
// FILE_TAB is a code file's tab (data-kind "file"): the DB, Redis and note tabs are strip tabs too, and capture-readme opens a
// DB table and its connection before this check runs.
const FILE_TAB = `${TAB}[data-kind="file"]`;
const GRID_TAB = `${TAB}[data-kind="grid"]`;
const SETTINGS_TAB = tid('workspace-tab-settings');
// The tabs of the list; the Select that stands in for it on a narrow page has the same start.
const SECTION = `${tidStart('settings-section-')}[role=tab]`;
const README_TAB = `${FILE_TAB}[title^="README.md"]`;
const EDITOR_CM = `${tid('file-editor')} .cm-content`;
const OVERLAY = tid('dialog-confirm');
const CONFIRM_FOOT = `${tid('dialog-confirm-foot')} button`;
export async function verifyWorkspaceUI({ cdp, evaluate, click, key, until, project, screenshot }) {
  // The rail tile of the open panel collapses it, so only click when Files is not the shown panel yet.
  const FILES_TILE = tid('rail-tile-files');
  const openFilesPanel = async () => { if (!(await evaluate(`document.querySelector(${js(FILES_TILE)})?.getAttribute('aria-selected') === 'true'`))) await click(FILES_TILE); };
  const version = appVersion();
  await until(() => evaluate(`Array.from(document.querySelectorAll(${js(`${tid('brand-mark')} img`)})).length > 0 && Array.from(document.querySelectorAll(${js(`${tid('brand-mark')} img`)})).every(img => img.complete && img.naturalWidth === 64 && img.naturalHeight === 64)`), 'bundled brand icon loads at its intended resolution');
  assert.equal(await evaluate(`document.querySelectorAll(${js(`${tid('titlebar')} ${TAB}`)}).length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll(${js(`${tid('workspace-tabs')} ${TAB}`)}).length >= 2`), true);
  // Elements removed in earlier versions: no test id names them, so their old class names are looked up as attributes.
  assert.equal(await evaluate(`document.querySelectorAll(${js(`${tid('sidebar')} [class~="list-drag-grip"], [class~="explorer-foot"]`)}).length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll(${js(`${tidStart('project-item-')}[draggable=true]`)}).length`), 3);
  // 1.0.7 card header: the name and the muted details share one baseline (the details are smaller on purpose).
  assert.ok(await evaluate(`(() => {
    const head = document.querySelector(${js(tidStart('cell-head-'))});
    const name = head?.querySelector(${js(tid('cell-name'))});
    const meta = head?.querySelector(${js(tid('cell-meta-item'))});
    if (!name) return false;
    if (!meta) return true;
    const center = (el) => { const r = el.getBoundingClientRect(); return r.y + r.height / 2; };
    return Math.abs(center(name) - center(meta)) < 2;
  })()`), 'cell name and details are aligned in the card header');
  assert.ok(await evaluate(`!document.querySelector(${js(tid('brand'))}).textContent.includes(${js(version)})`), 'the brand shows no version');
  assert.equal(await evaluate(`window.mc.getUpdate().then((update) => update.currentVersion)`), version, 'running version');
  assert.ok(await evaluate(`[...document.querySelectorAll(${js(tidStart('project-item-'))})].every(row => !/[\\\\/]/.test(row.textContent))`), 'projects show names without path rows');
  // 1.2.4 moved "Add project" from below the list into the panel header.
  assert.ok(await evaluate(`!!document.querySelector(${js(`${tid('side-panel-projects')} ${tid('project-add')}`)})`), 'add project is in the projects panel header');
  // 1.3.0: the Library column (notes and prompts) replaced the Snippets panel; its search says when nothing matches.
  const SEARCH_INPUT = `${tid('library-search')} input`;
  const LIB_CARDS = `${tid('library-list')} ${tidStart('library-card-')}`;
  await until(() => evaluate(`document.querySelectorAll(${js(LIB_CARDS)}).length > 0`), 'library cards');
  const libCards = await evaluate(`document.querySelectorAll(${js(LIB_CARDS)}).length`);
  await evaluate(`document.querySelector(${js(SEARCH_INPUT)}).focus()`);
  await cdp('Input.insertText', { text: '__no_matching_snippet__' });
  await until(() => evaluate(`!!document.querySelector(${js(tid('library-no-match'))})`), 'library empty search state');
  await screenshot('snippets-empty');
  assert.ok(await evaluate(`(() => { const search = document.querySelector(${js(tid('library-search'))}).parentElement.getBoundingClientRect(); const empty = document.querySelector(${js(tid('library-no-match'))}).getBoundingClientRect(); return empty.top >= search.bottom && empty.left >= search.left - 12 && empty.right <= search.right + 12; })()`), 'the no-match line sits under the library search row (the field and its buttons)');
  await evaluate(`(() => {
    const input = document.querySelector(${js(SEARCH_INPUT)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until(() => evaluate(`document.querySelectorAll(${js(LIB_CARDS)}).length === ${libCards}`), 'library search cleared');
  // The logo is the first menu of the bar: it opens on the press, and its colour moment is a class of the brand.
  await evaluate(`document.querySelector(${js(tid('brand-trigger'))}).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))`);
  await until(() => evaluate(`!!document.querySelector(${js(tid('context-menu'))}) && document.querySelector(${js(tid('brand'))}).classList.contains("is-fx")`), 'the menu of the logo and its effect');
  for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(() => evaluate(`!document.querySelector(${js(tid('context-menu'))})`), 'the menu of the logo closed');
  const handle = await evaluate(`(() => { const r = document.querySelector(${js(tid('panel-resize-sidebar'))}).getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+120}; })()`);
  assert.ok(await evaluate(`document.elementFromPoint(${handle.x}, ${handle.y})?.dataset.testid?.startsWith('panel-resize-')`), 'resize hit target');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...handle });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...handle, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x + 45, y: handle.y, button: 'left', buttons: 1 });
  await until(() => evaluate('document.documentElement.classList.contains("panel-resizing")'), 'resize start');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle.x + 45, y: handle.y, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500, y: 200 });
  await until(() => evaluate(`!document.documentElement.classList.contains("panel-resizing") && !document.querySelector(${js(`${tidStart('panel-resize-')}[data-state="dragging"]`)})`), 'resize cleanup');
  // 1.3.0: the resize line is the accent of the design system (resizeHandles.css).
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${js(tidStart('panel-resize-'))}), "::after").backgroundColor`), await evaluate(`(() => { const probe = document.createElement('span'); probe.style.color = 'var(--accent)'; document.body.appendChild(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; })()`), 'the resize line is the accent');
  await openFilesPanel();
  await until(() => evaluate(`!!document.querySelector(${js(tid('explorer-row-src'))})`), 'file tree');
  assert.equal(await evaluate(`!!document.querySelector(${js(`${tid('files-view')} ${tid('project-add')}`)})`), false, 'Files panel omits Add project');
  assert.ok(await evaluate(`[...document.querySelectorAll(${js(`${tidStart('explorer-row-')}:not([data-kind="directory"])`)})].every(row => !row.querySelector(${js(tid('tree-chevron'))}) && row.querySelector('[data-icon]'))`), 'files have type icons without an empty chevron');
  await evaluate(`document.querySelector(${js(tid('explorer-row-src'))}).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 130, clientY: 140 }))`);
  await until(() => evaluate(`!!document.querySelector(${js(tid('context-menu'))})`), 'folder context menu');
  assert.equal(await evaluate(`[...document.querySelectorAll(${js(tid('context-menu-item'))})].some(item => item.textContent.includes("Open in editor") || item.textContent.includes("Preview file"))`), false, 'folders cannot open as editor files');
  assert.ok(await evaluate(`[...document.querySelectorAll(${js(tid('context-menu-hint'))})].every(hint => getComputedStyle(hint).borderTopWidth === "0px")`), 'context shortcuts use plain text');
  await screenshot('folder-menu');
  await key('Escape', 'Escape');
  // Children load asynchronously; their absence does not mean an open folder is collapsed.
  if (await evaluate(`document.querySelector(${js(tid('explorer-row-src'))})?.getAttribute("aria-expanded") !== "true"`)) await click(tid('explorer-row-src'));
  await until(() => evaluate(`!!document.querySelector(${js(tid('explorer-row-src/catalog.mjs'))})`), 'expanded source tree');
  await click(tid('explorer-row-src/catalog.mjs'));
  await until(() => evaluate(`!!document.querySelector(${js(EDITOR_CM)})`), 'editor');
  assert.equal(await evaluate(`!!document.querySelector(${js(`${GRID_TAB} ${tid('tab-type-icon')} svg`)}) && !!document.querySelector(${js(`${FILE_TAB} ${tid('tab-type-icon')} svg`)})`), true);
  assert.ok(await evaluate('[...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].some(el => el.textContent === "1")'), 'line numbers');
  assert.ok(await evaluate('new Set([...document.querySelectorAll(".cm-line span")].map(el => getComputedStyle(el).color)).size >= 3'), 'syntax colors');
  // The head of a file: its icon, the parts of its path and "..." on one line (the path and the controls have no box of their own).
  assert.ok(await evaluate(`(() => {
    const boxes = (el) => (getComputedStyle(el).display === 'contents' ? [...el.children].flatMap(boxes) : el.getClientRects().length ? [el] : []);
    const parts = [...document.querySelector(${js(tid('file-editor-toolbar'))}).firstElementChild.children].flatMap(boxes);
    const centers = parts.map((el) => { const r = el.getBoundingClientRect(); return r.y + r.height / 2; });
    return ['Atlas storefront', 'src', 'catalog.mjs'].every((name) => parts.some((el) => el.textContent === name)) && parts.some((el) => el.matches(${js(tid('file-more'))})) && Math.max(...centers) - Math.min(...centers) < 1;
  })()`), 'aligned editor toolbar');
  const openSettings = async () => {
    await click(tid('titlebar-settings'));
    await until(() => evaluate(`!!document.querySelector(${js(`${SETTINGS_TAB}${ACTIVE}`)}) && !!document.querySelector(${js(tid('settings-page'))})`), 'settings workspace tab');
    assert.equal(await evaluate(`document.querySelectorAll(${js(`${OVERLAY}, ${tidStart('dialog-')}`)}).length`), 0, 'settings opens without a modal');
    assert.equal(await evaluate(`document.querySelectorAll(${js(`${tid('workspace-tabs')} ${TAB}${ACTIVE}`)}).length`), 1, 'only settings tab is active');
    assert.equal(await evaluate(`document.querySelector(${js(tid('terminal-workspace'))}).style.display`), 'none');
  };
  await openSettings();
  // The SFTP tab stands at the end of the strip and is no part of the order (shared/workspaceOrder.ts).
  const visualCards = async () => {
    const cards = await evaluate(`[...document.querySelectorAll(${js(`${tid('workspace-tabs')} ${TAB}`)})].sort((a,b) => a.getBoundingClientRect().left-b.getBoundingClientRect().left).map(el => el.dataset.workspaceId)`);
    assert.ok([-1, cards.length - 1].includes(cards.indexOf('sftp')), 'the SFTP tab is the last one');
    return cards.filter((id) => id !== 'sftp');
  };
  const dragCard = async (source, target, after) => {
    await evaluate(`window.cardTransfer = new DataTransfer(); [...document.querySelectorAll('[data-workspace-id]')].find(el => el.dataset.workspaceId === ${JSON.stringify(source)}).dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.cardTransfer }));`);
    await until(() => evaluate(`!!document.querySelector('[data-dragging]')`), 'card drag started');
    await evaluate(`var el = [...document.querySelectorAll('[data-workspace-id]')].find(el => el.dataset.workspaceId === ${JSON.stringify(target)}); var bounds = el.getBoundingClientRect(); var x = ${after} ? bounds.right-2 : bounds.left+2; el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.cardTransfer, clientX: x }));`);
    await until(() => evaluate(`!!document.querySelector('[data-drop]')`), 'card insertion indicator');
    await evaluate(`var el = [...document.querySelectorAll('[data-workspace-id]')].find(el => el.dataset.workspaceId === ${JSON.stringify(target)}); var bounds = el.getBoundingClientRect(); el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.cardTransfer, clientX: ${after} ? bounds.right-2 : bounds.left+2 }));`);
    await until(() => evaluate(`!document.querySelector('[data-dragging], [data-drop]')`), 'card drag cleanup');
  };
  const initialCards = await visualCards();
  const fileCard = initialCards.find(id => id.startsWith('file:'));
  const grids = initialCards.filter(id => id.startsWith('grid:'));
  await dragCard(fileCard, grids[0], false);
  assert.ok((await visualCards()).indexOf(fileCard) < (await visualCards()).indexOf(grids[0]), 'file can move before a grid');
  // Behind the last card (the git capture leaves a diff tab open beside the source file, so a file may follow the grids).
  await dragCard('settings', (await visualCards()).filter(id => id !== 'settings').at(-1), true);
  assert.equal((await visualCards()).at(-1), 'settings', 'settings can move behind grids and files');
  await dragCard(grids[0], fileCard, false);
  const movedCards = await visualCards();
  assert.ok(movedCards.indexOf(grids[0]) < movedCards.indexOf(fileCard), 'grid can move before a file');
  // 1.0.0: the order is global and lives in state.json: main's state has exactly the order the strip shows after the drop.
  await until(() => evaluate(`window.mc.loadSnapshot().then((snap) => JSON.stringify(snap.state.workspaceOrder) === ${JSON.stringify(JSON.stringify(movedCards))})`), 'mixed order saved in the state');
  await screenshot('workspace-card-reorder');
  await screenshot('settings-general');
  await click(tid('settings-section-terminal'));
  await until(() => evaluate('!!document.querySelector("#settings-shell")'), 'terminal settings layout');
  assert.ok(await evaluate(`(() => { const rows = [...document.querySelectorAll(${js(`${tid('settings-card')} [data-settings-row]`)})]; return rows.length >= 3 && rows.every((row, index) => index === 0 || row.getBoundingClientRect().top >= rows[index - 1].getBoundingClientRect().bottom); })()`), 'terminal settings are separate rows');
  await screenshot('settings-terminal');
  await click('#settings-shell');
  await until(() => evaluate(`!!document.querySelector(${js(tid('select-popup'))})`), 'shell menu');
  assert.ok(await evaluate(`[...document.querySelectorAll(${js(tid('select-label'))})].every(label => label.scrollWidth <= label.clientWidth)`), 'shell options fit without wrapping');
  await screenshot('settings-shell-menu');
  await key('Escape', 'Escape');
  // 1.3.0: the sections are a column at the edge of the page, like the side panel; the margins are those of its rows and of the cards.
  assert.ok(await evaluate(`(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const page = box(${js(tid('settings-page'))}), nav = box(${js(tid('settings-nav'))}), content = box(${js(tid('settings-content'))});
    const section = box(${js(SECTION)}), title = box(${js(tid('settings-content-title'))}), card = box(${js(tid('settings-card'))});
    return Math.abs(nav.left - page.left) < 1 && Math.abs(nav.bottom - page.bottom) < 1 && Math.abs(content.left - nav.right) < 1 && Math.abs(content.right - page.right) < 1
      && section.left - nav.left >= 8 && nav.right - section.right >= 8 && title.top - page.top >= 24 && card.top - title.bottom >= 12 && Math.abs(card.left - title.left) < 1
      && card.left - nav.right >= 24 && page.right - card.right >= 24 && getComputedStyle(document.querySelector(${js(tid('settings-card'))})).borderTopWidth === "1px";
  })()`), 'settings have a column of sections, outer margins, top space and a card with a thin border');
  const sectionLabels = await evaluate(`[...document.querySelectorAll(${js(SECTION)})].map(button => button.textContent.trim())`);
  assert.ok(sectionLabels.length >= 8, `settings sections: ${sectionLabels.join(', ')}`); // General, Appearance, Chats, Notifications, Shortcuts, Providers and accounts, Terminal and SSH, Advanced
  for (const label of sectionLabels) {
    await click(SECTION, label);
    await until(() => evaluate(`document.querySelector(${js(tid('settings-content-title'))})?.textContent === ${JSON.stringify(label)}`), `settings section ${label}`);
    assert.equal(await evaluate(`document.querySelectorAll(${js(`${SECTION}[aria-selected=true]`)}).length`), 1);
    await until(() => evaluate(`!!document.querySelector(${js(`${tid('settings-content')} input, ${tid('settings-content')} [role=switch], ${tid('settings-content')} ${tid('select-trigger')}, ${tid('settings-content')} button`)})`), 'settings section provides controls'); // the section's code loads on its first visit
    if (label === 'Notifications') {
      assert.ok(await evaluate(`['done', 'attention', 'error'].every((event) => document.getElementById('settings-alert-notify-' + event)?.getAttribute('role') === 'switch' && !!document.getElementById('settings-alert-sound-' + event))`), 'every event keeps its notification switch and its sound');
      assert.ok(await evaluate(`[...document.querySelectorAll(${js(`${tid('settings-card')} [role=switch]`)})].every(input => { const r = input.getBoundingClientRect(); return r.width === 28 && r.height === 16; })`), 'switch tracks retain their dimensions');
      await screenshot('settings-notifications');
    }
    if (label === 'Providers and accounts') {
      await click('[data-settings-row="providers.accounts"] button');
      await until(() => evaluate(`document.querySelector(${js(tid('accounts-advanced'))})?.getAttribute('aria-expanded') === 'false'`), 'the page of the accounts and limits');
      await click(tid('accounts-advanced'));
      await until(() => evaluate(`!!document.querySelector('#settings-ai-usage')`), 'the switch of the limit rings');
      const before = await evaluate(`document.querySelector('#settings-ai-usage').getAttribute('aria-checked') === 'true'`);
      await click('#settings-ai-usage');
      await until(() => evaluate(`document.querySelector('#settings-ai-usage').getAttribute('aria-checked') === '${!before}'`), 'AI usage toggle');
      await click('#settings-ai-usage');
    }
    if (label === 'Advanced') await screenshot('settings-advanced');
  }
  await click(FILE_TAB);
  await until(() => evaluate(`!!document.querySelector(${js(`${FILE_TAB}${ACTIVE}`)}) && !!document.querySelector(${js(EDITOR_CM)}) && !document.querySelector(${js(tid('settings-page'))})?.getClientRects().length`), 'return from settings to file');
  await openSettings();
  assert.equal(await evaluate(`document.querySelector(${js(tid('settings-content-title'))}).textContent`), sectionLabels.at(-1), 'settings remembers its section after returning from file');
  await evaluate(`document.querySelector(${js(GRID_TAB)}).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))`);
  await until(() => evaluate(`!!document.querySelector(${js(`${GRID_TAB}${ACTIVE}`)}) && document.querySelector(${js(tid('terminal-workspace'))}).style.display === "flex" && !document.querySelector(${js(tid('settings-page'))})?.getClientRects().length`), 'return from settings to grid');
  await openSettings();
  assert.equal(await evaluate(`document.querySelector(${js(tid('settings-content-title'))}).textContent`), sectionLabels.at(-1), 'settings remembers its section after returning from grid');
  assert.equal(await evaluate(`document.querySelectorAll(${js(SETTINGS_TAB)}).length`), 1, 'reopening settings reuses its tab');
  await click(`${SETTINGS_TAB} ${tid('tab-close')}`);
  await until(() => evaluate(`!document.querySelector(${js(SETTINGS_TAB)}) && !!document.querySelector(${js(`${GRID_TAB}${ACTIVE}`)})`), 'closing settings restores grid');
  assert.deepEqual(await visualCards(), movedCards.filter(id => id !== 'settings'), 'closing settings preserves the other card positions');
  await click(FILE_TAB);
  await until(() => evaluate(`!!document.querySelector(${js(EDITOR_CM)})`), 'return to editor after settings checks');
  const gridTabsBeforeClose = await evaluate(`document.querySelectorAll(${js(GRID_TAB)}).length`);
  await openSettings();
  await key('W', 'KeyW', { ctrlKey: process.platform !== 'darwin', metaKey: process.platform === 'darwin', shiftKey: true });
  await until(() => evaluate(`!document.querySelector(${js(SETTINGS_TAB)}) && !!document.querySelector(${js(`${FILE_TAB}${ACTIVE}`)}) && !!document.querySelector(${js(EDITOR_CM)})`), 'settings close shortcut restores file');
  assert.equal(await evaluate(`document.querySelectorAll(${js(GRID_TAB)}).length`), gridTabsBeforeClose, 'closing settings does not close a background grid');
  const path = join(project, 'src', 'catalog.mjs');
  const original = readFileSync(path, 'utf8');
  const setText = async text => {
    await evaluate('document.querySelector(".cm-content").focus()');
    const modifiers = process.platform === 'darwin' ? 4 : 2;
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers });
    await cdp('Input.insertText', { text });
  };
  await setText(original + '\n// Saved from workspace smoke\n');
  await until(() => evaluate(`!!document.querySelector(${js(`${FILE_TAB} ${tid('tab-dirty')}`)})`), 'dirty marker');
  await key('s', 'KeyS', { ctrlKey: process.platform !== 'darwin', metaKey: process.platform === 'darwin' });
  await until(() => readFileSync(path, 'utf8').includes('Saved from workspace smoke'), 'editor persisted save');
  await until(() => evaluate(`!document.querySelector(${js(`${FILE_TAB} ${tid('tab-dirty')}`)})`), 'saved marker');
  await setText(original + '\n// Undo probe\n');
  await key('z', 'KeyZ', { ctrlKey: process.platform !== 'darwin', metaKey: process.platform === 'darwin' });
  await until(() => evaluate('!document.querySelector(".cm-content").textContent.includes("Undo probe")'), 'editor undo');
  await setText(original + '\n// Unsaved protected draft\n');
  await click(`${FILE_TAB} ${tid('tab-close')}`);
  await until(() => evaluate(`!!document.querySelector(${js(OVERLAY)})`), 'styled dirty close dialog');
  await click(CONFIRM_FOOT, 'Cancel');
  assert.equal(await evaluate(`!!document.querySelector(${js(EDITOR_CM)})`), true);
  writeFileSync(path, original + '\n// External disk change\n');
  await key('s', 'KeyS', { ctrlKey: process.platform !== 'darwin', metaKey: process.platform === 'darwin' });
  await until(() => evaluate(`document.querySelector(${js(tid('file-editor'))}).textContent.includes("changed")`), 'external write conflict');
  assert.equal(readFileSync(path, 'utf8'), original + '\n// External disk change\n');
  await evaluate('window.__workspaceReloadProbe = true');
  await cdp('Page.reload');
  await until(async () => {
    try { return await evaluate(`!window.__workspaceReloadProbe && !!window.mc && !!document.querySelector(${js(`${FILE_TAB} ${tid('tab-dirty')}`)})`); }
    catch { return false; } // The old JavaScript context disappears during reload.
  }, 'restored draft after reload');
  // A reload brings back the grids and the drafts only (files.ts restoreDrafts): a Redis tab (capture-readme opens one)
  // keeps no draft, so it does not come back.
  assert.deepEqual(await visualCards(), movedCards.filter(id => id !== 'settings' && !id.startsWith('file:["redis"')), 'mixed card order survives reload');
  await click(FILE_TAB);
  await until(() => evaluate('document.querySelector(".cm-content")?.textContent.includes("Unsaved protected draft")'), 'draft text restored');
  await click(`${FILE_TAB} ${tid('tab-close')}`);
  await until(() => evaluate(`!!document.querySelector(${js(OVERLAY)})`), 'discard dialog');
  await click(CONFIRM_FOOT, 'Discard');
  await until(() => evaluate(`!document.querySelector(${js(FILE_TAB)})`), 'file close returns to grid');
  // Back to the grid, unless a DB tab (capture-readme opens some) is the neighbour that takes over.
  if (!(await evaluate(`!!document.querySelector(${js(`${TAB}${ACTIVE}:not([data-kind="grid"]):not([data-kind="settings"])`)})`))) assert.equal(await evaluate(`document.querySelector(${js(tid('terminal-workspace'))}).style.display`), 'flex');
  await openFilesPanel();
  await until(() => evaluate(`!!document.querySelector(${js(tid('explorer-row-README.md'))})`), 'Markdown file in project explorer');
  await click(tid('explorer-row-README.md'));
  await until(() => evaluate(`!!document.querySelector(${js(tid('markdown-preview'))})`), 'Markdown opens in preview by default');
  assert.equal(await evaluate(`document.querySelector(${js(`${tid('markdown-view-toggle')} button[aria-checked=true]`)}).textContent`), 'Preview');
  assert.equal(await evaluate(`!!document.querySelector(${js(EDITOR_CM)})`), false, 'preview renders document instead of source editor');
  assert.ok(await evaluate(`(() => { const article = document.querySelector(${js(tid('markdown-preview'))}); return !!article.querySelector("h1") && article.querySelectorAll("h2").length >= 3 && article.querySelectorAll("table tbody tr").length === 3 && !!article.querySelector("blockquote") && article.querySelector("pre code").textContent.includes("findProducts") && article.querySelectorAll("input[type=checkbox][disabled]").length === 3 && article.querySelectorAll("input[type=checkbox][checked]").length === 2; })()`), 'Markdown headings, table, quote, fenced code and task lists render');
  assert.ok(await evaluate(`(() => { const article = document.querySelector(${js(tid('markdown-preview'))}); return !article.querySelector("script, iframe, object, embed") && [...article.querySelectorAll("*")].every(el => [...el.attributes].every(attr => !/^on/i.test(attr.name) && !(/^href$|^src$/i.test(attr.name) && /^javascript:/i.test(attr.value)))) && window.__markdownInjected !== true; })()`), 'Markdown removes executable HTML and JavaScript URLs');
  await screenshot('markdown-preview');
  await click(`${tid('markdown-preview')} a[href="#project-checks"]`);
  assert.ok(await evaluate(`(() => { const viewport = document.querySelector(${js(tid('markdown-preview-scroll'))}).getBoundingClientRect(); const target = document.querySelector("#markdown-project-checks").getBoundingClientRect(); return target.top >= viewport.top && target.top < viewport.bottom && document.querySelector(${js(tid('file-editor'))}).getAttribute("aria-label") === "README.md"; })()`), 'Markdown fragment navigates inside preview');
  await click(`${tid('markdown-preview')} a[href="src/catalog.mjs"]`);
  await until(() => evaluate(`document.querySelector(${js(tid('file-editor'))})?.getAttribute("aria-label") === "src/catalog.mjs" && !!document.querySelector(".cm-content")`), 'relative Markdown link opens project source');
  await click(README_TAB);
  await until(() => evaluate(`!!document.querySelector(${js(tid('markdown-preview'))})`), 'return to Markdown preview');
  await click(`${tid('markdown-view-toggle')} button`, 'Source');
  await until(() => evaluate(`!!document.querySelector(${js(EDITOR_CM)})`), 'Markdown source toggle');
  await screenshot('markdown-source');
  const readmePath = join(project, 'README.md');
  const readmeOriginal = readFileSync(readmePath, 'utf8');
  await setText(readmeOriginal + '\n## Unsaved preview update\n\nThis draft is visible before saving.\n');
  await until(() => evaluate(`!!document.querySelector(${js(`${README_TAB} ${tid('tab-dirty')}`)})`), 'Markdown source creates protected draft');
  await click(`${tid('markdown-view-toggle')} button`, 'Preview');
  await until(() => evaluate('document.querySelector("#markdown-unsaved-preview-update")?.textContent === "Unsaved preview update"'), 'Markdown preview reflects unsaved source');
  assert.equal(readFileSync(readmePath, 'utf8'), readmeOriginal, 'preview leaves draft unsaved on disk');
  await click(`${README_TAB} ${tid('tab-close')}`);
  await until(() => evaluate(`!!document.querySelector(${js(OVERLAY)})`), 'Markdown preview protects draft on close');
  await click(CONFIRM_FOOT, 'Cancel');
  await until(() => evaluate(`!document.querySelector(${js(OVERLAY)}) && !!document.querySelector("#markdown-unsaved-preview-update")`), 'cancel preserves Markdown preview draft');
  await click(`${README_TAB} ${tid('tab-close')}`);
  await until(() => evaluate(`!!document.querySelector(${js(OVERLAY)})`), 'Markdown discard confirmation');
  await click(CONFIRM_FOOT, 'Discard');
  await until(() => evaluate(`!document.querySelector(${js(README_TAB)})`), 'Markdown draft discarded');
  assert.equal(readFileSync(readmePath, 'utf8'), readmeOriginal, 'discard keeps original Markdown file');
  console.log('Workspace UI verified: settings tab/sections/grid/file navigation, library no-match state under its search, project names and add placement, footer version, distinct grid/file tabs, aligned toolbar, line numbers, syntax colors, undo, project dragging, update menu, neutral resize cleanup, editor save/conflict/close and draft recovery, safe Markdown rendering, fragment/project links, source/preview toggles and draft protection.');
}
