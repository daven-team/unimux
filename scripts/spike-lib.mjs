// Spike kit: records the traffic of a real CLI into redacted JSONL fixtures and checks committed fixtures for personal data.
//
// Fixture format (`.jsonl`, LF): line 1 is the header from `fixtureHeader`, then one line per message:
//   { "dir": "send", "ms": n, "msg": {...} }   unimux to the CLI (stdin)
//   { "dir": "recv", "ms": n, "msg": {...} }   CLI stdout, parsed
//   { "dir": "recv", "ms": n, "raw": "..." }   a stdout line that is not JSON
//   { "dir": "note", "ms": n, "text": "..." }  what the recorder did
// `ms` counts from the spawn. Recorded output stays verbatim apart from the redaction below.

import { spawn, execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';

/** Keys whose values identify an account, an organization or a person. Session, thread and message ids are not here. */
export const ID_KEYS = ['accountUuid', 'organizationUuid', 'account_uuid', 'organization_uuid', 'orgId', 'org_id', 'organization_id', 'accountId', 'account_id', 'userId', 'user_id', 'email', 'emailAddress'];
const EMAIL_KEYS = new Set(['email', 'emailAddress']);
const ID_KEY_SET = new Set(ID_KEYS);

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Not preceded by a word character, so ids like `task-0123456789` are not taken for keys.
const KEY_RE = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}/g;
const BEARER_RE = /Bearer\s+(?!<TOKEN>)[^\s"'<>\\,;]+/g;
const PERSONAL_PATH_RES = [/[A-Za-z]:\\+Users\\+(?!<)/i, /\/Users\/(?!<)|\/home\/(?!<)/];

/** The first line of a fixture. */
export function fixtureHeader({ provider, version, scenario, argv, notes }) {
  return { fixture: 1, provider, version, scenario, argv: [...argv], recordedAt: new Date().toISOString(), notes: notes ?? '' };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The forms a folder takes inside strings: as given, with slashes, with backslashes and JSON-escaped; longest first. */
function pathForms(dir) {
  const base = String(dir ?? '').replace(/[\\/]+$/, '');
  if (base.length < 3) return [];
  const back = base.replace(/\//g, '\\');
  const forms = new Set([base, back, base.replace(/\\/g, '/'), back.replace(/\\/g, '\\\\'), back.replace(/\\/g, '\\\\\\\\')]);
  return [...forms].sort((a, b) => b.length - a.length);
}

function pathReplacer(dir, token) {
  const forms = pathForms(dir);
  if (!forms.length) return (s) => s;
  const re = new RegExp(`(?:${forms.map(escapeRe).join('|')})(?![A-Za-z0-9_-])`, 'gi');
  return (s) => s.replace(re, token);
}

function redactString(s, work, home) {
  return home(work(s)).replace(BEARER_RE, 'Bearer <TOKEN>').replace(KEY_RE, '<KEY>').replace(EMAIL_RE, '<EMAIL>');
}

function redactWith(value, work, home) {
  if (typeof value === 'string') return redactString(value, work, home);
  if (Array.isArray(value)) return value.map((v) => redactWith(v, work, home));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const key = redactString(k, work, home);
      if (ID_KEY_SET.has(k) && (typeof v === 'string' || typeof v === 'number')) out[key] = EMAIL_KEYS.has(k) ? '<EMAIL>' : '<ID>';
      else out[key] = redactWith(v, work, home);
    }
    return out;
  }
  return value;
}

/**
 * Replaces personal data in every string (keys too): the work dir becomes `<WORK>`, the home dir `<HOME>`, emails `<EMAIL>`,
 * `Bearer x` `Bearer <TOKEN>`, `sk-...` keys `<KEY>`; values of `ID_KEYS` become `<ID>` (`<EMAIL>` for the email keys).
 */
export function redact(value, ctx) {
  return redactWith(value, pathReplacer(ctx.work, '<WORK>'), pathReplacer(ctx.home, '<HOME>'));
}

/** The folder and its resolved form (8.3 names on Windows, /private/var on macOS), when they differ. */
function realForms(dir) {
  try {
    const real = realpathSync.native(dir);
    return real !== dir ? real : null;
  } catch {
    return null;
  }
}

/** Writes a fixture line by line, redacting every line first. */
export class JsonlRecorder {
  constructor(file, header, ctx) {
    this.file = file;
    this.ctx = ctx;
    this.realCtx = { work: realForms(ctx.work), home: realForms(ctx.home) };
    this.t0 = performance.now();
    mkdirSync(dirname(file), { recursive: true });
    this.fd = openSync(file, 'w');
    this.#line(header);
  }

  /** Starts `ms` at zero again (spawnRecorded calls it at the spawn). */
  resetClock() {
    this.t0 = performance.now();
  }

  #clean(value) {
    let v = redact(value, this.ctx);
    if (this.realCtx.work || this.realCtx.home) v = redact(v, { work: this.realCtx.work ?? '', home: this.realCtx.home ?? '' });
    return v;
  }

  #line(obj) {
    if (this.fd === null) return;
    writeSync(this.fd, JSON.stringify(this.#clean(obj)) + '\n');
  }

  #ms() {
    return Math.round(performance.now() - this.t0);
  }

  send(msg) { this.#line({ dir: 'send', ms: this.#ms(), msg }); }
  recv(msg) { this.#line({ dir: 'recv', ms: this.#ms(), msg }); }
  raw(line) { this.#line({ dir: 'recv', ms: this.#ms(), raw: line }); }
  note(text) { this.#line({ dir: 'note', ms: this.#ms(), text }); }

  close() {
    if (this.fd === null) return;
    closeSync(this.fd);
    this.fd = null;
  }
}

/** A temporary folder for one spike run (scratch homes, work dirs, npm prefixes). */
export function scratchRoot(name) {
  return mkdtempSync(join(tmpdir(), 'unimux-spike-' + name + '-'));
}

const envGet = (env, key) => {
  const k = Object.keys(env).find((n) => n.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : env[k];
};

/** Windows: a bare command name found on the env's PATH as .exe, .cmd or .bat (in that order per folder). */
function resolveWin(cmd, env) {
  if (extname(cmd) || isAbsolute(cmd) || /[\\/]/.test(cmd)) return cmd;
  for (const dir of (envGet(env, 'PATH') ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of ['.exe', '.cmd', '.bat']) {
      const p = join(dir, cmd + ext);
      if (existsSync(p)) return p;
    }
  }
  return cmd;
}

/** One argument inside `cmd.exe /s /c "..."` that reaches the batch file's `%*` unchanged (see launch/direct.rs). */
function cmdArg(arg) {
  if (/[%!"\r\n\0]/.test(arg)) throw new Error(`argument cmd.exe cannot carry unchanged: ${JSON.stringify(arg)}`);
  if (arg && /^[A-Za-z0-9_\-+=.,:/\\@]+$/.test(arg)) return arg;
  const trailing = arg.length - arg.replace(/\\+$/, '').length;
  return `"${arg}${'\\'.repeat(trailing)}"`;
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

const STDERR_KEEP = 16384;

/**
 * Starts a CLI with all stdio piped and records its stdin and stdout. stderr stays in memory (`stderrTail`), never in a file.
 * `waitFor` sees every stdout message after the one the previous `waitFor` matched, so two messages in one chunk are not lost.
 */
export function spawnRecorded(cmd, args, { cwd, env, recorder }) {
  const childEnv = { ...env };
  for (const k of Object.keys(childEnv)) if (/^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/i.test(k)) delete childEnv[k];

  let file = cmd, argv = args, verbatim = false;
  if (process.platform === 'win32') {
    const resolved = resolveWin(cmd, childEnv);
    if (/\.(cmd|bat)$/i.test(resolved)) {
      if (/[%!"]/.test(resolved)) throw new Error(`batch path cmd.exe cannot carry: ${resolved}`);
      file = envGet(childEnv, 'ComSpec') || join(envGet(childEnv, 'SystemRoot') || 'C:\\Windows', 'System32', 'cmd.exe');
      argv = ['/s', '/c', `"${[`"${resolved}"`, ...args.map(cmdArg)].join(' ')}"`];
      verbatim = true;
    } else file = resolved;
  }

  recorder.resetClock();
  const child = spawn(file, argv, {
    cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    windowsVerbatimArguments: verbatim, detached: process.platform !== 'win32',
  });

  const seen = [];
  let cursor = 0;
  /** @type {{ pred: (m: any) => boolean, resolve: (m: any) => void, reject: (e: Error) => void, timer: any }[]} */
  let waiters = [];
  let stderr = '';
  let exitCode;
  let done = false;
  let settled = false;

  const take = (idx) => {
    for (let i = idx; i < seen.length; i++) {
      for (const w of waiters) {
        let hit = false;
        try { hit = w.pred(seen[i]); } catch { hit = false; }
        if (hit) {
          cursor = i + 1;
          waiters = waiters.filter((x) => x !== w);
          clearTimeout(w.timer);
          w.resolve(seen[i]);
          return take(cursor);
        }
      }
    }
  };

  const onLine = (text) => {
    const line = text.replace(/\r$/, '');
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { msg = undefined; }
    if (msg && typeof msg === 'object') {
      recorder.recv(msg);
      seen.push(msg);
      take(cursor);
    } else recorder.raw(line);
  };

  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      onLine(line);
    }
  });
  const stdoutEnded = new Promise((res) => child.stdout.on('close', () => {
    if (buf) onLine(buf);
    buf = '';
    res();
  }));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-STDERR_KEEP); });
  child.stdin.on('error', (e) => recorder.note(`stdin error: ${e.code ?? e.message}`));

  const failWaiters = (why) => {
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(new Error(`${why}\nstderr tail:\n${stderr.slice(-2000)}`));
    }
    waiters = [];
  };

  const exited = new Promise((resolve) => {
    child.on('error', (e) => {
      if (done) return;
      done = true;
      exitCode = null;
      settled = true;
      recorder.note(`spawn error: ${e.code ?? e.message}`);
      failWaiters(`spawn failed: ${e.message}`);
      resolve(null);
    });
    child.on('exit', (code, signal) => {
      if (done) return;
      done = true;
      exitCode = code;
      stdoutEnded.then(() => {
        settled = true;
        recorder.note(signal ? `exited by signal ${signal}` : `exited with code ${code}`);
        failWaiters(`process exited (${signal ?? code}) before the awaited message`);
        resolve(code);
      });
    });
  });

  return {
    write(msg) {
      recorder.send(msg);
      if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(JSON.stringify(msg) + '\n');
    },
    waitFor(pred, ms) {
      return new Promise((resolve, reject) => {
        const w = { pred, resolve, reject, timer: null };
        w.timer = setTimeout(() => {
          waiters = waiters.filter((x) => x !== w);
          reject(new Error(`no matching message within ${ms} ms\nstderr tail:\n${stderr.slice(-2000)}`));
        }, ms);
        waiters.push(w);
        take(cursor);
        if (waiters.includes(w) && settled) {
          waiters = waiters.filter((x) => x !== w);
          clearTimeout(w.timer);
          reject(new Error(`process exited (${exitCode}) before the awaited message\nstderr tail:\n${stderr.slice(-2000)}`));
        }
      });
    },
    closeStdin() {
      recorder.note('closed stdin');
      child.stdin.end();
    },
    kill() {
      if (done) return;
      recorder.note('killed process tree');
      killTree(child);
    },
    exited,
    stderrTail() {
      return stderr;
    },
  };
}

function validHeader(h) {
  return !!h && typeof h === 'object' && !Array.isArray(h) && h.fixture === 1 && typeof h.provider === 'string' && typeof h.version === 'string'
    && typeof h.scenario === 'string' && Array.isArray(h.argv) && h.argv.every((a) => typeof a === 'string')
    && typeof h.recordedAt === 'string' && typeof h.notes === 'string';
}

function validLine(l) {
  if (!l || typeof l !== 'object' || Array.isArray(l) || typeof l.ms !== 'number') return false;
  if (l.dir === 'send') return !!l.msg && typeof l.msg === 'object';
  if (l.dir === 'recv') return (!!l.msg && typeof l.msg === 'object') || typeof l.raw === 'string';
  if (l.dir === 'note') return typeof l.text === 'string';
  return false;
}

/** The problems of one fixture file; empty when it is clean. */
export function validateFixture(text) {
  const problems = [];
  const lines = text.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  lines.forEach((line, i) => {
    const n = i + 1;
    let obj;
    let parsed = true;
    try { obj = JSON.parse(line); } catch { parsed = false; }
    if (n === 1) {
      if (!parsed || !validHeader(obj)) problems.push('line 1: not a fixture header');
    } else if (!parsed) problems.push(`line ${n}: not JSON`);
    else if (!validLine(obj)) problems.push(`line ${n}: not a fixture line`);
    if (PERSONAL_PATH_RES.some((re) => re.test(line))) problems.push(`line ${n}: personal path`);
    if (new RegExp(EMAIL_RE.source).test(line)) problems.push(`line ${n}: email`);
    if (new RegExp(BEARER_RE.source).test(line) || new RegExp(KEY_RE.source).test(line)) problems.push(`line ${n}: token`);
  });
  return problems;
}

/** Every `*.jsonl` fixture under the spike folders of `root`. */
export function fixtureFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.jsonl')) out.push(p);
    }
  };
  for (const sub of ['claude-stream-json', 'codex-app-server', 'acp', 'pi-rpc']) {
    const dir = join(root, sub);
    if (existsSync(dir)) walk(dir);
  }
  return out.sort();
}
