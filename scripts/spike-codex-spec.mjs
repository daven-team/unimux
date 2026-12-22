#!/usr/bin/env node
// Writes the stand-in protocol fixtures test/fixtures/codex-app-server/<version>/<scenario>.jsonl.
//
//   node scripts/spike-codex-spec.mjs --fake <path of fake-codex-app-server>
//
// These are not recordings of the real CLI: fake-codex-app-server writes them in the shapes of the CLI's generated schema
// (test/fixtures/codex-app-server-schema/<version>/), so the adapter's mapper has golden tests without a sign-in. A signed-in
// recording of the same scenario replaces the file; the message order and the token numbers are only assumed until then.
// The mapper's goldens (<scenario>.events.json) are written by the Rust test with UNIMUX_BLESS=1.

import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureHeader, JsonlRecorder, scratchRoot, spawnRecorded, validateFixture } from './spike-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '0.174.0';
const OUT = join(ROOT, 'test', 'fixtures', 'codex-app-server', VERSION);
const NOTES = `Written by fake-codex-app-server in the shapes of the generated ${VERSION} schema, not recorded from the CLI; texts are ours.`;
const WAIT_MS = 15_000;

/** The fake's scenario, the answer to its server request and whether the turn is interrupted while it streams. */
const SCENARIOS = {
  'stream-text': {},
  'tool-calls': {},
  approval: { answer: { decision: 'accept' } },
  'approval-deny': { scenario: 'approval', answer: { decision: 'decline' } },
  'file-edit': { answer: { decision: 'accept' } },
  question: { answer: { answers: { database: { answers: ['SQLite'] } } } },
  plan: {},
  subagent: {},
  interrupt: { scenario: 'slow-stream', interrupt: true },
  'rate-limits': {},
  usage: {},
  'auth-required': {},
  error: {},
};

async function record(fake, name, { scenario = name, answer, interrupt }) {
  const work = scratchRoot('codex-spec');
  const cwd = join(work, 'project');
  const home = join(work, 'codex-home');
  mkdirSync(cwd);
  mkdirSync(home);
  const file = join(OUT, `${name}.jsonl`);
  const argv = ['app-server'];
  const header = fixtureHeader({ provider: 'codex', version: VERSION, scenario: name, argv, notes: NOTES });
  const recorder = new JsonlRecorder(file, header, { work, home: process.env.USERPROFILE ?? process.env.HOME });
  const env = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, CODEX_HOME: home, UNIMUX_FAKE_SCENARIO: scenario };
  const cli = spawnRecorded(fake, argv, { cwd, env, recorder });
  try {
    let id = 0;
    const call = async (method, params) => {
      id += 1;
      const own = id;
      cli.write({ id: own, method, params });
      const reply = await cli.waitFor((m) => m.id === own && !m.method, WAIT_MS);
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
      return reply.result;
    };
    await call('initialize', { clientInfo: { name: 'unimux', version: '1.3.0' } });
    cli.write({ method: 'initialized' });
    const { thread } = await call('thread/start', { cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write' });
    const { turn } = await call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Go on.' }] });
    if (answer) {
      const request = await cli.waitFor((m) => m.method && m.id !== undefined, WAIT_MS);
      cli.write({ id: request.id, result: answer });
    }
    if (interrupt) {
      await cli.waitFor((m) => m.method === 'item/agentMessage/delta', WAIT_MS);
      await call('turn/interrupt', { threadId: thread.id, turnId: turn.id });
    }
    await cli.waitFor((m) => m.method === 'turn/completed', WAIT_MS);
    cli.closeStdin();
    await cli.exited;
  } finally {
    cli.kill();
    recorder.close();
    rmSync(work, { recursive: true, force: true });
  }
  const problems = validateFixture(readFileSync(file, 'utf8'));
  if (problems.length) throw new Error(`${name}: ${problems.join('; ')}`);
  console.log(`ok ${name}`);
}

const at = process.argv.indexOf('--fake');
if (at < 0 || !process.argv[at + 1]) {
  console.error('usage: node scripts/spike-codex-spec.mjs --fake <path of fake-codex-app-server>');
  process.exit(1);
}
const fake = resolve(process.argv[at + 1]);
for (const [name, options] of Object.entries(SCENARIOS)) await record(fake, name, options);
