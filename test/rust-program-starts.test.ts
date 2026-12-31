import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A console program that is started without CREATE_NO_WINDOW opens a window when the one who starts it has no console: the
// release build has none, and neither does a test run that is detached. So programs are started through `unimux-exec`
// (`run`, `piped`, `spawn_detached`), in tests through `unimux_exec::quiet`.

const ROOT = 'src-tauri/crates/';

/** The files that may start a program themselves, and why. */
const ALLOWED: Record<string, string> = {
  'unimux-exec/src/lib.rs': 'the runner itself',
  'unimux-exec/src/job.rs': 'its test starts a suspended program, with the flag',
  'unimux-fakeagents/src/acp.rs': 'a fake agent, which needs no unimux crate and has the hidden console of its test',
  'unimux-control/src/win/start.rs': 'a program the user asked for, which shall show its window',
};

/** Programs of macOS and Linux, where a start opens no window. */
const UNIX_PROGRAM = /^\s*"(?:\/|ps"|pgrep"|open"|osascript")/;
const UNIX_FILE = /\/(?:unix|mac_\w+|macos)\.rs$|\/mac\//;

function startsPastTheRunner(source: string): string[] {
  const starts = source.matchAll(/(?<!\w)Command::new\(([^\n]*)/g);
  return [...starts].filter((start) => !UNIX_PROGRAM.test(start[1] ?? '')).map((start) => start[0]);
}

describe('programs started by the Rust side', () => {
  it('show no console window', () => {
    const files = globSync(`${ROOT}**/*.rs`).map((file) => file.replaceAll('\\', '/'));
    expect(files.length).toBeGreaterThan(300);
    const found = files
      .filter((file) => !UNIX_FILE.test(file) && !(file.slice(ROOT.length) in ALLOWED))
      .flatMap((file) => startsPastTheRunner(readFileSync(file, 'utf8')).map((start) => `${file}: ${start}`));
    expect(found).toEqual([]);
  });

  it('are found', () => {
    expect(startsPastTheRunner('let a = std::process::Command::new("git").arg("x");')).toHaveLength(1);
    expect(startsPastTheRunner('Command::new(&path)')).toHaveLength(1);
    expect(startsPastTheRunner('unimux_exec::quiet("git"); Command::new("/bin/sh"); HostCommand::new(1)')).toEqual([]);
  });
});
