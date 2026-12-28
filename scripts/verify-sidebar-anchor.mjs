// Real-app check (npm run build:check first): the limit rings at the bottom of the rail stay where they are, frame by
// frame, when a tool that loads on demand (Git, Databases) is opened for the first time. Until 1.2.9 the limits
// panel jumped up for a few frames while the panel's code loaded. Runs on a scratch repo and data dir.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp, scratchRoot, sleep, sshState, writeState } from './ssh-ui-lib.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;

const root = scratchRoot('sideanchor');
const project = join(root, 'project');
const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@example.com' };
writeFileSync(join(root, 'gitconfig'), '');
execFileSync('git', ['init', '-q', '-b', 'main', project], { env, windowsHide: true, stdio: 'ignore' });
for (let i = 0; i < 5; i++) {
  writeFileSync(join(project, 'f.txt'), `v${i}\n`);
  execFileSync('git', ['add', '.'], { cwd: project, env, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `change ${i}`], { cwd: project, env, windowsHide: true, stdio: 'ignore' });
}
let app;
let failed = false;
try {
  writeState(root, sshState({ projectPath: project }));
  app = await launchApp(root);
  await app.until(`!!window.__mc?.setProviderLimits && !!document.querySelector('${tid('right-tab-git')}')`, 'the tools');
  // No account in the scratch home: limits a session would report bring the ring up.
  await app.evaluate(`window.__mc.setProviderLimits('claude', [{ kind: '5h', usedPercent: 40, resetsAt: Math.floor(Date.now() / 1000) + 7200 }]), true`);
  await app.until(`!!document.querySelector(${js(tid('rail-usage'))})`, 'the limit rings');
  await sleep(1500);
  for (const tile of [tid('right-tab-git'), tid('right-tab-db')]) {
    // Every frame from the click on: the top of the rings.
    await app.evaluate(`(() => { const tops = window.__anchorTops = []; let n = 0;
      const step = () => { const h = document.querySelector(${js(tid('rail-usage'))}); tops.push(h ? Math.round(h.getBoundingClientRect().top) : -1); if (++n < 90) requestAnimationFrame(step); };
      requestAnimationFrame(step); document.querySelector('${tile}').click(); return true; })()`);
    await sleep(2500);
    const tops = await app.evaluate('window.__anchorTops');
    const moved = new Set(tops.slice(1)).size > 1 || tops.slice(1).some((t) => t !== tops[0]);
    const summary = `${tile}: ${tops.length} frames, top ${Math.min(...tops)}..${Math.max(...tops)} px`;
    if (moved) { failed = true; console.log(`FAIL ${summary}: the limit rings moved (${[...new Set(tops)].join(' -> ')})`); }
    else console.log(`OK ${summary}: the limit rings stayed in place`);
  }
} finally {
  await app?.close?.();
}
if (failed) process.exit(1);
