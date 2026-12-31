// Which CI run may be released, and what a new run still has to do. Used by the job `plan` of ci.yml (ci-plan.mjs), by
// `npm run publish-release` (release.mjs) and by "Publish release" (verify-release-build.mjs), so all three mean the same by
// "checked". Pure functions over the answers of the GitHub API; `api(path)` is handed in.
import { PLATFORMS } from './release-lib.mjs';

export const WORKFLOW = '.github/workflows/ci.yml';
/**
 * The jobs a run must have passed before its artifacts are published. `Checks` passes only when every check job of ci.yml did;
 * the three platform builds keep their names of 1.1.x; `Release assets` verified the exact asset list with its signatures.
 */
export const RELEASE_JOBS = ['Checks', 'Windows x64', 'macOS Apple Silicon', 'macOS Intel', 'Release assets', 'Update 1.2.8 -> this build'];
/** What "Publish release" downloads, and the list the run itself assembled from it. */
export const RELEASE_ARTIFACTS = [...PLATFORMS.map(({ artifact }) => `unimux-${artifact}`), 'release-preview'];
/** Never a pull request: it builds a merge commit GitHub makes up, and without signatures. */
const EVENTS = ['push', 'workflow_dispatch', 'schedule'];

/** Why the artifacts of `run` must not be published for `commit`; empty when they may. */
export function releaseProblems({ run, jobs, artifacts }, { repository, commit }) {
  const problems = [];
  const same = (what, is, wanted) => { if (is !== wanted) problems.push(`${what} is ${is ?? 'missing'}, not ${wanted}`); };
  same('the status', run.status, 'completed');
  same('the conclusion', run.conclusion, 'success');
  same('the workflow', run.name, 'CI');
  same('the workflow file', run.path?.split('@')[0], WORKFLOW);
  same('the repository', run.repository?.full_name, repository);
  same('the repository of the code', run.head_repository?.full_name, repository);
  same('the commit', run.head_sha, commit);
  if (!EVENTS.includes(run.event)) problems.push(`a run of the event ${run.event} is not released`);
  for (const name of RELEASE_JOBS) {
    const named = jobs.filter((job) => job.name === name);
    if (named.length !== 1) problems.push(`the job ${name} is there ${named.length} times`);
    else same(`the job ${name}`, named[0].conclusion, 'success');
  }
  for (const job of jobs) {
    if (!RELEASE_JOBS.includes(job.name) && !['success', 'skipped'].includes(job.conclusion)) problems.push(`the job ${job.name} ended as ${job.conclusion}`);
  }
  for (const name of RELEASE_ARTIFACTS) {
    if (!artifacts.some((artifact) => artifact.name === name && !artifact.expired)) problems.push(`the artifact ${name} is gone`);
  }
  return problems;
}

/** A run with everything `releaseProblems` looks at. */
export async function readRun(api, repository, run) {
  const { jobs } = await api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
  const { artifacts } = await api(`repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`);
  return { run, jobs, artifacts };
}

/** The newest run whose artifacts may be published for `commit`, or null. */
export async function findReleaseRun(api, repository, commit) {
  const { workflow_runs: runs } = await api(`repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${commit}&status=success&per_page=50`);
  for (const run of [...runs].sort((a, b) => b.id - a.id)) {
    if (releaseProblems(await readRun(api, repository, run), { repository, commit }).length === 0) return run;
  }
  return null;
}

/** What GitHub writes at a job it found no machine for: nothing of it ran, and that says nothing about the commit. */
const NO_MACHINE = /not acquired by Runner/i;

/**
 * Whether a run that is over failed only because GitHub had no machine for some of its jobs; then they are started again.
 * `notesOf(job)` gives the annotations of a job. A job somebody cancelled looks the same but for them.
 */
export async function lacksOnlyMachines(jobs, notesOf) {
  const bad = jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion));
  // `Checks` is red because of the others, not by itself.
  const own = bad.filter((job) => job.name !== 'Checks');
  if (own.length === 0 || own.some((job) => job.steps?.length)) return false;
  for (const job of own) if (!(await notesOf(job)).some((note) => NO_MACHINE.test(note.message ?? ''))) return false;
  return true;
}

/** Files that decide how the app is packed: the bundles are built in a pull request only when one of them changed. */
const PACKAGING = [
  /^\.github\//, /^resources\//, /^package(-lock)?\.json$/, /^\.npmrc$/, /^vite\./,
  /^src-tauri\/(Cargo\.(toml|lock)|resources\/|vendor\/)/, /^src-tauri\/crates\/[^/]+\/(Cargo\.toml|build\.rs)$/,
  /^src-tauri\/crates\/unimux-app\/(tauri[^/]*\.json|capabilities|permissions|[^/]*manifest|icons|[^/]*\.(plist|nsh|nsi|entitlements)$)/,
  /^src-tauri\/crates\/(unimux-voice|unimux-update)\//, /^src-tauri\/crates\/unimux-app\/src\/(bin\/|update_window)/,
  /^scripts\/(release|check-bundle|fetch-voice|prepare-release|smoke-start|ci-|msvc-run|verify-release)/,
];
export const isPackaging = (file) => PACKAGING.some((pattern) => pattern.test(file));

/**
 * What a run does. `released`: the finding of findReleaseRun for this commit; `hasTag`: a version tag points at it; `changed`:
 * the files of the pull request, null when unknown.
 */
export function planOf({ event, ref, released = null, hasTag = false, changed = null }) {
  if (event === 'pull_request') {
    const packages = changed === null || changed.some(isPackaging);
    return { checks: true, packages, reuse: '', why: packages ? 'a pull request that touches the packaging' : 'a pull request without a change to the packaging' };
  }
  // Somebody asked for this run: it repeats everything.
  if (event === 'workflow_dispatch') return { checks: true, packages: true, reuse: '', why: 'a rehearsal of a release' };
  if (released) return { checks: false, packages: false, reuse: String(released.id), why: `run ${released.id} checked, built and signed this very commit` };
  if (event === 'schedule') return { checks: true, packages: true, reuse: '', why: 'the rehearsal of the night' };
  if (ref.startsWith('refs/tags/v')) return { checks: true, packages: true, reuse: '', why: 'a release that no run has checked yet' };
  if (hasTag) return { checks: false, packages: false, reuse: '', why: 'a version tag points at this commit: the run of the tag checks it' };
  return { checks: true, packages: false, reuse: '', why: 'a push' };
}
