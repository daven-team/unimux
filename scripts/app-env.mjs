// Environment for scripts that launch the built app: never the real login folders or tokens of the person running the check.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const LOGIN_ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CODEX_HOME'];

/** Deletes (in place) the login-related variables and the Electron dev variables; returns the same object. */
export function scrubAppEnv(env) {
  for (const key of LOGIN_ENV_KEYS) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  return env;
}

/**
 * A scratch home in `<root>/home` (with AppData\Roaming and AppData\Local: Electron needs both) and the variables that point
 * the app at it, so a launched app never reaches the real ~/.claude, ~/.codex or appData.
 */
export function scratchHome(root) {
  const home = join(root, 'home');
  const roaming = join(home, 'AppData', 'Roaming');
  const local = join(home, 'AppData', 'Local');
  for (const dir of [roaming, local]) mkdirSync(dir, { recursive: true });
  return { home, env: { USERPROFILE: home, HOME: home, APPDATA: roaming, LOCALAPPDATA: local } };
}

/** PATH without the user's folders (no claude, codex or node of the person running the check), under every spelling. */
export function cutPath() {
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const system = process.platform === 'win32'
    ? [join(windows, 'System32'), windows, join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(';')
    : '/usr/bin:/bin:/usr/sbin:/sbin';
  const keys = new Set(['PATH', ...Object.keys(process.env).filter((k) => k.toUpperCase() === 'PATH')]);
  return Object.fromEntries([...keys].map((k) => [k, system]));
}

/**
 * `cutPath`, and unimux does not look for more in the PATH of the registry either: without it the app finds the user's claude
 * and codex, and a Codex that starts writes to the real ~/.codex whatever the home of its process is.
 */
export const noPrograms = () => ({ ...cutPath(), MC_CLI_NO_REGISTRY: '1' });

/** Removes a scratch directory (root or home) after the app has exited (retries while Windows still holds its files). */
export function removeScratch(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (error) { console.error(`scratch dir not removed: ${dir}: ${error.message}`); }
}
