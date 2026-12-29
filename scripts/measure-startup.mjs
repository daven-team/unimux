// Startup timing of the built app (0.9.4): launches the Tauri check build several times with a scratch data dir and home (2 projects, a 2x2
// grid each) and prints the marks of startup.log (ms since process start) with their medians.
// Usage: npm run build:check && node scripts/measure-startup.mjs [runs=5] [options]
//   --cells=agent       Claude cells instead of plain shells, with stand-ins for claude and codex. Their `--version` takes
//                       --version-ms=800, about what the start of the real program takes; the marks cli-detected-claude and
//                       first-spawn are the ones to look at.
//   --feed-ms=700       automatic updates with a local feed that has nothing new and answers after this time
//                       (update-gate-done and window-created).
//   --away              the folder of the second project is on a server that does not answer (renderer-boot, keyboard-ready).
//   --before=<exe>      another check build (unimux.exe) to compare with: each run starts both, one after the other, because
//                       numbers of two separate runs do not compare.
// Never touches the user's data dir or home; kills only the PIDs it started; deletes its scratch dirs.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { delimiter, join, resolve } from 'node:path';
import { cutPath, removeScratch, scratchHome, scrubAppEnv } from './app-env.mjs';
import { killTree, sleep } from './ssh-ui-lib.mjs';
import { appBinary, measurementNeedsCompleteApp, spawnApp } from './real-app.mjs';

// Numbers from an app that still answers MC_NOT_YET mean nothing: blocked until every package it calls landed.
measurementNeedsCompleteApp();

const option = (name) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const runs = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a))) || 5;
const agents = option('cells') === 'agent';
const versionMs = Number(option('version-ms') ?? 800);
const feedMs = option('feed-ms') === undefined ? null : Number(option('feed-ms'));
const away = option('away') !== undefined;
const before = option('before');
if (before && !existsSync(before)) throw new Error(`no build at ${before}`);
// Electron and Tauri marks (startup.log of either build); a mark one of them does not write is left out.
const SHOWN = ['modules-loaded', 'instance-lock', 'state-loaded', 'app-ready', 'update-gate-done', 'window-created', 'ready-to-show', 'page-loaded', 'app-drawn', 'window-shown', 'cli-detected-claude', 'cli-detected-codex', 'keyboard-ready', 'renderer-boot', 'first-spawn', 'first-output'];
/** Marks that may come after the first output; an older build has only some of them. */
const LATE = ['renderer-boot', 'keyboard-ready', ...(agents ? ['cli-detected-claude', 'cli-detected-codex'] : [])];
const LATE_WAIT_MS = 6000;

/** claude and codex that are slow to tell their version and otherwise draw a line and stay. */
function writeStandIns(root) {
  const dir = join(root, 'stand-ins');
  mkdirSync(dir, { recursive: true });
  for (const [name, version] of [['claude', '2.1.354 (Claude Code)'], ['codex', 'codex-cli 0.174.0']]) {
    const program = join(dir, `fake-${name}.mjs`);
    writeFileSync(program, [
      `if (process.argv[2] === '--version') setTimeout(() => console.log(${JSON.stringify(version)}), ${versionMs});`,
      // It ends with what started it: a killed app can leave it behind, and it would disturb the next run.
      `else { console.log('${name} stand-in'); setInterval(() => { try { process.kill(process.ppid, 0); } catch { process.exit(); } }, 200); }`,
    ].join('\n'));
    if (process.platform === 'win32') writeFileSync(join(dir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${program}" %*\r\n`);
    else writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${program}" "$@"\n`, { mode: 0o755 });
  }
  return Object.fromEntries(Object.entries(cutPath()).map(([key, system]) => [key, `${dir}${delimiter}${system}`]));
}

/** A feed that never has anything new. */
async function startFeed() {
  const server = createServer((_req, res) => setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const file = { url: 'http://127.0.0.1/none', signature: '' };
    res.end(JSON.stringify({ version: '0.0.1', notes: '', pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': file, 'darwin-aarch64': file, 'darwin-x86_64': file } }));
  }, feedMs));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  server.unref();
  return `http://127.0.0.1:${server.address().port}`;
}

function writeScratchState(root) {
  const projects = [0, 1].map((n) => {
    // An address that is reserved for examples: nothing answers there.
    const path = away && n === 1 ? '\\\\192.0.2.1\\away\\project' : join(root, `project-${n}`);
    if (!path.startsWith('\\\\')) mkdirSync(path, { recursive: true });
    const cells = [0, 1, 2, 3].map(() => ({ id: randomUUID(), profileId: agents ? 'claude' : 'shell' }));
    const tab = { id: randomUUID(), name: 'Grid', color: '#60a5fa', layout: { cols: 2, rows: 2, areas: [0, 1, 2, 3].map((i) => ({ col: i % 2, row: Math.floor(i / 2), colSpan: 1, rowSpan: 1 })) }, cells };
    return { id: randomUUID(), name: `startup-${n}`, path, color: '#3b82f6', tabs: [tab], archive: [], activeTabId: tab.id };
  });
  mkdirSync(join(root, 'data'), { recursive: true });
  const shell = process.platform === 'win32' ? 'cmd' : 'bash';
  const profiles = [['claude', 'Claude', '#d97757'], ['codex', 'Codex', '#e8e8e8'], ['shell', 'Terminal', '#7a7a7a']].map(([id, name, color]) => ({ id, name, cli: id, args: '', color }));
  const settings = { language: 'en', shell, ...(agents ? { agentModeIntroDismissed: true, lastProfileId: 'claude' } : {}), ...(feedMs === null ? {} : { updateMode: 'ask' }) };
  writeFileSync(join(root, 'data', 'state.json'), JSON.stringify({ version: 1, settings, ...(agents ? { profiles } : {}), activeProjectId: projects[0].id, projects }));
}

const marksOf = (line) => Object.fromEntries([...line.matchAll(/([a-z-]+)=(\d+)/g)].map((m) => [m[1], Number(m[2])]));
const feed = feedMs === null ? null : await startFeed();

async function launchOnce(binary) {
  const root = mkdtempSync(join('D:\\Projekty', '_tmp-094start-'));
  writeScratchState(root);
  const { env: homeEnv } = scratchHome(root);
  const env = {
    ...scrubAppEnv({ ...process.env }), ...homeEnv, ...(agents ? writeStandIns(root) : {}), ...(feed ? { MC_UPDATE_FEED: feed } : {}),
    MC_DATA_DIR: join(root, 'data'), MC_OFFSCREEN: '1', MC_DEBUG_PORT: '0',
  };
  // spawnApp starts the build that is named here.
  process.env.MC_APP_BINARY = binary;
  const child = spawnApp({ cwd: process.cwd(), env, stdio: 'ignore' });
  const log = join(root, 'data', 'startup.log');
  let line = '';
  const read = () => { if (existsSync(log)) line = readFileSync(log, 'utf8').trim().split('\n').at(-1) ?? ''; };
  try {
    for (let i = 0; i < 200 && !/first-output=/.test(line); i++) { await sleep(100); read(); }
    const end = Date.now() + LATE_WAIT_MS;
    while (Date.now() < end && LATE.some((name) => !(name in marksOf(line)))) { await sleep(100); read(); }
  } finally {
    killTree(child.pid);
    await sleep(1000);
    removeScratch(root);
  }
  if (!/first-output=/.test(line)) throw new Error(`no first output in startup.log: ${line}`);
  return marksOf(line);
}

const median = (values) => { const v = [...values].sort((a, b) => a - b); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
const builds = [...(before ? [{ name: 'before', binary: resolve(before), results: [] }] : []), { name: before ? 'after' : '', binary: resolve(appBinary()), results: [] }];
for (const { binary } of builds) await launchOnce(binary); // warm-up (disk cache), not counted
for (let i = 0; i < runs; i++) {
  // The one that goes first changes, so neither always finds the other's warm cache.
  for (const build of i % 2 ? [...builds].reverse() : builds) {
    const marks = await launchOnce(build.binary);
    build.results.push(marks);
    console.log(`run ${i + 1}${build.name && ` ${build.name}`}: ${Object.entries(marks).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  }
}
const medianOf = ({ results }, name) => { const values = results.map((r) => r[name]).filter((v) => v !== undefined); return values.length ? median(values) : undefined; };
console.log(`\nmedian (ms since process start)${before ? ', before and after' : ''}:`);
for (const name of SHOWN) {
  const values = builds.map((build) => medianOf(build, name));
  if (values.some((v) => v !== undefined)) console.log(`  ${name.padEnd(before ? 20 : 16)} ${values.map((v) => (before ? String(v ?? '-').padStart(6) : v)).join(' ')}`);
}
