import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { MOST_RESTARTS, waitForRun } from '../scripts/ci-watch.mjs';
// @ts-expect-error plain ESM script without types
import { NAMED, PARTS, commands, selection, workspaceCrates } from '../scripts/ci-rust-tests.mjs';
// @ts-expect-error plain ESM script without types
import { findReleaseRun, isPackaging, planOf, releaseProblems, RELEASE_ARTIFACTS, RELEASE_JOBS, WORKFLOW } from '../scripts/ci-run.mjs';

const repository = 'daven-team/unimux';
const commit = 'a'.repeat(40);
const at = { repository, commit };
const good = (more: object = {}) => ({
  run: {
    id: 7, name: 'CI', path: WORKFLOW, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', head_sha: commit,
    repository: { full_name: repository }, head_repository: { full_name: repository }, ...more,
  },
  jobs: [...RELEASE_JOBS, 'Lint (Windows)'].map((name: string) => ({ name, conclusion: 'success' })).concat({ name: 'Release metadata', conclusion: 'skipped' }),
  artifacts: RELEASE_ARTIFACTS.map((name: string) => ({ name, expired: false })),
});
const problems = (found: ReturnType<typeof good>): string[] => releaseProblems(found, at);

describe('a CI run that may be released', () => {
  it('checked, built and signed exactly this commit, in any run of this repository that is no pull request', () => {
    for (const event of ['workflow_dispatch', 'push', 'schedule']) expect(problems(good({ event }))).toEqual([]);
  });

  it('is of this commit, this repository and this workflow, and green', () => {
    for (const wrong of [
      { head_sha: 'b'.repeat(40) }, { conclusion: 'failure' }, { status: 'in_progress' }, { event: 'pull_request' }, { name: 'Tauri' },
      { path: '.github/workflows/tauri.yml' }, { repository: { full_name: 'x/unimux' } }, { head_repository: { full_name: 'x/unimux' } }, { head_repository: null },
    ]) expect(problems(good(wrong)), JSON.stringify(wrong)).toHaveLength(1);
  });

  it('passed every job of the release: none is missing, skipped or there twice', () => {
    for (const name of RELEASE_JOBS) {
      for (const conclusion of ['skipped', 'failure', 'cancelled', null]) {
        const found = good();
        found.jobs = found.jobs.map((job) => (job.name === name ? { name, conclusion: conclusion as string } : job));
        expect(problems(found), `${name} ${conclusion}`).toHaveLength(1);
      }
      const without = good();
      without.jobs = without.jobs.filter((job) => job.name !== name);
      expect(problems(without)).toHaveLength(1);
      const twice = good();
      twice.jobs.push({ name, conclusion: 'success' });
      expect(problems(twice)).toHaveLength(1);
    }
    const other = good();
    other.jobs.push({ name: 'Something new', conclusion: 'failure' });
    expect(problems(other)).toEqual(['the job Something new ended as failure']);
  });

  it('still has its artifacts', () => {
    const old = good();
    old.artifacts[1].expired = true;
    old.artifacts.pop();
    expect(problems(old)).toEqual([`the artifact ${RELEASE_ARTIFACTS[1]} is gone`, 'the artifact release-preview is gone']);
  });

  it('is the newest one that fits', async () => {
    const runs = [good({ id: 3 }), good({ id: 9, event: 'pull_request' }), good({ id: 5 })];
    const api = async (path: string) => {
      if (path.includes('/workflows/ci.yml/runs?')) { expect(path).toContain(`head_sha=${commit}`); return { workflow_runs: runs.map(({ run }) => run) }; }
      return runs.find(({ run }) => path.includes(`/runs/${run.id}/`));
    };
    expect((await findReleaseRun(api, repository, commit)).id).toBe(5);
    expect(await findReleaseRun(api, repository, 'b'.repeat(40)).catch(() => 'asked for another commit')).toBe('asked for another commit');
  });
});

describe('what a CI run does', () => {
  const does = (more: object) => { const { checks, packages, reuse } = planOf({ ref: 'refs/heads/main', ...more }); return [checks, packages, reuse]; };
  const released = { id: 7 };

  it('checks every push, and leaves a tagged commit to the run of its tag', () => {
    expect(does({ event: 'push' })).toEqual([true, false, '']);
    expect(does({ event: 'push', hasTag: true })).toEqual([false, false, '']);
  });

  it('does everything for a tag, unless a run did it for this commit', () => {
    const tag = { event: 'push', ref: 'refs/tags/v1.3.1', hasTag: true };
    expect(does(tag)).toEqual([true, true, '']);
    expect(does({ ...tag, released })).toEqual([false, false, '7']);
  });

  it('does everything at night when something is new, and always when somebody asks', () => {
    expect(does({ event: 'schedule' })).toEqual([true, true, '']);
    expect(does({ event: 'schedule', released })).toEqual([false, false, '7']);
    expect(does({ event: 'workflow_dispatch', released, hasTag: true })).toEqual([true, true, '']);
  });

  it('packs a pull request only when it touches the packaging, or when nobody knows', () => {
    expect(does({ event: 'pull_request', changed: ['src/renderer/src/store.ts', 'src-tauri/crates/unimux-git/src/lib.rs', 'docs/GIT.md'] })).toEqual([true, false, '']);
    expect(does({ event: 'pull_request', changed: ['README.md', 'src-tauri/Cargo.lock'] })).toEqual([true, true, '']);
    expect(does({ event: 'pull_request', changed: null, released })).toEqual([true, true, '']);
    for (const file of ['.github/workflows/ci.yml', 'package-lock.json', 'vite.config.tauri.ts', 'resources/icon.ico', 'src-tauri/crates/unimux-app/tauri.macos.conf.json',
      'src-tauri/crates/unimux-app/capabilities/main.json', 'src-tauri/crates/unimux-voice/src/lib.rs', 'src-tauri/crates/unimux-app/Info.plist', 'scripts/release-build-assets.mjs']) expect(isPackaging(file), file).toBe(true);
  });
});

describe('ci.yml', () => {
  type Job = { name?: string; needs?: string | string[]; if?: string; strategy?: { matrix: { include?: { name: string }[]; part?: string[] } } };
  const text = readFileSync(join(__dirname, '..', WORKFLOW), 'utf8');
  const jobs = (load(text) as { jobs: Record<string, Job> }).jobs;
  const needs = (job: Job) => [job.needs ?? []].flat();

  it('has every job a release asks for, once', () => {
    const names = Object.values(jobs).flatMap(({ name = '', strategy }) => (name.includes('${{ matrix.name }}')
      ? strategy!.matrix.include!.map((one) => name.replace('${{ matrix.name }}', one.name)) : [name]));
    for (const name of RELEASE_JOBS) expect(names.filter((one) => one === name), name).toHaveLength(1);
    for (const artifact of RELEASE_ARTIFACTS) expect(text).toContain(artifact.replace(/^unimux-(windows|macos)/, '$1'));
  });

  it('lets `Checks` wait for every job that checks, whatever they are called', () => {
    const [[gate, checks]] = Object.entries(jobs).filter(([, { name }]) => name === 'Checks');
    const checking = Object.entries(jobs).filter(([id, job]) => id !== gate && job.if?.includes('needs.plan.outputs.checks')).map(([id]) => id);
    expect(checking.length).toBeGreaterThan(3);
    expect(needs(checks).sort()).toEqual(['plan', ...checking].sort());
    // Without `always()` a failed check would skip it, and a skipped job does not turn a run red by itself.
    expect(checks.if).toContain('always()');
    // Every job is one or the other: nothing runs that nobody waits for.
    const others = Object.entries(jobs).filter(([id]) => ![gate, 'plan', ...checking].includes(id));
    for (const [id, job] of others) expect(job.if, id).toMatch(/needs\.plan\.outputs\.packages|refs\/tags\/v/);
  });

  it('runs the tests of every crate, each in one part', () => {
    const crates: string[] = workspaceCrates();
    expect(crates).toContain('unimux-app');
    const named: string[] = Object.values(NAMED as Record<string, string[]>).flat();
    expect(named.filter((name) => !crates.includes(name))).toEqual([]);
    expect(new Set(named).size).toBe(named.length);
    // The last part is the workspace without the named ones, so a crate nobody thought of is in it.
    expect(selection('rest')).toEqual(['--workspace', ...named.flatMap((name) => ['--exclude', name])]);
    expect(() => selection('all')).toThrow('no such part');
    for (const part of PARTS) expect(commands(part)[0].join(' ')).toMatch(/^nextest run --cargo-profile checks --profile ci /);
    expect(jobs['rust-tests'].strategy!.matrix.part).toEqual(PARTS);
  });

  it('checks a release branch without packages, and only what a newer push replaces is cancelled', () => {
    const { on, concurrency } = load(text) as { on: { push: { branches: string[] } }; concurrency: { group: string; 'cancel-in-progress': string } };
    expect(on.push.branches).toEqual(expect.arrayContaining(['main', 'release-*']));
    const plan = planOf({ event: 'push', ref: 'refs/heads/release-1.3.1' });
    expect([plan.checks, plan.packages]).toEqual([true, false]);
    // Never a tag, main or a manual run: a release waits for them.
    const replaced = "github.event_name == 'pull_request' || github.event_name == 'push' && startsWith(github.ref, 'refs/heads/release-')";
    expect(concurrency['cancel-in-progress']).toBe(`\${{ ${replaced} }}`);
    expect(concurrency.group).toBe(`\${{ (${replaced}) && format('ci-{0}-{1}', github.event_name, github.ref) || format('ci-{0}', github.run_id) }}`);
  });
});

describe('a run GitHub had no machines for', () => {
  type Job = { id: number; name: string; conclusion: string; steps: object[] };
  const green: Job = { id: 1, name: 'Vitest (1/2)', conclusion: 'success', steps: [{}] };
  // As run 52958241237 had them in its first attempt.
  const lost: Job = { id: 2, name: 'Rust tests (macOS, app)', conclusion: 'cancelled', steps: [] };
  const gate: Job = { id: 3, name: 'Checks', conclusion: 'failure', steps: [{}] };
  const failed: Job = { id: 4, name: 'Lint (macOS)', conclusion: 'failure', steps: [{}] };
  const cancelled: Job = { id: 5, name: 'macOS Intel', conclusion: 'cancelled', steps: [] };
  const notes: Record<number, { message: string }[]> = {
    2: [{ message: 'The job was not acquired by Runner of type hosted even after multiple attempts' }, { message: 'Due to capacity constraints, ...' }],
    3: [{ message: 'Process completed with exit code 1.' }],
  };
  /** The attempts of a run, one after another; the last one stays. */
  const follow = async (...attempts: Job[][]) => {
    let at = 0;
    const restarted: number[] = [];
    const isGreen = await waitForRun(9, repository, {
      api: async (path: string) => {
        const note = /check-runs\/(\d+)\/annotations$/.exec(path);
        if (note) return notes[Number(note[1])] ?? [];
        if (path.includes('/jobs?')) return { jobs: attempts[at] };
        return { status: 'completed', conclusion: attempts[at]!.every((job) => job.conclusion === 'success') ? 'success' : 'failure', run_attempt: restarted.length + 1 };
      },
      watch: async () => undefined,
      restart: async (id: number) => { restarted.push(id); at = Math.min(at + 1, attempts.length - 1); },
      sleep: async () => undefined,
      log: () => undefined,
    });
    return [isGreen, restarted.length];
  };

  it('is started again until it is green, but not for ever', async () => {
    expect(await follow([green])).toEqual([true, 0]);
    expect(await follow([green, lost, gate], [green, lost, gate], [green])).toEqual([true, 2]);
    expect(await follow([green, lost, gate])).toEqual([false, MOST_RESTARTS]);
  });

  it('is not when a job failed by itself or somebody cancelled one', async () => {
    expect(await follow([green, failed, gate])).toEqual([false, 0]);
    expect(await follow([lost, failed, gate])).toEqual([false, 0]);
    expect(await follow([lost, cancelled, gate])).toEqual([false, 0]);
    expect(await follow([green, gate])).toEqual([false, 0]);
    expect(await follow([lost, gate], [failed, gate])).toEqual([false, 1]);
  });
});
