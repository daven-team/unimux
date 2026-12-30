// The step before a macOS bundle is packed (`beforeBundleCommand` in tauri.macos.conf.json): gives `unimux-voice` an ad-hoc
// signature. The bundler signs the app's program first, and codesign refuses that while another program beside it has no
// signature. The linker signs programs for Apple Silicon by itself, but not those for Intel. The bundler signs this one again
// with the rest of the app.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where the build that is packed now left the program: with `--target` below the name of the target, else beside it. */
export function helperPlaces(root, env) {
  const target = env.CARGO_TARGET_DIR ? resolve(root, env.CARGO_TARGET_DIR) : join(root, 'src-tauri', 'target');
  const profile = env.TAURI_ENV_DEBUG === 'true' ? 'debug' : 'release';
  const triple = env.TAURI_ENV_TARGET_TRIPLE;
  return [...(triple ? [join(target, triple, profile)] : []), join(target, profile)].map((dir) => join(dir, 'unimux-voice'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = helperPlaces(resolve(import.meta.dirname, '..'), process.env).filter((file) => existsSync(file));
  if (process.platform !== 'darwin') console.log('sign-mac-helper: macOS only');
  // A build without `--features voice-engine` has none; `npm run check:bundle` tells when a release misses it.
  else if (!found.length) console.log('sign-mac-helper: no unimux-voice in this build');
  else for (const file of found) {
    const { status } = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', file], { stdio: 'inherit' });
    if (status !== 0) process.exit(1);
    console.log(`sign-mac-helper: signed ${file}`);
  }
}
