// Real-app check of the Git panel layout (npm run build:check first): a saved history height taller than the panel must not push
// the history over the commit box, a long list of changes scrolls instead of pushing the history out, and in a tall panel the
// history keeps its saved height. Its rows fill it down to the end of the panel and scroll to the oldest commit.
// GIT_LAYOUT_SHOTS=1 saves screenshots.
// Runs on a scratch git repository and a scratch data dir.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp, scratchRoot, sleep, sshState, writeState } from './ssh-ui-lib.mjs';
import { tid, tidStart } from './testids.mjs';
import { removeScratch } from './app-env.mjs';

const js = JSON.stringify;
const COMMIT = tidStart('git-commit-');
const SAVED_HISTORY = 520;
const CASES = [
  { name: 'short panel, one change', height: 560, files: 0 },
  { name: 'short panel, 40 changes', height: 560, files: 40 },
  { name: 'tall panel, 40 changes', height: 1000, files: 40, keepsHeight: true },
];

async function check({ name, height, files, keepsHeight }) {
  const root = scratchRoot('gitlayout');
  const project = join(root, 'project');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@example.com' };
  writeFileSync(join(root, 'gitconfig'), '');
  const git = (...args) => execFileSync('git', args, { cwd: project, env, windowsHide: true, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  for (let i = 0; i < 120; i++) {
    writeFileSync(join(project, 'f.txt'), `v${i}\n`);
    git('add', '.');
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `feat: change number ${i} with a fairly long subject line`);
  }
  writeFileSync(join(project, 'f.txt'), 'dirty\n');
  for (let i = 0; i < files; i++) writeFileSync(join(project, `new-${i}.txt`), 'x');
  let app;
  try {
    writeState(root, sshState({ projectPath: project }));
    app = await launchApp(root);
    await app.evaluate(`localStorage.setItem('mc-git-history-v1', JSON.stringify({ collapsed: false, height: ${SAVED_HISTORY} })), true`);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 900, height, deviceScaleFactor: 1, mobile: false });
    await app.evaluate('location.reload(), true');
    await sleep(2000);
    await app.until(`!!document.querySelector(${js(tid('rail-tile-git'))})`, 'git button');
    await app.click(tid('rail-tile-git'));
    await app.until(`document.querySelectorAll(${js(COMMIT)}).length >= 5 && !!document.querySelector(${js(tid('git-message-box'))})`, 'git panel');
    await sleep(400);
    const r = await app.evaluate(`(() => {
      const box = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
      return { panel: box(${js(tid('git-panel'))}), commitBox: box(${js(tid('git-message-box'))}), list: box(${js(tid('git-changes-body'))}), history: box(${js(tid('git-history'))}) };
    })()`);
    const problems = [];
    if (r.commitBox.bottom > r.history.top + 1) problems.push('the commit box runs under the history');
    if (r.list.bottom > r.history.top + 1) problems.push('the list of changes runs under the history');
    if (r.history.bottom > r.panel.bottom + 1) problems.push('the history is cut at the bottom of the panel');
    if (r.list.h < 40) problems.push(`the list of changes has no room (${r.list.h} px)`);
    if (keepsHeight && Math.abs(r.history.h - SAVED_HISTORY) > 1) problems.push(`the history lost its saved height (${r.history.h} px)`);
    if (problems.length) throw new Error(`${name}: ${problems.join('; ')} ${JSON.stringify(r)}`);

    // The rows of the history fill its list down to the bottom, and scrolled to the end the last commit shows.
    const fill = () => app.evaluate(`(() => {
      const panel = document.querySelector(${js(tid('git-panel'))}).getBoundingClientRect();
      const history = document.querySelector(${js(tid('git-history'))}).getBoundingClientRect();
      const log = document.querySelector(${js(tid('git-log'))});
      const logBox = log.getBoundingClientRect();
      const rows = [...log.querySelectorAll(${js(COMMIT)})].map((e) => e.getBoundingClientRect()).filter((b) => b.bottom > logBox.top && b.top < logBox.bottom);
      const lowest = Math.max(...rows.map((b) => b.bottom));
      return { panelBottom: Math.round(panel.bottom), historyBottom: Math.round(history.bottom), historyH: Math.round(history.height),
        logBottom: Math.round(logBox.bottom), rowsBottom: Math.round(lowest), atEnd: log.scrollHeight - log.scrollTop - log.clientHeight < 2,
        commits: log.querySelectorAll(${js(COMMIT)}).length, last: [...log.querySelectorAll(${js(tid('git-subject'))})].some((e) => e.textContent.includes('change number 0 '))
          && (() => { const b = [...log.querySelectorAll(${js(COMMIT)})].pop().getBoundingClientRect(); return b.bottom <= logBox.bottom + 1 && b.top >= logBox.top - 1; })() };
    })()`);
    let f = await fill();
    if (f.historyBottom < f.panelBottom - 12) problems.push(`the history stops ${f.panelBottom - f.historyBottom} px above the panel's end`);
    if (f.rowsBottom < f.logBottom - 30) problems.push(`the commit rows end ${f.logBottom - f.rowsBottom} px above the list's end`);
    if (process.env.GIT_LAYOUT_SHOTS) await app.screenshot(`git-history-${height}.png`);
    for (let i = 0; i < 20 && !(f.atEnd && f.last); i++) {
      await app.evaluate(`(() => { const log = document.querySelector(${js(tid('git-log'))}); log.scrollTop = log.scrollHeight; log.dispatchEvent(new Event('scroll')); return true; })()`);
      await sleep(500);
      f = await fill();
    }
    if (!f.last) problems.push(`scrolled to the end the oldest commit does not show ${JSON.stringify(f)}`);
    if (process.env.GIT_LAYOUT_SHOTS) await app.screenshot(`git-history-${height}-end.png`);

    if (problems.length) throw new Error(`${name}: ${problems.join('; ')} ${JSON.stringify(f)}`);
    console.log(`OK ${name}`);
  } finally {
    if (app) await app.close();
    removeScratch(root);
  }
}

for (const c of CASES) await check(c);
