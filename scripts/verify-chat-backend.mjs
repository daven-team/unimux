// Real-app check of the Agent mode backend (1.3.0): `window.mc.chat` of the check build against the fake provider CLIs, on a
// scratch data dir and home. Prints one line per check:
//   1  a Claude turn ends completed and its message comes over the chat port
//   2  an approval request reaches the page, the answer reaches the agent and the turn ends
//   3  a Codex turn shows its command; a steering message is taken into the running turn
//   4  an ACP agent (OpenCode) changes a file of the project
//   5  two queued messages run after the current turn
//   6  an interrupt ends the turn as interrupted
//   7  after a restart the threads are stopped, their items can be read and a new message resumes each session
//   9  a Pi turn ends completed
//   8  the real profile was not touched (last: it covers all of the above)
// Exit code 0 when all pass, 1 at the first that does not.
//
//   npm run build:check
//   node scripts/verify-chat-backend.mjs [--keep]
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { readText, realProfileMarkers } from './tauri-app.mjs';

const keep = process.argv.includes('--keep');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

requireBuild();
const markersBefore = realProfileMarkers();
const scratch = mkdtempSync(join(tmpdir(), 'unimux-chat-backend-'));
const seed = seedChatApp(scratch);
let app = null;
let child = null;

/** Starts the app; its fakes log to `log`. */
async function start(log) {
  app = await startChatApp(seed, { env: { UNIMUX_FAKE_LOG: log }, onChild: (c) => { child = c; } });
}
async function quit() {
  assert(await quitApp({ child, evaluate: app.page.evaluate }), 'the app did not quit by itself');
  app.page.close();
}
const logLines = (file) => (existsSync(file) ? readText(file).split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

// These run in the page.
const ended = '(events) => events.some((e) => e.type === "turnEnded")';
const streaming = '(events) => events.some((e) => e.type === "textDelta")';

const itemOf = (events, kind) => events.find((e) => e.type === 'itemCompleted' && e.item.kind === kind)?.item;
const statusOf = (events) => events.find((e) => e.type === 'turnEnded')?.status;
function assertCompleted(events) {
  const status = statusOf(events);
  assert(status?.status === 'completed', `the turn ended as ${JSON.stringify(status)}`);
}

/** Sends `text` and gives the events of its turn. */
async function turn(thread, text, label) {
  const mark = await app.chat.mark();
  await app.chat.send(thread, text);
  const events = await app.chat.until(thread, mark, ended, `the end of ${label}`);
  assertCompleted(events);
  return events;
}
/** Sends a turn that streams for some seconds and waits for its first words. */
async function slowTurn(thread) {
  await app.chat.call('visible', thread);
  const mark = await app.chat.mark();
  await app.chat.send(thread, '/scenario slow-stream');
  await app.chat.until(thread, mark, streaming, 'the first words of the slow turn');
  return mark;
}

let number = 0;
async function check(n, name, run) {
  number = n;
  await run();
  console.log(`ok ${n} ${name}`);
}

let failed = false;
try {
  const firstLog = join(scratch, 'fakes-1.log');
  const secondLog = join(scratch, 'fakes-2.log');
  let claude, codex, acp;
  await start(firstLog);

  await check(1, 'a Claude turn completes and its message arrives', async () => {
    claude = await app.chat.thread('claude');
    const events = await turn(claude, 'hello', 'the first Claude turn');
    assert(itemOf(events, 'agentMessage')?.text, 'no agentMessage came over the port');
  });

  await check(2, 'an approval is asked, answered and done', async () => {
    const mark = await app.chat.mark();
    await app.chat.send(claude, '/scenario approval');
    const asked = await app.chat.until(claude, mark, '(events) => events.some((e) => e.type === "approval")', 'the approval request');
    const { requestId } = asked.find((e) => e.type === 'approval').request;
    await app.chat.call('respond', requestId, { optionId: 'allowOnce' });
    const events = await app.chat.until(claude, mark, ended, 'the end of the approval turn');
    assertCompleted(events);
    const done = events.findIndex((e) => e.type === 'approvalDone' && e.requestId === requestId);
    assert(done >= 0, 'no approvalDone for the request');
    assert(events[done].decision.kind === 'allowOnce' && events[done].decision.by === 'user', `the decision was ${JSON.stringify(events[done].decision)}`);
    assert(done < events.findIndex((e) => e.type === 'turnEnded'), 'the turn ended before the approval was done');
  });

  await check(3, 'a Codex turn runs a command and takes a steering message', async () => {
    codex = await app.chat.thread('codex');
    const events = await turn(codex, '/scenario tool-calls', 'the Codex tool turn');
    assert(itemOf(events, 'command'), 'no command item');
    const mark = await slowTurn(codex);
    await app.chat.send(codex, 'and keep it short', 'steer');
    const steered = await app.chat.until(codex, mark, ended, 'the end of the steered turn');
    const at = steered.findIndex((e) => e.type === 'userMessage' && e.text === 'and keep it short');
    assert(at >= 0 && at < steered.findIndex((e) => e.type === 'turnEnded'), 'the message did not join the running turn');
    assert(logLines(firstLog).some((line) => line.in?.method === 'turn/steer'), 'Codex got no turn/steer');
  });

  await check(4, 'an ACP turn changes a file of the project', async () => {
    acp = await app.chat.thread('opencode');
    const events = await turn(acp, '/scenario file-edit', 'the ACP edit turn');
    assert(itemOf(events, 'fileChange')?.changes.some((c) => c.path.endsWith('hello.txt')), 'no fileChange item for hello.txt');
    const file = join(seed.project, 'hello.txt');
    assert(existsSync(file) && readText(file).includes('hello from the agent'), `${file} was not written`);
  });

  await check(5, 'two queued messages run after the current turn', async () => {
    const mark = await slowTurn(claude);
    const texts = ['the first queued message', 'the second queued message'];
    const createdAt = Date.now();
    await app.chat.call('setQueue', claude, texts.map((text, i) => ({ id: `queued-${i}`, text, attachments: [], createdAt })));
    const events = await app.chat.until(claude, mark, '(events) => events.filter((e) => e.type === "turnEnded").length >= 3', 'the end of the queued turns', 60000);
    const seen = events.filter((e) => e.type === 'turnEnded' || (e.type === 'userMessage' && texts.includes(e.text)));
    const order = seen.map((e) => (e.type === 'turnEnded' ? e.status.status : e.text));
    assert(order.join('|') === ['completed', texts[0], 'completed', texts[1], 'completed'].join('|'), `the turns went ${JSON.stringify(order)}`);
  });

  await check(6, 'an interrupt ends the turn as interrupted', async () => {
    const mark = await slowTurn(claude);
    await app.chat.call('interrupt', claude);
    const status = statusOf(await app.chat.until(claude, mark, ended, 'the end of the interrupted turn'));
    assert(status.status === 'interrupted', `the turn ended as ${JSON.stringify(status)}`);
  });

  await check(7, 'a restart keeps the threads and resumes their sessions', async () => {
    const sessions = Object.fromEntries((await app.chat.call('list')).map((t) => [t.id, t.providerSessionId]));
    await quit();
    // The harness takes CLAUDE_CONFIG_DIR away, so fake-claude saves no transcript: without the file of its session Claude
    // would start a new one.
    const transcripts = join(scratch, 'home', '.claude', 'projects', 'chat-check');
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, `${sessions[claude]}.jsonl`), '{}\n');

    await start(secondLog);
    const threads = await app.chat.call('list');
    const kinds = { [claude]: 'agentMessage', [codex]: 'command', [acp]: 'fileChange' };
    for (const [id, kind] of Object.entries(kinds)) {
      const thread = threads.find((t) => t.id === id);
      assert(thread?.status === 'stopped', `${kind} thread after the restart: ${JSON.stringify(thread?.status)}`);
      const { page } = await app.chat.call('read', id);
      const events = page.events.map((e) => e.event);
      assert(itemOf(events, kind), `no ${kind} item was read back`);
      const delta = events.find((e) => /Delta$/.test(e.type));
      assert(!delta, `a ${delta?.type} was saved`);
    }
    for (const id of Object.keys(kinds)) await turn(id, 'go on', 'a resumed turn');
    const log = logLines(secondLog);
    const resumes = (argv) => argv.some((arg, i) => arg === `--resume=${sessions[claude]}` || (arg === '--resume' && argv[i + 1] === sessions[claude]));
    assert(log.some((line) => line.argv && resumes(line.argv)), 'Claude was not started with --resume');
    assert(log.some((line) => line.in?.method === 'thread/resume' && line.in.params.threadId === sessions[codex]), 'Codex got no thread/resume');
    assert(log.some((line) => line.in?.method === 'session/load' && line.in.params.sessionId === sessions[acp]), 'the ACP agent got no session/load');
  });

  await check(9, 'a Pi turn completes', async () => {
    const pi = await app.chat.thread('pi');
    assert(itemOf(await turn(pi, 'hello', 'the Pi turn'), 'agentMessage')?.text, 'no agentMessage from Pi');
    await quit();
  });

  await check(8, 'the real profile was not touched', async () => {
    const after = realProfileMarkers();
    assert(after.join('\n') === markersBefore.join('\n'), `before:\n${markersBefore.join('\n')}\nafter:\n${after.join('\n')}`);
  });
} catch (error) {
  failed = true;
  console.error(`FAIL ${number}: ${error.message}`);
} finally {
  await killAppTreeAndWait(child);
  if (keep) console.error(`kept ${scratch}`);
  else removeScratch(scratch);
}
process.exit(failed ? 1 : 0);
