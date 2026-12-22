// Release check of the command-line contract unimux relies on (run before a release, next to verify-mcp-cli.mjs). It reads
// `claude --help` and `codex --help` of the installed CLIs and fails when a flag unimux passes disappeared or changed its
// arity: a flag that became variadic swallows the prompt after it (1.1.3: `--mcp-config <configs...>` took the task for a
// config file). Then it asks Codex how it understands the very -c overrides a Codex cell gets (`codex mcp get unimux --json`).
// Scratch CLAUDE_CONFIG_DIR and CODEX_HOME: nothing reads or writes the user's ~/.claude or ~/.codex, no model is called.
// The line comes from the app under test: the Tauri check build (`unimux --launch-line`, P4; npm run build:check).
// 1.3.0: every other registry provider installed here (PATH, its fixed folders or UNIMUX_<ID>_PATH; nothing is ever installed)
// has to print a version the registry's rule reads and a --help that names the options unimux passes; OpenCode also has to
// take an endpoint from OPENCODE_CONFIG_CONTENT. They run with a scratch home and without the user's keys.
// A release gate (scripts/release.mjs).
// Usage: node scripts/verify-cli-contract.mjs   (a CLI that is not installed is skipped with a note)
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { APP_TARGET, BlockedError, ROOT, appBinary } from './real-app.mjs';
import { removeScratch, scratchHome } from './app-env.mjs';
import { expectedInHelp, findProviderCli, mentions, parseVersion, providerCliEnv } from './cli-contract-lib.mjs';
import { killTree } from './tauri-app.mjs';

const root = mkdtempSync(join(tmpdir(), 'unimux-cli-contract-'));
const run = (file, args, env) => new Promise((done) => {
  const child = execFile(file, args, { timeout: 60000, windowsHide: true, maxBuffer: 8 << 20, shell: process.platform === 'win32', env: { ...process.env, ...env } },
    (error, stdout, stderr) => done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }));
  child.stdin?.end();
});
const failures = [];
const warnings = [];
const report = [];

/**
 * The arity a help text gives a flag: 'none' (a switch), 'one' (<value> or [value]) or 'many' (<values...>); null when absent.
 * Matches the option column of commander (claude) and clap (codex) help output, with or without a short alias.
 */
function arity(help, flag) {
  const line = help.split(/\r?\n/).find((l) => new RegExp(`^\\s{0,6}(?:-\\w,\\s*)?${flag.replace(/[-]/g, '\\-')}(?:[\\s,=]|$)`).test(l));
  if (!line) return null;
  const rest = line.slice(line.indexOf(flag) + flag.length).trim().split(/\s{2,}/)[0];
  if (/^[<[][^>\]]*\.\.\.[>\]]/.test(rest)) return 'many';
  if (/^[<[]/.test(rest)) return 'one';
  return 'none';
}
function expectFlags(cli, help, expected) {
  for (const [flag, want] of Object.entries(expected)) {
    const got = arity(help, flag);
    if (got === null) failures.push(`${cli}: ${flag} is gone from --help (unimux passes it)`);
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
    out = execFileSync(appBinary(), ['--launch-line', JSON.stringify({ profile, opts })], { encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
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

/** Runs a provider CLI by its full path in an empty folder; one that does not end in time is killed with what it started. */
function runCli(file, args, env, cwd) {
  const shell = process.platform === 'win32';
  return new Promise((done) => {
    let timedOut = false;
    const child = execFile(shell ? `"${file}"` : file, args, { cwd, env, shell, windowsHide: true, maxBuffer: 8 << 20 }, (error, stdout, stderr) => {
      clearTimeout(timer);
      done({ ok: !error, how: timedOut ? 'did not end in 60 s' : `ended with ${error?.code ?? 0}`, stdout, stderr });
    });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, 60000);
    child.stdin?.end();
  });
}
const said = ({ how, stdout, stderr }) => `${how}: ${(stdout + stderr).trim().slice(0, 300)}`;

/**
 * An endpoint cell runs OpenCode with the endpoint in OPENCODE_CONFIG_CONTENT and a private server (unimux-providers custom.rs).
 * `opencode models` lists the endpoint's model only when OpenCode read that config; it asks no model anything.
 */
async function checkOpenCodeConfig(file, env, cwd) {
  const { endpoint, args, config } = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'opencode-endpoint.json'), 'utf8'));
  const keys = Object.fromEntries(endpoint.secretEnv.map((name) => [name, 'contract-check']));
  const models = await runCli(file, ['models', ...args], { ...env, ...keys, OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, cwd);
  if (models.ok && models.stdout.split(/\r?\n/).some((line) => line.trim() === config.model)) report.push('opencode OPENCODE_CONFIG_CONTENT: ok');
  else failures.push(`opencode: the endpoint in OPENCODE_CONFIG_CONTENT is not in \`opencode models ${args.join(' ')}\` (${said(models)})`);
}

/** One provider beyond Claude and Codex: its version and its help. */
async function checkProvider(d, providers, homeEnv, cwd) {
  // Any error means "not a file", like the app's detector: statSync throws EACCES for the app execution aliases of Windows.
  const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
  const found = findProviderCli(d, { env: process.env, platform: process.platform, home: homedir(), isFile });
  if (!found) { report.push(`${d.id}: skipped: not installed`); return; }
  if (!found.file) { failures.push(`${d.id}: its UNIMUX_*_PATH ${found.trap ? `is not ${d.displayName}: ${found.trap}` : `names no file: ${found.missingOverride}`}`); return; }
  const env = providerCliEnv(d, providers, process.env, homeEnv);
  const before = failures.length;
  const printed = await runCli(found.file, d.versionArgs, env, cwd);
  const version = parseVersion(d.versionParse, printed.stdout);
  if (!printed.ok) failures.push(`${d.id}: ${d.versionArgs.join(' ')} ${said(printed)}`);
  else if (!version) failures.push(`${d.id}: no version (${d.versionParse}) in the output of ${d.versionArgs.join(' ')}: ${said(printed)}`);
  const help = await runCli(found.file, ['--help'], env, cwd);
  if (!help.ok) failures.push(`${d.id}: --help ${said(help)}`);
  else {
    const text = help.stdout + help.stderr;
    const { flags, hints } = expectedInHelp(d);
    for (const flag of flags) if (!mentions(text, flag)) failures.push(`${d.id}: ${flag} is not in --help (unimux passes it)`);
    for (const hint of hints) if (!mentions(text, hint)) warnings.push(`${d.id}: "${hint}" is not in --help (registry.json uses it)`);
  }
  if (d.id === 'opencode') await checkOpenCodeConfig(found.file, env, cwd);
  report.push(`${d.id} ${version ?? '?'}: ${failures.length === before ? 'ok' : 'failed'} (${found.file})`);
}

try {
  const out = join(root, 'profiles.mjs');
  await build({ stdin: { contents: "export { MCP_TOOL_TIMEOUT_SEC } from './src/shared/profiles';", resolveDir: resolve('.'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
  const { MCP_TOOL_TIMEOUT_SEC } = await import(pathToFileURL(out).href);

  const claudeEnv = { CLAUDE_CONFIG_DIR: join(root, 'claude'), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const claude = await run('claude', ['--help'], claudeEnv);
  if (claude.code !== 0) report.push('claude: not installed, skipped');
  else {
    report.push(`claude ${(await run('claude', ['--version'], claudeEnv)).stdout.trim()}`);
    // --mcp-config is variadic since 2.1.3xx; unimux puts the prompt first because of it (profiles.ts).
    expectFlags('claude', claude.stdout, { '--session-id': 'one', '--resume': 'one', '--settings': 'one', '--mcp-config': 'many', '--append-system-prompt': 'one', '--model': 'one' });
  }

  const codexHome = join(root, 'codex');
  mkdirSync(codexHome);
  const codexEnv = { CODEX_HOME: codexHome, UNIMUX_MCP_TOKEN: 'contract-check' };
  const codex = await run('codex', ['--help'], codexEnv);
  if (codex.code !== 0) report.push('codex: not installed, skipped');
  else {
    report.push((await run('codex', ['--version'], codexEnv)).stdout.trim());
    expectFlags('codex', codex.stdout, { '--config': 'one', '--model': 'one' });
    if (!/^\s*-c, --config/m.test(codex.stdout)) failures.push('codex: -c is no longer the short form of --config');
    const resumeHelp = await run('codex', ['resume', '--help'], codexEnv);
    if (resumeHelp.code !== 0 || !/\[SESSION_ID\]/.test(resumeHelp.stdout)) failures.push('codex: `codex resume [SESSION_ID]` changed or is gone');
    else report.push('codex resume [SESSION_ID]: ok');
    if (resumeHelp.code === 0 && !/^\s*-c, --config/m.test(resumeHelp.stdout)) failures.push('codex resume: no -c, --config any more');

    // The overrides exactly as a Codex cell gets them (bash quoting, split back into arguments).
    const url = 'http://127.0.0.1:65000/mcp';
    const line = launchLine({ id: 'codex', name: 'Codex', cli: 'codex', args: '' }, { mode: 'new', shell: 'bash', mcp: { url, tokenEnv: 'UNIMUX_MCP_TOKEN' } });
    const words = line === null ? [] : [...line.matchAll(/'((?:[^']|'"'"')*)'|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/'"'"'/g, "'") : m[2])).slice(1);
    const overrides = [];
    for (let i = 0; i < words.length; i++) if (words[i] === '-c' && words[i + 1]?.startsWith('mcp_servers.')) overrides.push('-c', words[++i]);
    const get = line === null ? null : await run('codex', [...overrides, 'mcp', 'get', 'unimux', '--json'], codexEnv);
    let server;
    if (get) try { server = JSON.parse(get.stdout.slice(get.stdout.indexOf('{'))); } catch { failures.push(`codex mcp get unimux --json did not answer JSON: ${(get.stdout + get.stderr).trim().slice(0, 300)}`); }
    if (server) {
      const text = JSON.stringify(server);
      if (!text.includes(url)) failures.push(`codex mcp get: url not taken from -c (${text.slice(0, 300)})`);
      if (!text.includes('UNIMUX_MCP_TOKEN')) failures.push(`codex mcp get: bearer_token_env_var not taken from -c (${text.slice(0, 300)})`);
      if (!new RegExp(`"tool_timeout_sec":\\s*${MCP_TOOL_TIMEOUT_SEC}(\\.0)?\\b`).test(text)) warnings.push(`codex mcp get: tool_timeout_sec ${MCP_TOOL_TIMEOUT_SEC} not shown (${text.slice(0, 300)})`);
      report.push(`codex mcp get unimux --json: ${text.slice(0, 200)}`);
    }
  }

  const { providers } = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'crates', 'unimux-providers', 'registry.json'), 'utf8'));
  const { env: homeEnv } = scratchHome(root);
  const cwd = join(root, 'empty');
  mkdirSync(cwd);
  for (const d of providers) if (d.id !== 'claude' && d.id !== 'codex') await checkProvider(d, providers, homeEnv, cwd);
} catch (error) {
  failures.push(String(error?.stack ?? error));
} finally {
  removeScratch(root);
}
console.log(report.join('\n'));
for (const warning of warnings) console.warn(`WARNING: ${warning}`);
if (failures.length) {
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  process.exitCode = 1;
} else console.log('CLI contract check passed.');
