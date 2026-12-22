// The fake provider CLIs for real-app scripts (src-tauri/crates/unimux-fakeagents): Agent mode runs them in place of the
// installed ones when MC_FAKE_PROVIDERS names their folder, so no script needs an account.
//
//   import { fakeProvidersDir } from './fake-providers.mjs';
//   await launchApp({ extraEnv: { MC_FEATURES: 'agentMode=on', MC_FAKE_PROVIDERS: await fakeProvidersDir() } });
//
// Only missing binaries start a build: after a change in the crate, delete them or run the cargo command below.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const TARGET = 'src-tauri/target/check';

/** The fakes that are not built, one per file in the crate's `src/bin`. */
function missing(dir) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  return readdirSync(join(root, 'src-tauri/crates/unimux-fakeagents/src/bin'))
    .filter((file) => file.endsWith('.rs'))
    .map((file) => file.slice(0, -'.rs'.length) + suffix)
    .filter((name) => !existsSync(join(dir, name)));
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

/** The folder with every fake provider CLI, built when one is missing. */
export async function fakeProvidersDir() {
  const dir = join(root, TARGET, 'release');
  if (missing(dir).length) await build();
  const left = missing(dir);
  if (left.length) throw new Error(`cargo built no ${left.join(', ')} in ${dir}`);
  return dir;
}
