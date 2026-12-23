// Environment for scripts that launch the built app: never the real login folders or tokens of the person running the check.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
 * For a check that starts no program at all: only the system folders are left, not even git or a stand-in. The CLIs of the
 * user are out of reach in every script (cli-guard.mjs).
 */
export const noPrograms = () => ({ ...cutPath(), MC_CLI_NO_REGISTRY: '1' });

/**
 * Claude and Codex as installed programs that do nothing: `--version` answers as theirs, and a cell that starts one has a
 * program that waits. Writes them below `root` and gives the variables that lead the app to them.
 */
export function standInClis(root) {
  const dir = join(root, 'stand-ins');
  const windows = process.platform === 'win32';
  mkdirSync(dir, { recursive: true });
  const standIn = (name, version) => {
    const file = join(dir, windows ? `${name}.cmd` : name);
    writeFileSync(file, windows
      ? `@echo off\r\nif "%~1"=="--version" (echo ${version.replace(/[()]/g, '^$&')}& exit /b 0)\r\nping -n 100000 127.0.0.1 >nul\r\n`
      : `#!/bin/sh\nif [ "$1" = --version ]; then echo '${version}'; exit 0; fi\nsleep 100000\n`, { mode: 0o755 });
    return file;
  };
  return { UNIMUX_CLAUDE_PATH: standIn('claude', '2.1.354 (Claude Code)'), UNIMUX_CODEX_PATH: standIn('codex', 'codex-cli 0.174.0') };
}

/** Removes a scratch directory (root or home) after the app has exited (retries while Windows still holds its files). */
export function removeScratch(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (error) { console.error(`scratch dir not removed: ${dir}: ${error.message}`); }
}
