// The job `plan` of ci.yml: writes `checks`, `packages` and `reuse` to GITHUB_OUTPUT (what the run does, see planOf in
// ci-run.mjs). Whatever cannot be read (the API, the tags, the changed files) makes the run do more, never less.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { findReleaseRun, planOf } from './ci-run.mjs';

const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref = '', GITHUB_SHA: commit, GITHUB_REPOSITORY: repository } = process.env;
const exec = (command, args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const tried = async (what, read, otherwise) => {
  try { return await read(); } catch (error) { console.log(`::warning::${what} could not be read: ${String(error.message).split('\n')[0]}`); return otherwise; }
};
const api = async (path) => JSON.parse(exec('gh', ['api', path]));

const isPull = event === 'pull_request';
const plan = planOf({
  event, ref,
  released: isPull || event === 'workflow_dispatch' ? null : await tried('The runs of this commit', () => findReleaseRun(api, repository, commit), null),
  hasTag: event === 'push' && await tried('The tags', () => exec('git', ['ls-remote', '--tags', 'origin', 'v*']).split('\n').some((line) => line.startsWith(commit)), false),
  // A pull request is checked out as its merge commit, whose first parent is the base.
  changed: isPull ? await tried('The changed files', () => exec('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD']).split('\n'), null) : null,
});
const text = `This run: ${plan.why}. Checks: ${plan.checks ? 'yes' : 'no'}, packages: ${plan.packages ? 'yes' : 'no'}.`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `checks=${plan.checks}\npackages=${plan.packages}\nreuse=${plan.reuse}\n`);
