#!/usr/bin/env node
// Spike S3: records the ACP handshake of one installed agent CLI into test/fixtures/acp/<provider>/.
//
//   node scripts/spike-acp.mjs --provider <id> --cmd <path> [--args a,b] [--scenarios initialize,auth-required]
//                              [--scratch <dir>] [--version <v>]
//
// The agent runs with a scratch home (HOME, USERPROFILE, APPDATA, LOCALAPPDATA, XDG_*) and a minimal env, so it never sees
// the user's real sign-ins, API keys or CLI homes. Nothing is signed in: `auth-required` records what `session/new` answers
// on a fresh home. Every line is redacted by the spike kit before it is written.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonlRecorder, fixtureHeader, scratchRoot, spawnRecorded } from './spike-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROTOCOL_VERSION = 1;
const TIMEOUT_MS = 90_000;

function parseArgs(argv) {
  const out = { args: [], scenarios: ['initialize', 'auth-required'] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--provider') out.provider = next();
    else if (a === '--cmd') out.cmd = next();
    else if (a === '--args') out.args = next().split(',').filter(Boolean);
    else if (a === '--scenarios') out.scenarios = next().split(',').filter(Boolean);
    else if (a === '--scratch') out.scratch = next();
    else if (a === '--version') out.version = next();
    else throw new Error(`unknown argument ${a}`);
  }
  if (!out.provider || !out.cmd) throw new Error('usage: spike-acp.mjs --provider <id> --cmd <path> [--args a,b] [--scenarios ...]');
  if (!/^[a-z0-9-]+$/.test(out.provider)) throw new Error(`bad provider id ${out.provider}`);
  return out;
}

// Agents look for instructions, skills and commands in the folders above their cwd. A scratch root below a folder that holds
// any of these (for example the user's home with its .claude folder) would leak the user's own skills into the fixtures.
const AGENT_MARKERS = ['.claude', '.agents', '.opencode', '.gemini', '.qwen', '.cline', '.clinerules', '.copilot', '.github', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'QWEN.md'];

/** The first marker found in the scratch root's ancestors (not in the root itself), or null. */
function ancestorMarker(scratch) {
  let dir = dirname(resolve(scratch));
  for (;;) {
    for (const m of AGENT_MARKERS) if (existsSync(join(dir, m))) return join(dir, m);
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** A minimal env with every home folder inside the scratch root. */
function scratchEnv(scratch, cmd) {
  const home = join(scratch, 'home');
  const appData = join(home, 'AppData', 'Roaming');
  const localAppData = join(home, 'AppData', 'Local');
  const tmp = join(scratch, 'tmp');
  for (const d of [appData, localAppData, tmp, join(home, '.config'), join(home, '.local', 'share'), join(home, '.cache'), join(home, '.local', 'state')]) mkdirSync(d, { recursive: true });
  const sys = process.env.SystemRoot || 'C:\\Windows';
  const pathParts = process.platform === 'win32'
    ? [dirname(cmd), dirname(process.execPath), join(sys, 'System32'), sys, join(sys, 'System32', 'Wbem'), join(sys, 'System32', 'WindowsPowerShell', 'v1.0')]
    : [dirname(cmd), dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'];
  const env = {
    PATH: pathParts.join(process.platform === 'win32' ? ';' : ':'),
    HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, TEMP: tmp, TMP: tmp, TMPDIR: tmp,
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local', 'state'),
    NO_COLOR: '1', DISABLE_AUTOUPDATER: '1', NO_UPDATE_NOTIFIER: '1',
  };
  if (process.platform === 'win32') {
    for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'ProgramFiles', 'ProgramData', 'CommonProgramFiles']) {
      if (process.env[k]) env[k] = process.env[k];
    }
    env.HOMEDRIVE = home.slice(0, 2);
    env.HOMEPATH = home.slice(2);
  }
  return env;
}

/** The first `x.y.z` of `<cmd> --version`, or `unknown`. */
function detectVersion(cmd, env, cwd) {
  const r = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${cmd}" --version"`], { env, cwd, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 60_000 })
    : spawnSync(cmd, ['--version'], { env, cwd, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  const m = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(`${r.stdout ?? ''}\n${r.stderr ?? ''}`);
  return m ? m[1] : 'unknown';
}

let nextId = 1;
const request = (method, params) => ({ jsonrpc: '2.0', id: nextId++, method, params });

/** Answers agent-to-client requests during the handshake: nothing is offered yet, so every request gets method-not-found. */
function answerAgentRequests(proc) {
  return (msg) => {
    if (msg && msg.method && msg.id !== undefined && msg.id !== null) {
      proc.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
    return false;
  };
}

async function runScenario(opts, scenario, ctx) {
  const { provider, cmd, args, version, env, project } = opts;
  const file = join(ROOT, 'test', 'fixtures', 'acp', provider, `${scenario}.jsonl`);
  const notes = `S3 handshake of ${provider} ${version} over ACP stdio, scratch home, no sign-in. Client sends initialize${scenario === 'auth-required' ? ' then session/new' : ''}.`;
  const rec = new JsonlRecorder(file, fixtureHeader({ provider, version, scenario, argv: [cmd.replace(/^.*[\\/]/, ''), ...args], notes }), ctx);
  nextId = 1;
  const proc = spawnRecorded(cmd, args, { cwd: project, env, recorder: rec });
  const agentRequests = answerAgentRequests(proc);
  const isReply = (id) => (m) => agentRequests(m) || (m.id === id && (m.result !== undefined || m.error !== undefined));
  let outcome = 'ok';
  try {
    const init = request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
      clientInfo: { name: 'unimux', title: 'unimux', version: '1.3.0' },
    });
    proc.write(init);
    const initReply = await proc.waitFor(isReply(init.id), TIMEOUT_MS);
    if (initReply.error) outcome = `initialize error ${initReply.error.code}`;
    if (scenario === 'auth-required' && !initReply.error) {
      const neu = request('session/new', { cwd: project, mcpServers: [] });
      proc.write(neu);
      const newReply = await proc.waitFor(isReply(neu.id), TIMEOUT_MS);
      outcome = newReply.error ? `session/new error ${newReply.error.code}` : 'session/new succeeded without sign-in';
      rec.note(`outcome: ${outcome}`);
      // Give trailing notifications (available commands, mode updates) a moment to arrive.
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (e) {
    outcome = `failed: ${String(e.message).split('\n')[0]}`;
    rec.note(outcome);
  } finally {
    proc.closeStdin();
    proc.kill();
    await Promise.race([proc.exited, new Promise((r) => setTimeout(r, 5000))]);
    rec.close();
  }
  return { outcome, stderr: proc.stderrTail() };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const scratch = opts.scratch ?? scratchRoot('acp');
  const marker = ancestorMarker(scratch);
  if (marker) throw new Error(`the scratch root sits below ${marker}; pass --scratch <dir> on a path without agent folders above it`);
  const project = join(scratch, 'project');
  mkdirSync(project, { recursive: true });
  const env = scratchEnv(scratch, opts.cmd);
  const version = opts.version ?? detectVersion(opts.cmd, env, project);
  const ctx = { work: scratch, home: homedir() };
  let failed = false;
  for (const scenario of opts.scenarios) {
    if (!['initialize', 'auth-required'].includes(scenario)) throw new Error(`unknown scenario ${scenario}`);
    const { outcome, stderr } = await runScenario({ ...opts, version, env, project }, scenario, ctx);
    if (outcome.startsWith('failed')) {
      failed = true;
      console.log(`fail ${scenario} (${opts.provider} ${version}): ${outcome}`);
      if (stderr) console.log(`stderr tail (not recorded): ${stderr.slice(-600).replace(/\s+/g, ' ')}`);
    } else console.log(`ok ${scenario} (${opts.provider} ${version}): ${outcome}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e.stack ?? String(e));
  process.exit(2);
});
