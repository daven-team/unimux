// The rules scripts/verify-cli-contract.mjs checks the provider CLIs with.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { expectedInHelp, findProviderCli, mentions, parseVersion, providerCliEnv } from '../scripts/cli-contract-lib.mjs';

const { providers } = JSON.parse(readFileSync('src-tauri/crates/unimux-providers/registry.json', 'utf8'));
const row = (id: string) => providers.find((p: { id: string }) => p.id === id);
const finder = (files: string[], env: Record<string, string> = {}, platform = 'win32') =>
  ({ env, platform, home: platform === 'win32' ? 'C:\\u' : '/u', isFile: (file: string) => files.includes(file) });

describe('version rules', () => {
  it('reads versions like the Rust rules', () => {
    expect(parseVersion('semver-first', 'gemini 0.12.3-beta.1 (node v22.3.0)')).toBe('0.12.3-beta.1');
    expect(parseVersion('semver-first', 'v1.2.3')).toBeNull();
    expect(parseVersion('semver-first', '1.2')).toBeNull();
    expect(parseVersion('prefixed-v', 'goose v1.9')).toBe('1.9.0');
    expect(parseVersion('prefixed-v', 'tool v1.2.3 v4.5.6')).toBe('1.2.3');
    expect(parseVersion('prefixed-v', 'v1.2.3a v10.23x dev1.2')).toBeNull();
    expect(parseVersion('prefixed-v', 'no version here')).toBeNull();
    expect(() => parseVersion('other', '1.2.3')).toThrow(/other/);
  });
  it('knows the rule of every provider', () => {
    for (const p of providers) if (!['claude', 'codex'].includes(p.id)) expect(parseVersion(p.versionParse, 'v1.2.3 1.2.3')).toBe('1.2.3');
  });
});

describe('help', () => {
  it('finds whole flags and words only', () => {
    const help = '  -m, --model <name>  the model\n  --resume=[id]\n  login   sign in';
    expect(['--model', '--resume', 'login'].map((t) => mentions(help, t))).toEqual([true, true, true]);
    expect(['--mode', '--res', 'log', 'model-x'].map((t) => mentions(help, t))).toEqual([false, false, false, false]);
    expect(mentions('--model-provider', '--model')).toBe(false);
  });
  it('expects the flags of the CLI line, and warns about the commands beside it', () => {
    expect(expectedInHelp(row('grok'))).toEqual({ flags: ['--no-auto-update'], hints: ['update', 'login', 'agent'] });
    expect(expectedInHelp(row('opencode')).flags).toEqual(['--model']);
    expect(expectedInHelp(row('opencode')).hints).toEqual(expect.arrayContaining(['--session', 'auth', 'acp']));
    expect(expectedInHelp(row('antigravity')).flags).toEqual([]);
    expect(expectedInHelp({ ...row('gemini'), autoUpdateOff: { env: [], args: ['-c', 'x=false', '--quiet'] } }).flags).toEqual(['--model', '-c', '--quiet']);
  });
});

describe('finding the CLI', () => {
  it('takes the override, then PATH, then the fixed folders', () => {
    const env = { UNIMUX_GEMINI_PATH: 'D:\\x\\gemini.cmd', PATH: 'C:\\a;C:\\b' };
    expect(findProviderCli(row('gemini'), finder(['D:\\x\\gemini.cmd', 'C:\\b\\gemini.cmd'], env))).toEqual({ file: 'D:\\x\\gemini.cmd' });
    expect(findProviderCli(row('gemini'), finder(['C:\\b\\gemini.cmd'], env))).toEqual({ missingOverride: 'D:\\x\\gemini.cmd' });
    expect(findProviderCli(row('gemini'), finder(['C:\\b\\gemini.cmd'], { Path: env.PATH }))).toEqual({ file: 'C:\\b\\gemini.cmd' });
    expect(findProviderCli(row('cursor'), finder(['C:\\l\\cursor-agent\\cursor-agent.cmd'], { LOCALAPPDATA: 'C:\\l' }))).toEqual({ file: 'C:\\l\\cursor-agent\\cursor-agent.cmd' });
    expect(findProviderCli(row('cursor'), finder(['/u/.local/bin/cursor-agent'], {}, 'darwin'))).toEqual({ file: '/u/.local/bin/cursor-agent' });
    expect(findProviderCli(row('qwen'), finder([], { PATH: '/bin' }, 'darwin'))).toBeNull();
  });
  it('never takes a trap', () => {
    expect(findProviderCli(row('antigravity'), finder(['C:\\a\\antigravity.exe'], { PATH: 'C:\\a' }))).toBeNull();
    expect(findProviderCli(row('cursor'), finder(['C:\\a\\cursor.cmd'], { UNIMUX_CURSOR_PATH: 'C:\\a\\cursor.cmd' }))).toEqual({ trap: 'C:\\a\\cursor.cmd' });
  });
});

describe('the environment of a check', () => {
  it('points every home at the scratch folder and passes no keys', () => {
    const base = { Path: 'p', UserProfile: 'real', GEMINI_API_KEY: 'k', XAI_API_KEY: 'k', XDG_CONFIG_HOME: 'real', CLAUDECODE: '1', GROK_HOME: 'real', OPENCODE_CONFIG: 'real' };
    const env = providerCliEnv(row('opencode'), providers, base, { USERPROFILE: 's', HOME: 's' });
    expect(env).toMatchObject({ Path: 'p', USERPROFILE: 's', HOME: 's', OPENCODE_DISABLE_AUTOUPDATE: '1' });
    expect(Object.values(env)).not.toContain('real');
    expect(Object.values(env)).not.toContain('k');
    expect(env).not.toHaveProperty('CLAUDECODE');
  });
});
