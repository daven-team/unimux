#!/usr/bin/env node
// Records the RPC mode of the real Pi CLI into test/fixtures/pi-rpc/<version>/<scenario>.jsonl.
//
//   npm install --ignore-scripts --prefix <temp> @earendil-works/pi-coding-agent@<version>
//   node scripts/spike-pi-rpc.mjs --cli <temp>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js --scratch <dir>
//
// Pi runs with a scratch home, config folder and session folder and a minimal env: no sign-in, no API key, no network. Its
// model is a stand-in on 127.0.0.1 that speaks the OpenAI chat completions API and answers with the scripts below, so the
// protocol is Pi's own and the texts are ours. The scratch folder must not lie below a folder with agent instructions
// (Pi reads the AGENTS.md of every folder above its cwd).
// The goldens (<scenario>.events.json) are written by the Rust test with UNIMUX_BLESS=1.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureHeader, JsonlRecorder, spawnRecorded, validateFixture } from './spike-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WAIT_MS = 60_000;
const NOTES = 'Recorded from the real CLI without a sign-in; the model is a local stand-in with scripted answers, texts are ours.';

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};

/** One answer of the stand-in model. */
const text = (...parts) => ({ deltas: parts.map((content) => ({ content })), finish: 'stop' });
const calls = (...tools) => ({
  deltas: tools.map(([name, args], index) => ({
    tool_calls: [{ index, id: `call_${name}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  })),
  finish: 'tool_calls',
});

/** Pi's own system prompt and tool list stay out of the fixtures: long, theirs and different on every machine. */
function withoutSystemPrompt(value) {
  if (Array.isArray(value)) return value.map(withoutSystemPrompt);
  if (!value || typeof value !== 'object') return value;
  if (value.role === 'system') return { role: 'system', content: '<SYSTEM PROMPT>', timestamp: value.timestamp };
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutSystemPrompt(v)]));
}

const promptText = (message) => ({ type: 'prompt', message });
const settled = (m) => m.type === 'agent_settled';

/** What the model answers in order, and what the client does once the session is open. */
const SCENARIOS = {
  'stream-text': {
    answers: [text('Here is ', 'a short ', 'answer.')],
    run: async (pi) => { await pi.call(promptText('Go on.')); await pi.waitFor(settled); },
  },
  'tool-calls': {
    answers: [
      { ...calls(['bash', { command: 'echo one' }], ['read', { path: 'hello.txt' }], ['bash', { command: 'exit 3' }]), reasoning: ['I will look ', 'at the files.'] },
      text('Both were read.'),
    ],
    run: async (pi) => { await pi.call(promptText('Look around.')); await pi.waitFor(settled); },
  },
  'file-edit': {
    answers: [
      calls(['edit', { path: 'hello.txt', edits: [{ oldText: 'Helo', newText: 'Hello' }] }], ['write', { path: 'notes.txt', content: 'first line\nsecond line\n' }], ['edit', { path: 'missing.txt', edits: [{ oldText: 'a', newText: 'b' }] }]),
      text('Both files are done.'),
    ],
    run: async (pi) => { await pi.call(promptText('Fix the greeting.')); await pi.waitFor(settled); },
  },
  error: {
    answers: [{ status: 400, body: { error: { message: 'The request was refused.', type: 'invalid_request_error' } } }],
    run: async (pi) => { await pi.call(promptText('Go on.')); await pi.waitFor(settled); },
  },
  'error-auth': {
    answers: [{ status: 401, body: { error: { message: 'Incorrect API key provided.', type: 'authentication_error' } } }],
    run: async (pi) => { await pi.call(promptText('Go on.')); await pi.waitFor(settled); },
  },
  retry: {
    answers: [{ status: 503, body: { error: { message: 'Overloaded.' } } }, text('It worked the second time.')],
    run: async (pi) => { await pi.call(promptText('Go on.')); await pi.waitFor(settled); },
  },
  interrupt: {
    answers: [{ ...text('A long ', 'answer ', 'that never ', 'ends.'), hang: true }],
    run: async (pi) => {
      await pi.call(promptText('Go on.'));
      await pi.waitFor((m) => m.assistantMessageEvent?.type === 'text_delta');
      await pi.call({ type: 'steer', message: 'Turn left.' });
      await pi.call({ type: 'clear_queue' });
      await pi.call({ type: 'abort' });
    },
  },
  'interrupt-command': {
    answers: [calls(['bash', { command: 'echo started; sleep 30' }])],
    run: async (pi) => {
      await pi.call(promptText('Go on.'));
      await pi.waitFor((m) => m.type === 'tool_execution_update' && m.partialResult?.content?.length > 0);
      await pi.call({ type: 'abort' });
    },
  },
  steer: {
    answers: [calls(['bash', { command: 'sleep 1' }]), text('I turned left.')],
    run: async (pi) => {
      await pi.call(promptText('Go on.'));
      await pi.waitFor((m) => m.type === 'tool_execution_start');
      await pi.call({ type: 'steer', message: 'Turn left.' });
      await pi.waitFor(settled);
    },
  },
  // A message that reaches Pi after the run settled stays in its queue; the next prompt takes it along.
  'steer-late': {
    answers: [text('Done.'), text('Done again.')],
    run: async (pi) => {
      await pi.call(promptText('Go on.'));
      await pi.waitFor(settled);
      await pi.call({ type: 'steer', message: 'Turn left.' });
      await pi.call({ type: 'clear_queue' });
      await pi.call({ type: 'abort' });
    },
  },
  models: {
    answers: [],
    run: async (pi) => {
      await pi.call({ type: 'get_available_models' });
      await pi.call({ type: 'set_model', provider: 'local', modelId: 'demo/mini' });
      await pi.call({ type: 'set_model', provider: 'local', modelId: 'nothing' });
      await pi.call({ type: 'get_state' });
    },
  },
  resume: {
    answers: [text('First.'), text('Second.')],
    run: async (pi) => { await pi.call(promptText('One.')); await pi.waitFor(settled); },
    then: async (pi) => { await pi.call(promptText('Two.')); await pi.waitFor(settled); },
  },
  'auth-required': {
    answers: [],
    signedOut: true,
    run: async (pi) => { await pi.call({ type: 'get_available_models' }); await pi.call(promptText('Go on.')); },
  },
};

/** The stand-in model: every request takes the next answer. */
async function startModel(answers) {
  const left = [...answers];
  const server = createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    const answer = left.shift() ?? text('Nothing more to say.');
    if (answer.status) {
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(answer.body));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const base = { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'demo-large' };
    const send = (extra) => res.write(`data: ${JSON.stringify({ ...base, ...extra })}\n\n`);
    const delta = (d, finish_reason = null) => send({ choices: [{ index: 0, delta: d, finish_reason }] });
    for (const reasoning_content of answer.reasoning ?? []) { delta({ reasoning_content }); await pause(20); }
    for (const d of answer.deltas) { delta(d); await pause(20); }
    if (answer.hang) return;
    delta({}, answer.finish);
    const usage = { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280, prompt_tokens_details: { cached_tokens: 1000 }, completion_tokens_details: { reasoning_tokens: 20 } };
    send({ choices: [], usage });
    res.end('data: [DONE]\n\n');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

/** A minimal env with every folder of Pi inside the scratch root. */
function scratchEnv(scratch) {
  const home = join(scratch, 'home');
  const agent = join(scratch, 'pi-home');
  const tmp = join(scratch, 'tmp');
  for (const dir of [home, agent, tmp, join(scratch, 'project')]) mkdirSync(dir, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp,
    PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', NO_COLOR: '1',
  };
  for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'ProgramFiles']) if (process.env[k]) env[k] = process.env[k];
  return env;
}

async function record(cli, version, scratch, name, scenario) {
  rmSync(scratch, { recursive: true, force: true });
  const env = scratchEnv(scratch);
  const cwd = join(scratch, 'project');
  writeFileSync(join(cwd, 'hello.txt'), 'Helo\nworld\n');
  const server = await startModel(scenario.answers);
  const cost = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
  const models = [
    { id: 'demo-large', name: 'Demo Large', reasoning: true, contextWindow: 200000, maxTokens: 16384, cost },
    { id: 'demo/mini', name: 'Demo Mini', contextWindow: 200000, maxTokens: 16384, cost },
  ];
  const provider = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'none', models };
  if (!scenario.signedOut) writeFileSync(join(env.PI_CODING_AGENT_DIR, 'models.json'), JSON.stringify({ providers: { local: provider } }));

  const open = async (scenarioName, extra, run) => {
    const file = join(ROOT, 'test', 'fixtures', 'pi-rpc', version, `${scenarioName}.jsonl`);
    const argv = ['--mode', 'rpc', ...extra];
    const header = fixtureHeader({ provider: 'pi', version, scenario: scenarioName, argv, notes: NOTES });
    const recorder = new JsonlRecorder(file, header, { work: scratch, home: homedir() });
    const pi = spawnRecorded(process.execPath, [cli, ...argv], { cwd, env, recorder });
    let id = 0;
    let state;
    const client = {
      waitFor: (pred) => pi.waitFor(pred, WAIT_MS),
      call: (command) => {
        const own = String(++id);
        pi.write({ id: own, ...command });
        return pi.waitFor((m) => m.type === 'response' && m.id === own, WAIT_MS);
      },
    };
    try {
      state = (await client.call({ type: 'get_state' })).data;
      await run(client);
      await pause(200);
      pi.closeStdin();
      await Promise.race([pi.exited, pause(5000)]);
    } finally {
      pi.kill();
      recorder.close();
    }
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    writeFileSync(file, lines.map((line) => JSON.stringify(withoutSystemPrompt(JSON.parse(line))) + '\n').join(''));
    const problems = validateFixture(readFileSync(file, 'utf8'));
    if (problems.length) throw new Error(`${scenarioName}: ${problems.join('; ')}`);
    const stderr = pi.stderrTail().trim();
    console.log(`ok ${scenarioName}${stderr ? ` (stderr: ${stderr.slice(0, 200)})` : ''}`);
    return state;
  };
  try {
    const { sessionId } = await open(name, scenario.signedOut ? [] : ['--model', 'local/demo-large'], scenario.run);
    if (scenario.then) await open(`${name}-second`, ['--session-id', sessionId], scenario.then);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const [cli, scratch] = [arg('--cli'), arg('--scratch')];
if (!cli || !scratch) {
  console.error('usage: node scripts/spike-pi-rpc.mjs --cli <dist/bundle/cli.js of Pi> --scratch <empty dir> [--only a,b]');
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(join(dirname(resolve(cli)), '..', '..', 'package.json'), 'utf8'));
const only = arg('--only')?.split(',');
const work = join(resolve(scratch), 'pi-spike');
for (const [name, scenario] of Object.entries(SCENARIOS)) {
  if (!only || only.includes(name)) await record(resolve(cli), version, work, name, scenario);
}
rmSync(work, { recursive: true, force: true });
