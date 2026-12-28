// Release check of the command-line contract unimux relies on (run before a release, next to verify-mcp-cli.mjs). It reads
// `claude --help` and `codex --help` of the installed CLIs and fails when a flag unimux passes disappeared or changed its
// arity: a flag that became variadic swallows the prompt after it (1.1.3: `--mcp-config <configs...>` took the task for a
// config file). Then it asks Codex how it understands the very -c overrides a Codex cell gets (`codex mcp get unimux --json`).
// Every CLI runs with a scratch home, CLAUDE_CONFIG_DIR and CODEX_HOME and without the user's keys, and no model is called. The
// real ~/.claude and ~/.codex are compared by name and time before and after, and a change there is reported.
// The line comes from the app under test: the Tauri check build (`unimux --launch-line`, P4; npm run build:check).
// 1.3.0: every other registry provider installed here (PATH, its fixed folders or UNIMUX_<ID>_PATH; nothing is ever installed)
// has to print a version the registry's rule reads and a --help that names the options unimux passes; OpenCode also has to
// take an endpoint from OPENCODE_CONFIG_CONTENT. Agent mode: the flags of `claude -p`, the schema of `codex app-server` against
// test/fixtures/codex-app-server-schema (a method unimux uses is gone: failure, any other difference: warning), and an ACP
// `initialize` with every provider that speaks it (no session, no sign-in).
// A release gate (scripts/release.mjs).
// Usage: node scripts/verify-cli-contract.mjs   (a CLI that is not installed is skipped with a note)
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { APP_TARGET, BlockedError, ROOT, appBinary } from './real-app.mjs';
import { removeScratch, scratchHome, scrubAppEnv } from './app-env.mjs';
import {
  accountHomes, acpAnswer, agentProgram, arity, arityOfMissingValue, expectedInHelp, findProviderCli, mentions, openCodeForm, parseVersion, providerCliEnv, schemaDiff,
  schemaVersion, usedCodexMethods,
} from './cli-contract-lib.mjs';
import { isOurs, watchCliHomes } from './cli-guard.mjs';
import { spawnRecorded } from './spike-lib.mjs';
import { killTree } from './tauri-app.mjs';

const root = mkdtempSync(join(tmpdir(), 'unimux-cli-contract-'));
const failures = [];
const warnings = [];
const report = [];
const homesChanged = watchCliHomes();

const readJson = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));
const { providers } = readJson(ROOT, 'src-tauri', 'crates', 'unimux-providers', 'registry.json');
const provider = (id) => providers.find((d) => d.id === id);
const { home, env: homeEnv } = scratchHome(root);
const accounts = Object.fromEntries(Object.entries(accountHomes(providers, home)).map(([key, dir]) => [key, resolve(dir)]));
for (const dir of Object.values(accounts)) mkdirSync(dir);
Object.assign(homeEnv, accounts, process.platform === 'win32' ? { HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2) } : {});
const cwd = join(root, 'empty');
mkdirSync(cwd);
const cliEnv = (d) => providerCliEnv(d, providers, scrubAppEnv({ ...process.env }), homeEnv);
/** The last look before a process starts: no CLI without scratch folders for Claude Code and Codex, whoever starts them. */
function guarded(env) {
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) if (!env[key] || !isOurs(env[key])) throw new Error(`${key} of a CLI is not a scratch folder`);
  return env;
}

/** `ask(flag)`: for a flag that is not in the help, what the CLI says when it comes last and without its value. */
async function expectFlags(cli, help, expected, ask) {
  for (const [flag, want] of Object.entries(expected)) {
    let got = arity(help, flag);
    if (got === null && ask && want !== 'none') {
      const output = await ask(flag);
      got = arityOfMissingValue(output, flag);
      if (got === null && !/unknown option/i.test(output)) {
        warnings.push(`${cli}: ${flag} is not in --help and what it takes could not be read: ${output.trim().slice(0, 300)}`);
        continue;
      }
    }
    if (got === null) failures.push(`${cli}: ${flag} is gone (unimux passes it)`);
    else if (got !== want) failures.push(`${cli}: ${flag} takes ${got} value(s) now, unimux expects ${want}`);
    else report.push(`${cli} ${flag}: ${got}`);
  }
}

/**
 * The launch line of a cell as the app under test builds it: the Tauri check build answers `--launch-line` (P4 ports the
 * builder; until then it says MC_NOT_YET and this check is blocked by P4).
 */
function launchLine(profile, opts) {
  let out;
  try {
    out = execFileSync(appBinary(), ['--launch-line', JSON.stringify({ profile, opts })], { encoding: 'utf8', env: guarded(cliEnv(provider('codex'))), windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) { out = String(error.stdout ?? ''); }
  let answer;
  try { answer = JSON.parse(out.trim().split(/\r?\n/).at(-1)); } catch { failures.push(`--launch-line did not answer JSON: ${out.slice(0, 300)}`); return null; }
  if (answer.error === 'MC_NOT_YET') {
    new BlockedError(answer.owner ?? 'P4', 'launch-line');
    failures.push(`codex: the launch line of the ${APP_TARGET} build is not available yet (${answer.owner ?? 'P4'})`);
    return null;
  }
  if (typeof answer.line !== 'string') { failures.push(`--launch-line: ${out.slice(0, 300)}`); return null; }
  return answer.line;
}

/** Runs a CLI by its full path in the empty folder; one that does not end in time is killed with what it started. */
function runCli(file, args, env) {
  const shell = process.platform === 'win32';
  return new Promise((done) => {
    let timedOut = false;
    const child = execFile(shell ? `"${file}"` : file, args, { cwd, env: guarded(env), shell, windowsHide: true, maxBuffer: 8 << 20 }, (error, stdout, stderr) => {
      clearTimeout(timer);
      done({ ok: !error, how: timedOut ? 'did not end in 60 s' : `ended with ${error?.code ?? 0}`, stdout, stderr });
    });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, 60000);
    child.stdin?.end();
  });
}
// Any error means "not a file", like the app's detector: statSync throws EACCES for the app execution aliases of Windows.
const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
/** The installed CLI of a provider, null when there is none to check. */
function locate(d) {
  const found = findProviderCli(d, { env: process.env, platform: process.platform, home: homedir(), isFile });
  if (!found) report.push(`${d.id}: skipped: not installed`);
  else if (!found.file) failures.push(`${d.id}: its UNIMUX_*_PATH ${found.trap ? `is not ${d.displayName}: ${found.trap}` : `names no file: ${found.missingOverride}`}`);
  return found?.file ?? null;
}
const said = ({ how, stdout, stderr }) => `${how}: ${(stdout + stderr).trim().slice(0, 300)}`;

/**
 * An endpoint cell runs OpenCode with the endpoint in OPENCODE_CONFIG_CONTENT and a private server (unimux-providers custom.rs);
 * OpenCode 1 has a config of its own and always a private server.
 * `opencode models` lists the endpoint's model only when OpenCode read that config; it asks no model anything.
 */
async function checkOpenCodeConfig(file, env, version) {
  const fixture = readJson(ROOT, 'test', 'fixtures', 'opencode-endpoint.json');
  const { endpoint } = fixture;
  const { args, config } = openCodeForm(fixture, version);
  const keys = Object.fromEntries(endpoint.secretEnv.map((name) => [name, 'contract-check']));
  const models = await runCli(file, ['models', ...args], { ...env, ...keys, OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_CONFIG_CONTENT: JSON.stringify(config) });
  if (models.ok && models.stdout.split(/\r?\n/).some((line) => line.trim() === config.model)) report.push('opencode OPENCODE_CONFIG_CONTENT: ok');
  else failures.push(`opencode: the endpoint in OPENCODE_CONFIG_CONTENT is not in \`opencode models ${args.join(' ')}\` (${said(models)})`);
}

/** The first message of a connection, as acp/client.rs sends it. */
const HELLO = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
    clientInfo: { name: 'unimux', title: 'unimux', version: readJson(ROOT, 'package.json').version },
  },
};
const HANDSHAKE_MS = 10_000;
const NO_RECORDER = { resetClock() {}, send() {}, recv() {}, raw() {}, note() {} };

/** Starts the agent the way Agent mode does, says hello and ends it. */
async function checkHandshake(d, file, env) {
  const program = agentProgram(d, file, { platform: process.platform, isFile, realPath: (path) => { try { return realpathSync(path); } catch { return path; } } });
  if (!program) { failures.push(`${d.id}: ${d.agentBinary}, its program for Agent mode, is not next to ${file}`); return; }
  const args = d.agent.argv.map((arg) => arg.replaceAll('{cwd}', cwd).replaceAll('{accountHome}', env[d.accountHomeEnv] ?? ''));
  let agent;
  try {
    agent = spawnRecorded(program, args, { cwd, env: guarded(env), recorder: NO_RECORDER });
    agent.write(HELLO);
    const { ok, problem } = acpAnswer(await agent.waitFor((message) => message.id === HELLO.id && !message.method, HANDSHAKE_MS));
    if (ok) report.push(`${d.id} initialize: ${ok}`);
    else failures.push(`${d.id}: ${problem}`);
  } catch (error) {
    failures.push(`${d.id}: initialize: ${error.message.trim().slice(0, 600)}`);
  } finally {
    agent?.closeStdin();
    agent?.kill();
    if (agent) await Promise.race([agent.exited, new Promise((done) => setTimeout(done, 5000).unref())]);
  }
}

/** The protocol of `codex app-server` against the committed schema. */
async function checkAppServer(file, env, version) {
  const help = await runCli(file, ['app-server', '--help'], env);
  if (!help.ok || !mentions(help.stdout, 'generate-json-schema')) { failures.push(`codex: app-server --help ${said(help)}`); return; }
  const out = join(root, 'schema');
  const made = await runCli(file, ['app-server', 'generate-json-schema', '--out', out], env);
  if (!made.ok || !existsSync(out)) { failures.push(`codex: app-server generate-json-schema ${said(made)}`); return; }
  const dir = join(ROOT, 'test', 'fixtures', 'codex-app-server-schema');
  const committed = schemaVersion(readdirSync(dir), version);
  const names = readdirSync(join(dir, committed));
  const load = (from) => Object.fromEntries(names.filter((name) => existsSync(join(from, name))).map((name) => [name, readJson(from, name)]));
  const source = (name) => readFileSync(join(ROOT, 'src-tauri', 'crates', 'unimux-chat', 'src', 'codex', name), 'utf8');
  const { removed, added, gone } = schemaDiff(load(join(dir, committed)), load(out), usedCodexMethods(source('map.rs'), source('approval.rs')));
  for (const method of removed) failures.push(`codex app-server: ${method} is gone (unimux uses it)`);
  for (const [what, list] of [['new', added], ['gone', gone]]) {
    if (list.length) warnings.push(`codex app-server ${version}: ${list.length} ${what} since ${committed}: ${list.slice(0, 20).join(', ')}${list.length > 20 ? ', ...' : ''}`);
  }
  report.push(`codex app-server schema ${version} against ${committed}: ${removed.length ? 'failed' : 'ok'}`);
}

/** One provider beyond Claude and Codex: its version, its help and its handshake. */
async function checkProvider(d) {
  const file = locate(d);
  if (!file) return;
  const env = cliEnv(d);
  const before = failures.length;
  const printed = await runCli(file, d.versionArgs, env);
  const version = parseVersion(d.versionParse, printed.stdout);
  if (!printed.ok) failures.push(`${d.id}: ${d.versionArgs.join(' ')} ${said(printed)}`);
  else if (!version) failures.push(`${d.id}: no version (${d.versionParse}) in the output of ${d.versionArgs.join(' ')}: ${said(printed)}`);
  const help = await runCli(file, ['--help'], env);
  if (!help.ok) failures.push(`${d.id}: --help ${said(help)}`);
  else {
    const text = help.stdout + help.stderr;
    const { flags, hints } = expectedInHelp(d);
    for (const flag of flags) if (!mentions(text, flag)) failures.push(`${d.id}: ${flag} is not in --help (unimux passes it)`);
    for (const hint of hints) if (!mentions(text, hint)) warnings.push(`${d.id}: "${hint}" is not in --help (registry.json uses it)`);
  }
  if (d.id === 'opencode') await checkOpenCodeConfig(file, env, version);
  if (d.agent?.transport === 'acp') await checkHandshake(d, file, env);
  report.push(`${d.id} ${version ?? '?'}: ${failures.length === before ? 'ok' : 'failed'} (${file})`);
}

try {
  const out = join(root, 'profiles.mjs');
  await build({ stdin: { contents: "export { MCP_TOOL_TIMEOUT_SEC } from './src/shared/profiles';", resolveDir: resolve('.'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
  const { MCP_TOOL_TIMEOUT_SEC } = await import(pathToFileURL(out).href);

  const claudeEnv = { ...cliEnv(provider('claude')), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const claudeFile = locate(provider('claude'));
  const claude = claudeFile && await runCli(claudeFile, ['--help'], claudeEnv);
  if (claude && !claude.ok) failures.push(`claude: --help ${said(claude)}`);
  else if (claude) {
    report.push(`claude ${(await runCli(claudeFile, ['--version'], claudeEnv)).stdout.trim()}`);
    // --mcp-config is variadic since 2.1.3xx; unimux puts the prompt first because of it (profiles.ts).
    await expectFlags('claude', claude.stdout, { '--session-id': 'one', '--resume': 'one', '--settings': 'one', '--mcp-config': 'many', '--append-system-prompt': 'one', '--model': 'one' });
    // Agent mode (claude/session.rs). The help leaves some of these out; without its value a flag ends the CLI before it starts.
    await expectFlags('claude -p', claude.stdout, {
      '--print': 'none', '--input-format': 'one', '--output-format': 'one', '--verbose': 'none', '--include-partial-messages': 'none',
      '--permission-prompt-tool': 'one', '--permission-mode': 'one', '--fork-session': 'none', '--strict-mcp-config': 'none',
      '--append-system-prompt-file': 'one', '--settings': 'one', '--add-dir': 'many', '--agents': 'one',
    }, async (flag) => { const { stdout, stderr } = await runCli(claudeFile, ['-p', flag], claudeEnv); return stdout + stderr; });
  }

  const codexEnv = { ...cliEnv(provider('codex')), UNIMUX_MCP_TOKEN: 'contract-check' };
  const codexFile = locate(provider('codex'));
  const codex = codexFile && await runCli(codexFile, ['--help'], codexEnv);
  if (codex && !codex.ok) failures.push(`codex: --help ${said(codex)}`);
  else if (codex) {
    const printed = (await runCli(codexFile, ['--version'], codexEnv)).stdout.trim();
    report.push(printed);
    await expectFlags('codex', codex.stdout, { '--config': 'one', '--model': 'one' });
    if (!/^\s*-c, --config/m.test(codex.stdout)) failures.push('codex: -c is no longer the short form of --config');
    const resumeHelp = await runCli(codexFile, ['resume', '--help'], codexEnv);
    if (!resumeHelp.ok || !/\[SESSION_ID\]/.test(resumeHelp.stdout)) failures.push('codex: `codex resume [SESSION_ID]` changed or is gone');
    else report.push('codex resume [SESSION_ID]: ok');
    if (resumeHelp.ok && !/^\s*-c, --config/m.test(resumeHelp.stdout)) failures.push('codex resume: no -c, --config any more');

    // The overrides exactly as a Codex cell gets them (bash quoting, split back into arguments).
    const url = 'http://127.0.0.1:65000/mcp';
    const line = launchLine({ id: 'codex', name: 'Codex', cli: 'codex', args: '' }, { mode: 'new', shell: 'bash', mcp: { url, tokenEnv: 'UNIMUX_MCP_TOKEN' } });
    const words = line === null ? [] : [...line.matchAll(/'((?:[^']|'"'"')*)'|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/'"'"'/g, "'") : m[2])).slice(1);
    const overrides = [];
    for (let i = 0; i < words.length; i++) if (words[i] === '-c' && words[i + 1]?.startsWith('mcp_servers.')) overrides.push('-c', words[++i]);
    const get = line === null ? null : await runCli(codexFile, [...overrides, 'mcp', 'get', 'unimux', '--json'], codexEnv);
    let server;
    if (get) try { server = JSON.parse(get.stdout.slice(get.stdout.indexOf('{'))); } catch { failures.push(`codex mcp get unimux --json did not answer JSON: ${(get.stdout + get.stderr).trim().slice(0, 300)}`); }
    if (server) {
      const text = JSON.stringify(server);
      if (!text.includes(url)) failures.push(`codex mcp get: url not taken from -c (${text.slice(0, 300)})`);
      if (!text.includes('UNIMUX_MCP_TOKEN')) failures.push(`codex mcp get: bearer_token_env_var not taken from -c (${text.slice(0, 300)})`);
      if (!new RegExp(`"tool_timeout_sec":\\s*${MCP_TOOL_TIMEOUT_SEC}(\\.0)?\\b`).test(text)) warnings.push(`codex mcp get: tool_timeout_sec ${MCP_TOOL_TIMEOUT_SEC} not shown (${text.slice(0, 300)})`);
      report.push(`codex mcp get unimux --json: ${text.slice(0, 200)}`);
    }
    await checkAppServer(codexFile, codexEnv, parseVersion('semver-first', printed) ?? 'of an unknown version');
  }

  for (const d of providers) if (d.id !== 'claude' && d.id !== 'codex') await checkProvider(d);
} catch (error) {
  failures.push(String(error?.stack ?? error));
} finally {
  removeScratch(root);
}
console.log(report.join('\n'));
for (const line of homesChanged()) console.log(line);
for (const warning of warnings) console.warn(`WARNING: ${warning}`);
if (failures.length) {
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  process.exitCode = 1;
} else console.log('CLI contract check passed.');
