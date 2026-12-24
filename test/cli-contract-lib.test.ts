// The rules scripts/verify-cli-contract.mjs checks the provider CLIs with.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { accountHomes, acpAnswer, agentProgram, arity, arityOfMissingValue, expectedInHelp, findProviderCli, mentions, openCodeForm, parseVersion, providerCliEnv, schemaDiff, schemaVersion, usedCodexMethods } from '../scripts/cli-contract-lib.mjs';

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
    expect(['1.19.6\n', 'opencode v2.6.7\n', 'none'].map((text) => parseVersion(row('opencode').versionParse, text))).toEqual(['1.19.6', '2.6.7', null]);
    expect(() => parseVersion('other', '1.2.3')).toThrow(/other/);
  });
  it('knows the rule of every provider', () => {
    for (const p of providers) if (!['claude', 'codex'].includes(p.id)) expect(parseVersion(p.versionParse, 'v1.2.3 1.2.3')).toBe('1.2.3');
  });
});

describe('the endpoint of an OpenCode cell', () => {
  it('has the form of the installed release line', () => {
    const fixture = JSON.parse(readFileSync('test/fixtures/opencode-endpoint.json', 'utf8'));
    expect(openCodeForm(fixture, '1.19.6')).toBe(fixture.v1);
    for (const version of ['2.6.7', null]) expect(openCodeForm(fixture, version).args).toEqual(['--standalone']);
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
    expect(expectedInHelp(row('opencode')).flags).toEqual([]);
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
  it('gives every CLI the scratch folders of Claude Code and Codex', () => {
    const homes = accountHomes(providers, '/s');
    expect(homes).toMatchObject({ CLAUDE_CONFIG_DIR: '/s/.claude', CODEX_HOME: '/s/.codex' });
    for (const p of providers) {
      const env = providerCliEnv(p, providers, { CODEX_HOME: 'real', Claude_Config_Dir: 'real' }, homes);
      expect(env, p.id).toMatchObject(homes);
      expect(Object.values(env), p.id).not.toContain('real');
    }
  });
});

describe('arity', () => {
  it('reads the option column of a help', () => {
    const help = '  -p, --print            Print and exit\n  --mcp-config <configs...>  Load servers\n  -r, --resume [value]   Resume\n      --model <MODEL>\n  --mcp-config-x';
    expect(['--print', '--mcp-config', '--resume', '--model', '--mcp'].map((flag) => arity(help, flag))).toEqual(['none', 'many', 'one', 'one', null]);
  });
  it('reads a flag the help leaves out from what commander says about its missing value', () => {
    expect(arityOfMissingValue("error: option '--permission-prompt-tool <tool>' argument missing", '--permission-prompt-tool')).toBe('one');
    expect(arityOfMissingValue("error: option '-x, --dirs <dirs...>' argument missing", '--dirs')).toBe('many');
    expect(arityOfMissingValue("error: unknown option '--permission-prompt-tool'", '--permission-prompt-tool')).toBeNull();
  });
});

describe('Agent mode', () => {
  it('finds the program that speaks it', () => {
    const at = (files: string[], platform = 'win32') => ({ platform, isFile: (file: string) => files.includes(file), realPath: (file: string) => file.replace('/bin/', '/tool/') });
    expect(agentProgram(row('gemini'), 'C:\\a\\gemini.cmd', at([]))).toBe('C:\\a\\gemini.cmd');
    expect(agentProgram(row('mistral'), 'C:\\a\\vibe.exe', at(['C:\\a\\vibe-acp.exe']))).toBe('C:\\a\\vibe-acp.exe');
    expect(agentProgram(row('mistral'), '/u/bin/vibe', at(['/u/tool/vibe-acp'], 'darwin'))).toBe('/u/tool/vibe-acp');
    expect(agentProgram(row('mistral'), 'C:\\a\\vibe.exe', at([]))).toBeNull();
  });
  it('takes the recorded handshakes and refuses another protocol version', () => {
    for (const id of ['cline', 'copilot', 'gemini', 'opencode', 'qwen']) {
      const lines = readFileSync(`test/fixtures/acp/${id}/initialize.jsonl`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(acpAnswer(lines.find((line) => line.dir === 'recv' && line.msg?.id === 1).msg).ok, id).toMatch(/^protocol 1, auth methods: \w/);
    }
    expect(acpAnswer({ result: { protocolVersion: 1 } }).ok).toBe('protocol 1, auth methods: none');
    expect(acpAnswer({ result: { protocolVersion: 2 } }).problem).toContain('version 2');
    expect(acpAnswer({ error: { code: -32601 } }).problem).toContain('-32601');
  });
});

describe('the Codex app-server schema', () => {
  const dir = 'test/fixtures/codex-app-server-schema';
  const load = (version: string) => Object.fromEntries(readdirSync(`${dir}/${version}`).map((name) => [name, JSON.parse(readFileSync(`${dir}/${version}/${name}`, 'utf8'))]));
  const codex = (name: string) => readFileSync(`src-tauri/crates/unimux-chat/src/codex/${name}.rs`, 'utf8');
  const used = usedCodexMethods(codex('map'), codex('approval'));

  it('reads the methods unimux uses, and finds all of them in the committed schema', () => {
    expect(used).toEqual(expect.arrayContaining(['initialize', 'turn/start', 'item/commandExecution/requestApproval', 'mcpServer/elicitation/request']));
    const ours = load(schemaVersion(readdirSync(dir), 'none'));
    expect(schemaDiff(ours, ours, used)).toEqual({ removed: [], added: [], gone: [] });
    expect(() => usedCodexMethods('', '')).toThrow(/USED_METHODS/);
  });
  it('compares with the installed version, else with the newest', () => {
    expect(schemaVersion(['0.99.0', '0.174.0'], '0.99.0')).toBe('0.99.0');
    expect(schemaVersion(['0.99.0', '0.174.0'], '0.180.0')).toBe('0.174.0');
  });
  it('tells removed methods from new fields', () => {
    const request = (method: string) => ({ title: `${method}Request`, properties: { method: { enum: [method] } } });
    const file = (methods: string[], params: object) => ({ 'ClientRequest.json': { title: 'ClientRequest', oneOf: methods.map(request), definitions: { TurnParams: params } } });
    const ours = file(['turn/start', 'old'], { properties: { input: { enum: ['a'] }, model: {} }, required: ['input'] });
    const theirs = file(['new'], { properties: { input: { enum: ['a', 'b'] }, model: {}, title: { type: 'string' } }, required: ['input', 'model'] });
    expect(schemaDiff(ours, theirs, ['turn/start'])).toEqual({
      removed: ['turn/start'],
      added: ['method new', 'TurnParams.input = b', 'TurnParams.model (required)', 'TurnParams.title'],
      gone: ['method old', 'TurnParams.model'],
    });
    expect(schemaDiff(ours, {}, ['turn/start'])).toMatchObject({ removed: ['turn/start'], gone: expect.arrayContaining(['file ClientRequest.json']) });
  });
});
