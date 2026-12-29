import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { AGENT_PROGRAMS, guardEnv, isOurs, realAgent, realCliHomes, safePath, treeOf, watchCliHomes } from '../scripts/cli-guard.mjs';

const windows = process.platform === 'win32';
const HOME_KEY = windows ? 'USERPROFILE' : 'HOME';
const script = (name: string) => (windows ? `${name}.cmd` : name);

let scratch: string;
/** Folders that stand for the ones of the user: outside the scratch folders and the checkout; they need not exist. */
const theirs = windows ? 'C:\\Users\\someone' : '/Users/someone';
const at = (...parts: string[]) => join(theirs, ...parts);
beforeAll(() => { scratch = mkdtempSync(join(tmpdir(), 'unimux-guard-')); });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('guardEnv', () => {
  const guard = (env: Record<string, string | null>, options = {}): Record<string, string> => guardEnv({ [HOME_KEY]: join(scratch, 'home'), PATH: '', ...env }, options);

  it('sends Codex and Claude Code to the scratch home and lets the app find programs in our folders only', () => {
    const env = guard({});
    expect(env.CODEX_HOME).toBe(join(scratch, 'home', '.codex'));
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(scratch, 'home', '.claude'));
    expect(env.MC_CLI_NO_REGISTRY).toBe('1');
    expect(env.MC_CLI_PROBE_PROFILE).toBe('none');
    const roots = env.MC_CLI_ROOTS.split(delimiter);
    expect(roots).toContain(tmpdir());
    expect(roots.some((root) => homedir() === root)).toBe(false);
  });

  it.runIf(windows)('keeps the app mute, whatever else its pages are started with', () => {
    expect(guard({}).WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).toBe('--mute-audio --enable-automation');
    expect(guard({ WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--lang=pl' }).WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).toBe('--lang=pl --mute-audio --enable-automation');
  });

  it('never leaves the real ~/.codex, also when a script takes CODEX_HOME out', () => {
    expect(guard({ CODEX_HOME: null }).CODEX_HOME).toBe(join(scratch, 'home', '.codex'));
    expect(guard({ CODEX_HOME: at('.codex') }).CODEX_HOME).toBe(join(scratch, 'home', '.codex'));
    expect(guard({ CODEX_HOME: join(scratch, 'x') }).CODEX_HOME).toBe(join(scratch, 'x'));
    expect(guard({ CLAUDE_CONFIG_DIR: null })).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(() => guard({ CLAUDE_CONFIG_DIR: at('.claude') })).toThrow(/scratch/);
  });

  it.runIf(process.platform === 'win32')('takes the scratch roots on the second drive', () => {
    const env = guard({ [HOME_KEY]: 'D:\\Projekty\\_tmp-ssh-x-1\\home' });
    expect(env.MC_CLI_ROOTS.split(delimiter)).toContain('D:\\Projekty\\_tmp-ssh-x-1');
    expect(() => guard({ [HOME_KEY]: 'D:\\Projekty\\home' })).toThrow(/scratch home/);
  });

  it('refuses a home that is not a scratch one', () => {
    expect(() => guardEnv({ PATH: '' })).toThrow(/scratch home/);
    expect(() => guard({ [HOME_KEY]: theirs })).toThrow(/scratch home/);
  });

  it('drops what else leads to an installed CLI and keeps the stand-ins', () => {
    const env = guard({ npm_config_prefix: at('npm'), PNPM_HOME: at('pnpm'), UNIMUX_CODEX_PATH: at(script('codex')), UNIMUX_CLAUDE_PATH: join(scratch, script('claude')), KEEP: 'x', GONE: null });
    for (const key of ['npm_config_prefix', 'PNPM_HOME', 'UNIMUX_CODEX_PATH', 'GONE']) expect(env).not.toHaveProperty(key);
    expect(env.UNIMUX_CLAUDE_PATH).toBe(join(scratch, script('claude')));
    expect(env.KEEP).toBe('x');
  });
});

describe('safePath', () => {
  it('keeps our folders and those without an agent CLI', () => {
    const standIns = join(scratch, 'bin');
    mkdirSync(standIns, { recursive: true });
    writeFileSync(join(standIns, script('codex')), '');
    const system = windows ? 'C:\\Windows\\System32' : '/usr/sbin';
    expect(safePath([standIns, system, ''].join(delimiter))).toBe([standIns, system].join(delimiter));
  });

  it('finds no agent CLI of this computer on the PATH of this test', () => {
    const left = (safePath(process.env.PATH ?? '') as string).split(delimiter).filter((dir) => dir && !isOurs(dir));
    const programs = left.flatMap((dir) => { try { return readdirSync(dir); } catch { return []; } }).map((file) => file.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ''));
    expect(programs.filter((name) => (AGENT_PROGRAMS as string[]).includes(name))).toEqual([]);
  });
});

describe('realAgent', () => {
  const ours = (...parts: string[]) => join(scratch, ...parts);

  it('knows an installed CLI by its program', () => {
    expect(realAgent({ name: windows ? 'codex.exe' : 'codex', file: at('bin', windows ? 'codex.exe' : 'codex') })).toBe('codex');
    expect(realAgent({ name: 'claude', file: '' })).toBe('claude');
    expect(realAgent({ name: 'claude', file: ours('claude') })).toBeNull();
    expect(realAgent({ name: windows ? 'git.exe' : 'git', file: at('git') })).toBeNull();
  });

  it('knows one that an interpreter runs, and no stand-in', () => {
    const shell = windows ? 'cmd.exe' : 'sh';
    expect(realAgent({ name: shell, command: `${shell} /c "${at('npm', script('gemini'))}" --version` })).toBe('gemini');
    expect(realAgent({ name: shell, command: `${shell} /c ${ours(script('claude'))} --version` })).toBeNull();
    expect(realAgent({ name: 'node', command: `node "${at('npm', 'node_modules', '@openai', 'codex', 'bin', 'x.js')}"` })).toBe('@openai/codex');
    expect(realAgent({ name: 'node', command: `node "${ours('node_modules', '@openai', 'codex', 'bin', 'x.js')}"` })).toBeNull();
    // A folder with the name of one is no program.
    expect(realAgent({ name: 'node', command: `node "${at('codex', 'build.js')}" --cwd "${at('.claude', 'x')}"` })).toBeNull();
  });

  it('counts a process to the app only when it started after its parent', () => {
    const row = (pid: number, ppid: number, created: bigint) => ({ pid, ppid, created });
    const rows = [row(10, 1, 100n), row(11, 10, 101n), row(12, 11, 102n), row(13, 10, 50n), row(14, 13, 60n)];
    expect(treeOf(rows, [rows[0]]).map((r: { pid: number }) => r.pid)).toEqual([10, 11, 12]);
  });
});

describe('the scripts', () => {
  const dir = fileURLToPath(new URL('../scripts/', import.meta.url));
  const files = readdirSync(dir).filter((file) => file.endsWith('.mjs'));
  const read = (file: string) => readFileSync(join(dir, file), 'utf8');

  it('start the app through the guard', () => {
    // The app itself, not one of its command-line answers (--ipc-routes, --launch-line).
    const starts = files.filter((file) => /\b(spawn|spawnSync|execFile)\(\s*(appBinary\(\)|binary|installedExe|join\(installDir)/.test(read(file)));
    expect(starts).toEqual(expect.arrayContaining(['real-app.mjs', 'tauri-app.mjs', 'verify-update-gate.mjs', 'verify-update-window.mjs']));
    expect(starts.filter((file) => !/\bguardEnv\(/.test(read(file)))).toEqual([]);
  });

  it('let the app start an installed CLI in two checks only, against a mock of the API', () => {
    expect(files.filter((file) => file !== 'cli-guard.mjs' && read(file).includes("realPrograms: ['"))).toEqual(['verify-prompt-queue.mjs', 'verify-status-ui.mjs']);
  });
});

describe('watchCliHomes', () => {
  it('knows the folders of the profile and the ones the environment names', () => {
    const [a, b, c] = [join(scratch, 'a'), join(scratch, 'b'), join(scratch, 'c')];
    expect(realCliHomes({ CODEX_HOME: c, CLAUDE_CONFIG_DIR: join(a, '.claude') }, [a, a, b]))
      .toEqual([join(a, '.claude'), join(a, '.claude.json'), join(a, '.codex'), join(b, '.claude'), join(b, '.claude.json'), join(b, '.codex'), c]);
    expect(realCliHomes()).toEqual(expect.arrayContaining([join(homedir(), '.claude'), join(homedir(), '.codex')]));
  });

  it('says what is new, changed or gone, and nothing when nothing is', () => {
    const codex = join(scratch, 'watched', '.codex');
    mkdirSync(join(codex, 'log'), { recursive: true });
    for (const name of ['keep', 'edit', 'drop']) writeFileSync(join(codex, name), 'x');
    const roots = [codex, join(scratch, 'watched', '.claude.json')];
    const report = watchCliHomes(roots);
    expect(report()).toEqual(roots.map((root) => `The real ${root} did not change.`));
    writeFileSync(join(codex, 'log', 'new'), 'x');
    writeFileSync(join(codex, 'edit'), 'xy');
    rmSync(join(codex, 'drop'));
    writeFileSync(roots[1], '{}');
    const lines = report();
    expect(lines).toEqual([
      expect.stringMatching(/^WARNING: 3 change/), `  gone ${join(codex, 'drop')}`, `  changed ${join(codex, 'edit')}`, `  new ${join(codex, 'log', 'new')}`,
      expect.stringMatching(/^WARNING: 1 change/), `  new ${roots[1]}`, expect.stringContaining('run the script again'),
    ]);
  });
});
