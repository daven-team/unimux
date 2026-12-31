// The Rust tests of one part of the workspace: node scripts/ci-rust-tests.mjs <app|system|rest>   (ci.yml runs the parts side by side)
//
// Each part compiles only what it needs, so three machines answer sooner than one that builds everything and hands it on.
// `rest` is whatever the others do not name: a new crate is tested without a change here. The profile `checks`
// (src-tauri/Cargo.toml) has the rules of the release, and no optimiser for most crates; nextest's profile `ci` runs a failed test again.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { rootPath } from './release-lib.mjs';

/** `system`: the crates whose tests start git, terminals and SSH servers and so take the longest. */
export const NAMED = {
  app: ['unimux-app'],
  system: ['unimux-git', 'unimux-pty', 'unimux-ssh', 'unimux-sftp', 'unimux-files'],
};
export const PARTS = [...Object.keys(NAMED), 'rest'];

export const workspaceCrates = () => [...readFileSync(rootPath('src-tauri', 'Cargo.toml'), 'utf8').matchAll(/^ {2}"crates\/([\w-]+)",$/gm)].map((m) => m[1]);

/** The arguments of cargo that name the crates of a part. */
export function selection(part) {
  if (NAMED[part]) return NAMED[part].flatMap((name) => ['-p', name]);
  if (part !== 'rest') throw new Error(`no such part: ${part} (one of ${PARTS.join(', ')})`);
  return ['--workspace', ...Object.values(NAMED).flat().flatMap((name) => ['--exclude', name])];
}

/** nextest first, then the doc tests, which it does not run (and which only libraries have). */
export function commands(part) {
  const crates = selection(part);
  const tests = ['nextest', 'run', '--cargo-profile', 'checks', '--profile', 'ci', ...crates];
  return part === 'app' ? [tests] : [tests, ['test', '--doc', '--profile', 'checks', ...crates]];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const args of commands(process.argv[2])) {
    console.log(`> cargo ${args.join(' ')}`);
    try { execFileSync('cargo', args, { cwd: rootPath('src-tauri'), stdio: 'inherit' }); } catch (error) { process.exit(error.status ?? 1); }
  }
}
