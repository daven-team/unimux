// How long the pages, the tools and the dialogs take from the click to what they show, the first time in a run of the app and
// the second time (the check build, off screen, a scratch data folder and home with several projects, chats and notes).
//   shown   something of the place is on the screen, placeholders count (budget 100 ms)
//   usable  the last change of its content, placeholders gone (budget 300 ms)
//   block   the longest task of the page meanwhile: that long nothing answers
// What a place asks others for while it can be used already has a name in PLACES (`late`): it is told beside the row and not judged.
// Exit code 1 when a place is over a budget in the median of the runs. A place that did not come is always over it.
//
//   npm run build:check && node scripts/perf-first-open.mjs [--runs=3] [--only=settings,usage] [--ledger=<ledger.sqlite>] [--json=<file>]
//
// --ledger: a copy of this usage ledger stands in for the empty one (the Usage page of somebody with a long history).
// MC_APP_BINARY takes another check build and MC_UI_DIR another interface; two of them compare with --json and perf-first-open.mjs --compare=a.json,b.json.
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch, standInClis } from './app-env.mjs';
import { NO_LIMITS, seedClaudeLogin, seedThread, seedTrust } from './chat-seed.mjs';
import { killAppTreeAndWait, quitApp } from './real-app.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
export const FIRST_MS = 100;
export const DONE_MS = 300;

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

const has = (selector) => `!!document.querySelector(${js(selector)})`;
/** A click as a hand makes it: the pointer is on the button for a moment (HOVER_MS) before the clock starts. */
const click = (selector) => `document.querySelector(${js(selector)}).click()`;
const HOVER_MS = 80;
const hover = (open) => {
  const selector = /^document\.querySelector\(("(?:[^"\\]|\\.)*")\)\.click\(\)$/.exec(open)?.[1];
  return selector && `document.querySelector(${selector})?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`;
};
/** Parts that may come later than the place, with what they wait for. Only these: anything else that is late is a fault. */
const LATE = {
  'settings: providers': { name: 'the "Update" button, once the programs have said their versions', selector: tidStart('provider-update-') },
  'dialog: changelog': { name: 'the versions of GitHub', selector: `${tid('news-versions')} [role="option"]` },
};
const settingsSection = (id) => ({
  id: `settings: ${id}`,
  open: click(tid(`settings-section-${id}`)),
  root: tid('settings-content'),
  isThere: `document.querySelector(${js(tid(`settings-section-${id}`))})?.getAttribute('aria-selected') === 'true' && ${has(`${tid('settings-content')} .settings-groups > *`)}`,
});
/** A list on a page of its own: its section is open before the clock starts. */
const settingsPage = (section, row) => {
  const link = `${tid(`settings-row-${section}.${row}`)} button`;
  return {
    id: `settings page: ${row}`, before: click(tid(`settings-section-${section}`)), beforeSees: link, open: click(link), root: tid('settings-content'),
    isThere: `${has(tid('settings-back'))} && ${has(`${tid('settings-content')} .settings-groups > *`)}`, close: click(tid('settings-back')),
  };
};
/** A page of the rail: its menu is open before the clock starts. */
const railPage = (id, root) => ({
  id, before: click(tid('rail-more')), beforeSees: tid(`rail-more-${id}`), open: click(tid(`rail-more-${id}`)), root: tid(root),
  close: `window.__mc.useStore.getState().setUi({ railView: null })`,
});
const tool = (id) => ({ id: `tool: ${id}`, open: click(tid(`right-tab-${id}`)), root: tid('right-panel') });
const modal = (kind, extra = '') => ({
  id: `dialog: ${kind}`, open: `window.__mc.useStore.getState().setUi({ modal: { kind: ${js(kind)}${extra} } })`, root: '[role="dialog"]',
  close: `window.__mc.useStore.getState().setUi({ modal: null })`,
});

/** The chat is one of the quiet threads of its agent: they show under the agent that is open, once unfolded. */
const SHOW_THREAD = `(function look(times) {
  if (${has(tid('thread-item-THREAD'))} || times === 0) return;
  (document.querySelector(${js(`${tid('thread-older-toggle')}[aria-expanded="false"]`)}) ?? document.querySelector(${js(tid('agent-item-builtin-claude'))}))?.click();
  setTimeout(() => look(times - 1), 200);
})(20)`;

/** Every place in the order it is opened: a user sees the parts of one page in a row too. */
export const PLACES = [
  { id: 'settings', open: click(tid('rail-settings')), root: tid('settings-page') },
  ...['providers', 'appearance', 'chat', 'voice', 'alerts', 'shortcuts', 'behaviour', 'terminal', 'advanced', 'general'].map(settingsSection),
  settingsPage('providers', 'accounts'),
  ...['profiles', 'mcpServers', 'trustedFolders', 'agent-sql-ask', 'usage'].map((row) => settingsPage('advanced', row)),
  { id: 'settings closed', open: click(tid('settings-close')), root: tid('app-main'), isThere: `!${has(`${tid('settings-screen')}:not([inert])`)}` },
  railPage('usage', 'usage-page'),
  railPage('dashboard', 'dashboard-view'),
  railPage('skills', 'skills-page'),
  railPage('mcpServers', 'rail-view-mcpServers'),
  railPage('workflows', 'automations-page'),
  modal('grid', `, projectId: 'p0'`),
  modal('history', `, projectId: 'p0'`),
  modal('conversations'),
  modal('changelog'),
  ...['git', 'db', 'ssh', 'monitor', 'library', 'files'].map(tool),
  { id: 'file', open: click(tid('explorer-row-readme.md')), root: tid('file-editor'), close: `(() => { const { useFileStore } = window.__mc; useFileStore.setState({ documents: [], activeFileId: null }); })()` },
  { id: 'agent mode', open: click(tid('mode-switch-agent')), root: tid('agent-main'), isThere: has(tid('agent-item-builtin-claude')) },
  { id: 'long chat', before: SHOW_THREAD, beforeSees: tid('thread-item-THREAD'), open: click(tid('thread-item-THREAD')), root: tid('chat-view'), isThere: has(tidStart('chat-row-THREAD')) },
  { id: 'new chat menu', open: click(tid('list-new')), root: '[role="menu"]', close: 'document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))' },
  { id: 'new agent', open: click(tid('list-new-agent')), root: tid('agent-new'), close: click(tid('agent-item-builtin-claude')) },
  { id: 'grid mode', open: click(tid('mode-switch-cli')), root: tid('terminal-workspace') },
  { id: 'palette', open: click(tid('titlebar-search')), root: '[role="dialog"]', close: `window.__mc.useStore.getState().setUi({ palette: false })` },
];

/** Runs in the page: opens a place and follows its content until it is quiet. */
const WATCH = `window.__open = async ({ open, root, isThere, late, quietMs, maxMs }) => {
  const tasks = [];
  const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()));
  observer.observe({ type: 'longtask' });
  const there = isThere ? new Function('return ' + isThere) : () => !!document.querySelector(root);
  const visible = () => { const el = document.querySelector(root); return !!el && el.getClientRects().length > 0 && there(); };
  const waits = () => !!document.querySelector(root)?.querySelector('[class*="skeleton"], [aria-busy="true"]');
  let first = null; let last = null; let changed = false; let lateAt = null;
  // What is drawn together with a late part (the words beside a button) belongs to it.
  const isLate = (list) => !!late && first !== null && list.some((m) => [...m.addedNodes].some((n) => n.matches?.(late) || n.querySelector?.(late)));
  // A face that begins to move is no content that comes late.
  const isFace = (node) => !!(node.closest ? node : node.parentElement)?.closest('${tid('live-face')}');
  const changes = new MutationObserver((list) => { const el = document.querySelector(root); if (el && list.some((m) => !isFace(m.target) && (el === m.target || el.contains(m.target) || [...m.addedNodes].some((n) => n === el || n.contains?.(el))))) { if (isLate(list)) lateAt = performance.now(); else changed = true; }; });
  changes.observe(document.body, { childList: true, characterData: true, subtree: true });
  const start = performance.now();
  new Function(open)();
  changed = true;
  // The time of a frame after the one that drew the change: what was laid out is on the screen by then.
  await new Promise((done) => {
    const frame = () => {
      const now = performance.now();
      const isUp = visible();
      if (isUp && first === null) { first = now; changed = true; }
      if (isUp && (changed || waits())) { last = now; changed = false; }
      if ((first !== null && !waits() && now - last > quietMs) || now - start > maxMs) return done();
      requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = frame; channel.port2.postMessage(0); });
    };
    requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = frame; channel.port2.postMessage(0); });
  });
  changes.disconnect();
  await new Promise((done) => setTimeout(done, 60));
  observer.disconnect();
  const block = Math.max(0, ...tasks.filter((t) => t.startTime + t.duration >= start && (last === null || t.startTime <= last)).map((t) => t.duration));
  return { first: first === null ? null : Math.round(first - start), done: last === null || waits() ? null : Math.round(last - start), late: lateAt === null ? null : Math.round(lateAt - start), block: Math.round(block) };
}`;

function seed(scratch) {
  const data = join(scratch, 'data');
  mkdirSync(data, { recursive: true });
  const cells = (tab, n) => Array.from({ length: n }, (_, i) => ({ id: `${tab}c${i}`, name: `Shell ${i + 1}`, profileId: 'shell' }));
  const layout = (n) => ({ cols: 3, rows: Math.ceil(n / 3), areas: Array.from({ length: n }, (_, i) => ({ col: i % 3, row: Math.floor(i / 3), colSpan: 1, rowSpan: 1 })) });
  const projects = Array.from({ length: 4 }, (_, p) => {
    const path = join(scratch, `project-${p}`);
    mkdirSync(join(path, 'src'), { recursive: true });
    writeFileSync(join(path, 'readme.md'), `# Project ${p}\n\nText of the project.\n`);
    for (let f = 0; f < 40; f++) writeFileSync(join(path, 'src', `file-${f}.ts`), `export const value${f} = ${f};\n`);
    return { id: `p${p}`, name: `Project ${p + 1}`, path, color: '#3b82f6', archive: [], activeTabId: `p${p}t0`, tabs: [{ id: `p${p}t0`, name: 'Grid', layout: layout(6), cells: cells(`p${p}t0`, 6) }] };
  });
  writeFileSync(join(data, 'state.json'), js({
    version: 1, activeProjectId: 'p0', projects,
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
    snippets: Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, title: `Snippet ${i}`, text: `echo ${i}` })), presets: [],
    settings: { language: 'en', appearance: { theme: 'dark' }, fontSize: 13, shell: process.platform === 'win32' ? 'cmd' : 'zsh', lastProfileId: 'shell', backgroundLoad: 'off', agentModeNoticeSeen: true, agentModeIntroDismissed: true },
  }));
  seedTrust(data, ...projects.map((p) => p.path));
  seedClaudeLogin(join(scratch, 'home'));
  const long = randomUUID();
  for (let i = 0; i < 30; i++) seedThread(data, { threadId: randomUUID(), projectId: 'p0', cwd: projects[0].path, items: 40, title: `Chat ${i}`, updatedAt: Date.now() - (i + 2) * 60_000 });
  seedThread(data, { threadId: long, projectId: 'p0', cwd: projects[0].path, items: 3000, title: 'Long chat', updatedAt: Date.now() - 150_000 }); // not the newest, which the row of the agent stands for
  const ledger = option('ledger');
  if (ledger) {
    mkdirSync(join(data, 'usage'), { recursive: true });
    for (const end of ['', '-wal']) if (existsSync(ledger + end)) copyFileSync(ledger + end, join(data, 'usage', `ledger.sqlite${end}`));
  }
  return { data, long };
}

async function run(places) {
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-first-open-'));
  let child = null;
  const measured = new Map(places.map((p) => [p.id, []]));
  try {
    const { data, long } = seed(scratch);
    const port = await freePort();
    child = launchApp({
      dataDir: data, scratch, port,
      extraEnv: { ...NO_LIMITS, CLAUDE_CONFIG_DIR: null, ...standInClis(scratch), ...(process.env.MC_FAKE_PROVIDERS ? { MC_FAKE_PROVIDERS: process.env.MC_FAKE_PROVIDERS } : {}) },
    });
    const page = await connectPage(port, { timeoutMs: 60000 });
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'the app');
    await waitFor(page, has(tid('rail-settings')), 30000, 'the rail');
    await sleep(Number(option('settle') ?? 8000)); // the terminals are up, and what loads ahead when idle has loaded
    await page.evaluate(`${WATCH}; true`);
    const fill = (text) => text?.replaceAll('THREAD', long);
    for (const time of [0, 1]) {
      for (const place of places) {
        let result = { first: null, done: null, block: 0 };
        try {
          if (place.before) {
            await page.evaluate(`(() => { ${fill(place.before)}; })()`);
            await waitFor(page, has(fill(place.beforeSees)), 5000, place.id);
            await sleep(150);
          }
          const over = hover(fill(place.open));
          if (over) { await page.evaluate(over); await sleep(HOVER_MS); }
          result = await page.evaluate(`window.__open(${js({ open: fill(place.open), root: fill(place.root), isThere: fill(place.isThere), late: LATE[place.id]?.selector, quietMs: LATE[place.id] ? 2500 : 400, maxMs: 15000 })})`);
        } catch (error) { console.error(`${place.id}: ${error.message.split('\n')[0]}`); }
        measured.get(place.id)[time] = result;
        if (place.close) await page.evaluate(`(() => { ${place.close}; })()`);
        await sleep(200);
      }
    }
    await quitApp({ child, evaluate: page.evaluate });
    page.close();
  } finally {
    await killAppTreeAndWait(child);
    removeScratch(scratch);
  }
  return measured;
}

/** `{ place: [first time, second time] }`, each `{ first, done, block }` (shown, usable, block) and `late` where such a part came, with the medians of the runs; null: it never came. */
export function summary(runs) {
  const value = (list) => (list.some((v) => v === null || v === undefined) ? null : median(list));
  return Object.fromEntries([...runs[0].keys()].map((id) => [id, [0, 1].map((time) => Object.fromEntries(['first', 'done', 'block', ...(runs.some((r) => r.get(id)[time]?.late) ? ['late'] : [])].map((key) => [key, value(runs.map((r) => r.get(id)[time]?.[key]).filter((v) => key !== 'late' || v))])))]));
}

const isOver = ({ first, done }) => first === null || done === null || first > FIRST_MS || done > DONE_MS;

function print(result, before) {
  const show = (v) => (v === null || v === undefined ? '-' : String(Math.round(v)));
  const cell = (id, time, key) => (before ? `${show(before[id]?.[time]?.[key])} > ${show(result[id][time][key])}` : show(result[id][time][key])).padStart(before ? 13 : 7);
  const late = (id) => (result[id].some((r) => r.late) ? `  later: ${LATE[id].name} (${result[id].map((r) => show(r.late)).join(', ')})` : '');
  console.log(`${'place'.padEnd(24)}${['shown', 'usable', 'block', 'shown 2', 'usable 2', 'block 2'].map((h) => h.padStart(before ? 13 : 7)).join(' ')}`);
  for (const id of Object.keys(result)) console.log(`${id.padEnd(24)}${[0, 1].flatMap((time) => ['first', 'done', 'block'].map((key) => cell(id, time, key))).join(' ')}${result[id].some(isOver) ? '  OVER' : ''}${late(id)}`);
}

async function main() {
  const compare = option('compare');
  if (compare) {
    const [before, after] = compare.split(',').map((file) => JSON.parse(readFileSync(file, 'utf8')));
    print(after, before);
    return true;
  }
  const only = option('only')?.split(',');
  const places = only ? PLACES.filter((p) => only.some((o) => p.id.startsWith(o))) : PLACES;
  const runs = [];
  for (let i = 0; i < Number(option('runs') ?? 3); i++) runs.push(await run(places));
  const result = summary(runs);
  print(result);
  if (option('json')) writeFileSync(option('json'), js(result, null, 1));
  return !Object.values(result).flat().some(isOver);
}

if (process.argv[1] && process.argv[1].endsWith('perf-first-open.mjs')) {
  main().then((ok) => process.exit(ok ? 0 : 1), (error) => { console.error(`FAIL ${error.stack}`); process.exit(1); });
}
