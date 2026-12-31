// The fake provider CLIs for real-app scripts (src-tauri/crates/unimux-fakeagents): Agent mode runs them in place of the
// installed ones when MC_FAKE_PROVIDERS names their folder, so no script needs an account.
//
//   import { fakeProvidersDir } from './fake-providers.mjs';
//   await launchApp({ extraEnv: { MC_FAKE_PROVIDERS: await fakeProvidersDir() } });
//
// Missing binaries and ones older than the crate start a build. With MC_APP_BINARY those beside that build are used.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const TARGET = 'src-tauri/target/check';

const CRATE = join(root, 'src-tauri/crates/unimux-fakeagents');

/** When a source or a scenario of the crate changed last. */
const changedAt = () => Math.max(...['src', 'scenarios'].flatMap((part) => readdirSync(join(CRATE, part), { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile()).map((entry) => statSync(join(entry.parentPath, entry.name)).mtimeMs));

/** The fakes that are not built since `from`, one per file in the crate's `src/bin`. */
function missing(dir, from = 0) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  return readdirSync(join(CRATE, 'src/bin'))
    .filter((file) => file.endsWith('.rs'))
    .map((file) => file.slice(0, -'.rs'.length) + suffix)
    .filter((name) => !existsSync(join(dir, name)) || statSync(join(dir, name)).mtimeMs < from);
}

/** `npm run cargo -- build ...`, with its output on stderr: callers print results on stdout. */
function build() {
  const args = ['build', '-p', 'unimux-fakeagents', '--release', '--manifest-path', 'src-tauri/Cargo.toml', '--target-dir', TARGET];
  const child = spawn(process.execPath, ['scripts/msvc-run.mjs', 'cargo', ...args], { cwd: root, stdio: ['ignore', 2, 2] });
  return new Promise((done, fail) => {
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`the fake providers did not build (cargo exit code ${code})`))));
  });
}

/** The folder with every fake provider CLI, built when one is missing or old. */
export async function fakeProvidersDir() {
  const beside = process.env.MC_APP_BINARY && dirname(resolve(process.env.MC_APP_BINARY));
  if (beside && !missing(beside).length) return beside;
  const dir = join(root, TARGET, 'release');
  // Cargo leaves a binary alone that a change does not concern, so one that is older after the build is right.
  if (missing(dir, changedAt()).length) await build();
  const left = missing(dir);
  if (left.length) throw new Error(`cargo built no ${left.join(', ')} in ${dir}`);
  return dir;
}
