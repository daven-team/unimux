// Waits for a run of GitHub Actions: node scripts/ci-watch.mjs <run id>   (exit code 0 when it is green; `npm run publish-release`
// waits the same way)
//
// GitHub gives up on a job it finds no machine for within 15 minutes, which happens to the macOS ones, and the run is red without
// a word about the commit. Such jobs are started again, and only they; a job that failed by itself is never repeated.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { lacksOnlyMachines } from './ci-run.mjs';

export const MOST_RESTARTS = 5;

/**
 * True when the run ends green. `api(path)` reads from GitHub, `watch(id)` returns when the run is over, `restart(id)` starts its
 * failed jobs again.
 */
export async function waitForRun(id, repository, { api, watch, restart, sleep, log = console.log }) {
  const read = () => api(`repos/${repository}/actions/runs/${id}`);
  for (let restarts = 0; ; restarts++) {
    await watch(id);
    let run = await read();
    // The watcher may lose its connection long before the run is over.
    while (run.status !== 'completed') { await sleep(30000); run = await read(); }
    if (run.conclusion === 'success') return true;
    const { jobs } = await api(`repos/${repository}/actions/runs/${id}/jobs?per_page=100`);
    if (restarts === MOST_RESTARTS || !await lacksOnlyMachines(jobs, (job) => api(`repos/${repository}/check-runs/${job.id}/annotations`))) return false;
    log(`GitHub had no machine for some jobs of run ${id}: they are started again (${restarts + 1} of ${MOST_RESTARTS}).`);
    await restart(id);
    // Until GitHub shows the new attempt, the old one still looks like the end.
    for (let i = 0; i < 60 && (await read()).run_attempt === run.run_attempt; i++) await sleep(5000);
  }
}

/** The same with the `gh` of this machine. */
export const watchRun = (id, repository) => waitForRun(id, repository, {
  api: async (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })),
  watch: async () => { try { execFileSync('gh', ['run', 'watch', String(id), '--repo', repository], { stdio: 'inherit' }); } catch { /* what became of it is read next */ } },
  restart: async () => { execFileSync('gh', ['run', 'rerun', String(id), '--failed', '--repo', repository], { stdio: 'inherit' }); },
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = Number(process.argv[2]);
  if (!id) { console.error('Which run? node scripts/ci-watch.mjs <run id>'); process.exit(2); }
  const repository = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
  process.exit(await watchRun(id, repository) ? 0 : 1);
}
