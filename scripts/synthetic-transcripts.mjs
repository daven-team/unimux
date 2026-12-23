// Transcripts of invented conversations, in any size: the lines `unimux-usage` reads (scan.rs: the usage of each API call) among
// the lines it skips, as Claude Code and Codex write them. The same arguments give the same text.

const CWD = 'C:\\qa\\project';
/** What makes a real transcript big: messages and tool output, which the ledger never reads. */
const BULK = 'The parser reads the file once and keeps the first part of every line. '.repeat(28);
const CODEX_CALL_MS = 10_000;

const iso = (ms) => new Date(ms).toISOString();
const jsonl = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('');

/**
 * A session of Claude Code: `lines` lines, a user message and the answer in turn, with times from `startMs` on inside `dayMs`.
 * `tokens`: the sum of every token field written (each message id is there once), `cached`: the cache reads in it.
 */
export function claudeTranscript({ session, lines, startMs, dayMs }) {
  const rows = [];
  let tokens = 0;
  let cached = 0;
  for (let i = 0; i < lines; i++) {
    const line = { uuid: `${session}-${i}`, isSidechain: false, sessionId: session, cwd: CWD, timestamp: iso(startMs + Math.floor((i * dayMs) / lines)) };
    if (i % 2 === 0) {
      rows.push({ type: 'user', ...line, message: { role: 'user', content: BULK } });
      continue;
    }
    const usage = { input_tokens: 3 + (i % 7), cache_read_input_tokens: 20_000 + i * 90, cache_creation_input_tokens: 400 + (i % 11) * 30, output_tokens: 150 + (i % 13) * 20 };
    tokens += Object.values(usage).reduce((a, b) => a + b, 0);
    cached += usage.cache_read_input_tokens;
    rows.push({
      type: 'assistant', ...line, requestId: `req_${session}_${i}`,
      message: { id: `msg_${session}_${i}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: BULK }], usage },
    });
  }
  return { text: jsonl(rows), tokens, cached };
}

/**
 * A rollout of Codex with `events` API calls, 10 s apart: each has a `token_count` with the counts of the call and the totals of
 * the session so far. `tokens`: the last total, `cached`: the cached input in it.
 */
export function codexRollout({ session, events, startMs }) {
  const rows = [
    { timestamp: iso(startMs), type: 'session_meta', payload: { id: session, cwd: CWD, originator: 'codex_cli_rs' } },
    { timestamp: iso(startMs), type: 'turn_context', payload: { cwd: CWD, model: 'gpt-6.1-sol' } },
  ];
  let total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
  for (let i = 0; i < events; i++) {
    const timestamp = iso(startMs + i * CODEX_CALL_MS);
    // As Codex counts: the cached input is part of the input, the reasoning part of the output.
    const [input, output] = [9000 + i * 60, 200 + (i % 9) * 25];
    const last = { input_tokens: input, cached_input_tokens: input - 700, output_tokens: output, reasoning_output_tokens: 40 + (i % 5) * 10, total_tokens: input + output };
    total = Object.fromEntries(Object.entries(total).map(([key, n]) => [key, n + last[key]]));
    rows.push(
      { timestamp, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: BULK }] } },
      { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last, model_context_window: 475_000 } } },
    );
  }
  return { text: jsonl(rows), tokens: total.total_tokens, cached: total.cached_input_tokens };
}
