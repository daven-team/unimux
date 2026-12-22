// Demo usage for the `usage` screen of the tour: transcripts of two weeks of made-up work of Claude Code and Codex in the demo
// project, which the usage ledger reads like the user's own. Written as a subagent's transcript and an archived rollout, so no
// other screen lists them as conversations.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DAY = 86_400_000;
const CLAUDE_MODEL = 'claude-opus-5-5';
const CODEX_MODEL = 'gpt-6.2-sol';
const CLAUDE_SESSION = '5d0c1a2e-0000-4000-8000-0000000000c1';
const CODEX_SESSION = '019a0000-0000-7000-8000-0000000000d1';
/** Calls per day, the oldest day first; the last one is today. */
const CLAUDE_CALLS = [6, 9, 4, 0, 1, 12, 14, 8, 11, 5, 0, 2, 13, 9];
const CODEX_CALLS = [2, 4, 5, 1, 0, 3, 6, 7, 2, 4, 1, 0, 5, 3];

const jsonl = (rows) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;

/** The times of the calls of every day: ten minutes apart, today's just before `now` (none is in the future). */
function times(calls, now) {
  return calls.flatMap((count, i) => {
    const end = now - (calls.length - 1 - i) * DAY;
    return Array.from({ length: count }, (_, n) => new Date(end - (count - n) * 10 * 60_000).toISOString());
  });
}

/** The files (paths inside the home folder) of the demo usage in the folder `cwd`, seen from `now`. */
export function usageTranscripts({ cwd, now = Date.now() }) {
  const claude = times(CLAUDE_CALLS, now).map((timestamp, i) => ({
    type: 'assistant', isSidechain: true, sessionId: CLAUDE_SESSION, requestId: `req_demo_${i}`, uuid: `demo-${i}`, timestamp, cwd,
    message: {
      id: `msg_demo_${i}`, type: 'message', role: 'assistant', model: CLAUDE_MODEL, content: [{ type: 'text', text: 'demo' }],
      usage: { input_tokens: 900 + (i % 5) * 140, cache_creation_input_tokens: 6_000 + (i % 7) * 900, cache_read_input_tokens: 58_000 + (i % 9) * 7_000, output_tokens: 1_400 + (i % 4) * 650 },
    },
  }));
  const total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
  const codexTimes = times(CODEX_CALLS, now);
  const codex = codexTimes.map((timestamp, i) => {
    const last = { input_tokens: 48_000 + (i % 6) * 5_000, cached_input_tokens: 39_000 + (i % 6) * 4_000, output_tokens: 2_100 + (i % 3) * 500, reasoning_output_tokens: 700 };
    last.total_tokens = last.input_tokens + last.output_tokens;
    for (const key of Object.keys(total)) total[key] += last[key];
    return { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { ...total }, last_token_usage: last, model_context_window: 272_000 } } };
  });
  const start = codexTimes[0];
  return [
    { path: join('.claude', 'projects', 'atlas-demo', CLAUDE_SESSION, 'subagents', 'agent-demo.jsonl'), text: jsonl(claude) },
    {
      path: join('.codex', 'archived_sessions', `rollout-${start.slice(0, 19).replace(/:/g, '-')}-${CODEX_SESSION}.jsonl`),
      text: jsonl([{ timestamp: start, type: 'session_meta', payload: { id: CODEX_SESSION, cwd } }, { timestamp: start, type: 'turn_context', payload: { cwd, model: CODEX_MODEL } }, ...codex]),
    },
  ];
}

/** Writes them into the home folder of the demo workspace `ws`, before its app starts. */
export async function prepareUsageDemo(ws) {
  for (const { path, text } of usageTranscripts({ cwd: ws.project })) {
    const file = join(ws.home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return {};
}
