#!/usr/bin/env node
// Spike S3: writes the protocol fixtures test/fixtures/acp/spec/<scenario>.jsonl.
//
//   node scripts/spike-acp-spec.mjs
//
// These are not recordings: they are written by us from the published ACP v1 schema, so the fake ACP agent and the adapter
// tests can cover turns no installed agent can be made to run without a sign-in. Method names, field names, enum values and
// error codes are protocol facts; every text, id and path is ours.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureHeader, validateFixture } from './spike-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'test', 'fixtures', 'acp', 'spec');
export const SPEC_PROTOCOL_VERSION = 1;
const SOURCE = 'Written from the ACP v1 schema (agent-client-protocol-schema 1.26.0, https://agentclientprotocol.com/protocol/overview,'
  + ' https://github.com/agentclientprotocol/agent-client-protocol); names are protocol facts, texts are ours.';

const SID = 'sess_spec_1';
const CWD = '<WORK>/project';
const FILE = `${CWD}/hello.txt`;
/** The `ls` output of the tool call fixture (a variable, so the testid guard does not read it as a selector). */
const LISTING = 'README.md\nhello.txt\n';

/** A tiny script builder: each line advances the clock by `step` ms. */
function script() {
  const lines = [];
  let ms = 0;
  let id = 0;
  const api = {
    send(msg, step = 5) { ms += step; lines.push({ dir: 'send', ms, msg }); return api; },
    recv(msg, step = 40) { ms += step; lines.push({ dir: 'recv', ms, msg }); return api; },
    note(text, step = 0) { ms += step; lines.push({ dir: 'note', ms, text }); return api; },
    /** Client request with the next id, and its reply. */
    call(method, params, result, step = 60) {
      id += 1;
      api.send({ jsonrpc: '2.0', id, method, params });
      api.recv(result && result.error ? { jsonrpc: '2.0', id, error: result.error } : { jsonrpc: '2.0', id, result }, step);
      return api;
    },
    /** Client request whose reply comes later (a prompt turn). Returns its id. */
    open(method, params) { id += 1; api.send({ jsonrpc: '2.0', id, method, params }); return id; },
    reply(reqId, result, step = 40) { return api.recv({ jsonrpc: '2.0', id: reqId, result }, step); },
    update(update, step = 30) { return api.recv({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update } }, step); },
    /** Agent-to-client request (agent's own id space) and the client's answer. */
    agentCall(agentId, method, params, result) {
      api.recv({ jsonrpc: '2.0', id: agentId, method, params });
      api.send({ jsonrpc: '2.0', id: agentId, result });
      return api;
    },
    lines,
  };
  return api;
}

const text = (t) => ({ type: 'text', text: t });
const chunk = (t, messageId = 'msg_1') => ({ sessionUpdate: 'agent_message_chunk', messageId, content: text(t) });

const INIT_PARAMS = { protocolVersion: SPEC_PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false }, clientInfo: { name: 'unimux', title: 'unimux', version: '1.3.0' } };
const INIT_RESULT = {
  protocolVersion: SPEC_PROTOCOL_VERSION,
  agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: false } },
  authMethods: [{ id: 'spec-login', name: 'Sign in', description: 'Sign in with the agent CLI in a terminal' }],
  agentInfo: { name: 'spec-agent', title: 'Spec agent', version: '1.0.0' },
};
const MODES = { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask', description: 'Ask before changes' }, { id: 'auto', name: 'Auto', description: 'Edit without asking' }] };

/** initialize plus session/new, shared by every scenario that starts a fresh session. */
function started() {
  return script().call('initialize', INIT_PARAMS, INIT_RESULT).call('session/new', { cwd: CWD, mcpServers: [] }, { sessionId: SID, modes: MODES });
}

const prompt = (t) => ({ sessionId: SID, prompt: [text(t)] });

export function specScenarios() {
  const out = {};

  {
    const s = started();
    const p = s.open('session/prompt', prompt('Say hello in one sentence.'));
    s.update({ sessionUpdate: 'agent_thought_chunk', messageId: 'msg_0', content: text('A short greeting is enough.') })
      .update(chunk('Hello'))
      .update(chunk(', nice to meet you.'))
      .update({ sessionUpdate: 'usage_update', used: 1834, size: 200000, cost: { amount: 0.0021, currency: 'USD' } })
      .reply(p, { stopReason: 'end_turn' });
    out['stream-text'] = s.lines;
  }

  {
    const s = started();
    const p = s.open('session/prompt', prompt('List the files in the project.'));
    s.update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'List files', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } })
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'in_progress' })
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: text(LISTING) }], rawOutput: { exitCode: 0 } })
      .update({ sessionUpdate: 'tool_call', toolCallId: 'call_2', title: 'Read README.md', kind: 'read', status: 'in_progress', locations: [{ path: `${CWD}/README.md`, line: 1 }] })
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'completed', content: [{ type: 'content', content: text('# Demo') }] })
      .update({ sessionUpdate: 'tool_call', toolCallId: 'call_3', title: 'Search the web', kind: 'fetch', status: 'pending', rawInput: { query: 'demo project' } })
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_3', status: 'failed', content: [{ type: 'content', content: text('Network is off') }] })
      .update(chunk('There are two files: README.md and hello.txt.'))
      .reply(p, { stopReason: 'end_turn' });
    out['tool-calls'] = s.lines;
  }

  {
    const s = started();
    const p = s.open('session/prompt', prompt('Add the word world to hello.txt.'));
    s.update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'Edit hello.txt', kind: 'edit', status: 'pending', locations: [{ path: FILE }] })
      .agentCall(0, 'fs/read_text_file', { sessionId: SID, path: FILE }, { content: 'hello\n' })
      .agentCall(1, 'fs/read_text_file', { sessionId: SID, path: FILE, line: 1, limit: 1 }, { content: 'hello\n' })
      .agentCall(2, 'fs/write_text_file', { sessionId: SID, path: FILE, content: 'hello\nworld\n' }, {})
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'diff', path: FILE, oldText: 'hello\n', newText: 'hello\nworld\n' }] })
      .update(chunk('Added world on a new line.'))
      .reply(p, { stopReason: 'end_turn' });
    out['file-edit'] = s.lines;
  }

  {
    const opts = [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      { optionId: 'reject-always', name: 'Always reject', kind: 'reject_always' },
    ];
    const ask = (agentId, call, title, optionId) => (sc) => sc
      .update({ sessionUpdate: 'tool_call', toolCallId: call, title, kind: 'execute', status: 'pending', rawInput: { command: title } })
      .agentCall(agentId, 'session/request_permission', { sessionId: SID, toolCall: { toolCallId: call, title, kind: 'execute', status: 'pending' }, options: opts },
        { outcome: { outcome: 'selected', optionId } });
    const s = started();
    const p = s.open('session/prompt', prompt('Run the tests, then the linter, then the build.'));
    ask(0, 'call_1', 'npm test', 'allow-once')(s)
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'in_progress' })
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: text('3 passed') }] });
    ask(1, 'call_2', 'npm run lint', 'allow-always')(s)
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'completed', content: [{ type: 'content', content: text('no problems') }] });
    ask(2, 'call_3', 'npm run build', 'reject-once')(s)
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_3', status: 'failed', content: [{ type: 'content', content: text('The user rejected this command.') }] })
      .update(chunk('Tests and lint pass; the build was not run.'))
      .reply(p, { stopReason: 'end_turn' });
    out.approval = s.lines;
  }

  {
    const s = started();
    const p = s.open('session/prompt', prompt('Plan a small refactor, then do it.'));
    const entries = (a, b, c) => [
      { content: 'Read the module', priority: 'high', status: a },
      { content: 'Split the long function', priority: 'medium', status: b },
      { content: 'Run the tests', priority: 'low', status: c },
    ];
    s.update({ sessionUpdate: 'plan', entries: entries('pending', 'pending', 'pending') })
      .update({ sessionUpdate: 'plan', entries: entries('completed', 'in_progress', 'pending') })
      .update({ sessionUpdate: 'current_mode_update', currentModeId: 'auto' })
      .update({ sessionUpdate: 'plan', entries: entries('completed', 'completed', 'completed') })
      .update(chunk('Done: the function is split and the tests pass.'))
      .reply(p, { stopReason: 'end_turn' });
    out.plan = s.lines;
  }

  {
    const s = started();
    const p = s.open('session/prompt', prompt('Write a long story.'));
    s.update(chunk('Once upon a time'))
      .update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'Write story.md', kind: 'edit', status: 'pending', locations: [{ path: `${CWD}/story.md` }] })
      .recv({ jsonrpc: '2.0', id: 0, method: 'session/request_permission', params: { sessionId: SID, toolCall: { toolCallId: 'call_1', title: 'Write story.md', kind: 'edit', status: 'pending' },
        options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }] } })
      .send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: SID } }, 200)
      .note('the client answers the pending permission request with the cancelled outcome after session/cancel')
      .send({ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'cancelled' } } }, 1)
      .update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'failed' })
      .reply(p, { stopReason: 'cancelled' });
    out.interrupt = s.lines;
  }

  {
    // A new process: initialize, then session/load of an earlier session. The agent replays the history as session/update
    // notifications before it answers session/load, then the conversation continues.
    const s = script().call('initialize', INIT_PARAMS, INIT_RESULT);
    const load = s.open('session/load', { sessionId: SID, cwd: CWD, mcpServers: [] });
    s.update({ sessionUpdate: 'user_message_chunk', messageId: 'msg_u1', content: text('Say hello in one sentence.') }, 20)
      .update(chunk('Hello, nice to meet you.', 'msg_a1'), 5)
      .reply(load, { modes: MODES }, 10);
    const p = s.open('session/prompt', prompt('And now in Polish.'));
    s.update(chunk('Cześć, miło cię poznać.', 'msg_a2')).reply(p, { stopReason: 'end_turn' });
    out.resume = s.lines;
  }

  {
    const s = script().call('initialize', INIT_PARAMS, INIT_RESULT)
      .call('session/new', { cwd: CWD, mcpServers: [] }, { error: { code: -32000, message: 'Authentication required' } })
      .call('authenticate', { methodId: 'spec-login' }, {})
      .call('session/new', { cwd: CWD, mcpServers: [] }, { sessionId: SID, modes: MODES })
      .call('session/load', { sessionId: 'sess_gone', cwd: CWD, mcpServers: [] }, { error: { code: -32002, message: 'Resource not found', data: { sessionId: 'sess_gone' } } })
      .call('session/prompt', { sessionId: SID, prompt: [{ type: 'unknown_block' }] }, { error: { code: -32602, message: 'Invalid params' } });
    const p = s.open('session/prompt', prompt('Tell me something you must refuse.'));
    s.update(chunk('I cannot help with that.')).reply(p, { stopReason: 'refusal' });
    const q = s.open('session/prompt', prompt('Write ten thousand words.'));
    s.update(chunk('Chapter one...')).reply(q, { stopReason: 'max_tokens' });
    const r = s.open('session/prompt', prompt('Say hi.'));
    s.recv({ jsonrpc: '2.0', id: r, error: { code: -32603, message: 'Internal error', data: { details: 'model backend unavailable' } } });
    out.error = s.lines;
  }

  return out;
}

function main() {
  mkdirSync(OUT, { recursive: true });
  for (const [scenario, lines] of Object.entries(specScenarios())) {
    const header = fixtureHeader({ provider: 'spec', version: String(SPEC_PROTOCOL_VERSION), scenario, argv: [], notes: SOURCE });
    header.recordedAt = '2026-12-21T00:00:00.000Z';
    const textOut = [header, ...lines].map((l) => JSON.stringify(l)).join('\n') + '\n';
    const problems = validateFixture(textOut);
    if (problems.length) throw new Error(`${scenario}: ${problems.join(', ')}`);
    writeFileSync(join(OUT, `${scenario}.jsonl`), textOut);
    console.log(`ok ${scenario} (${lines.length} lines)`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
