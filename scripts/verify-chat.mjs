// Real-app check of the Agent mode chat (1.3.0): what the user sees and clicks in the check build, against the fake Claude, on
// a scratch data dir and home. Every phase starts the app again on the data the phases before it left:
//   lazy             a user of CLI mode loads no chunk of the chat
//   folder-trust     the first message asks about the folder of the project: a no keeps the message, a yes starts the agent
//   stream-text      an answer grows while it is written and ends with the footer of its turn
//   tool-calls       a row of steps and a command with its exit code
//   file-edit        a file change shows its diff only when asked
//   approval         a request takes the focus; a click allows it, Escape denies the next one
//   question         a click on a choice is the answer, and the turn goes on
//   slow-stream      messages wait in the queue, change places and start the next turn; one steers a running turn; stop
//   crash-mid-turn   a crash while the user reads older messages leaves the list where it is and shows the failed turn
//   usage            what turns, threads and agents cost (chat-checks/costs.mjs)
//   alerts           the notifications of a thread while the app shows CLI mode (chat-checks/alerts.mjs)
//   resume           a restart brings the open thread back and its session goes on; the note about Claude shows once
// Pictures: chat-*.png, and chat-failed.png of the window when a phase fails.
// Prints `ok <phase>` for each and `verify-chat: ok (<phases>)` at the end. Exit code 1 at the first phase that fails, or when
// the real profile was touched.
//
//   npm run build:check
//   node scripts/verify-chat.mjs [--phase lazy,resume] [--keep]
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { checkAlerts } from './chat-checks/alerts.mjs';
import { checkCosts } from './chat-checks/costs.mjs';
import { pacedScenario, saveClaudeSession, seedChatApp, startChatApp } from './chat-app.mjs';
import { seedThread } from './chat-seed.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { readText, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

/**
 * In the order they run. A new phase is a function that gets the `Run` and is added here. It starts threads of its own, so it
 * also passes alone (`--phase`).
 */
const PHASES = [
  ['lazy', lazy],
  ['folder-trust', folderTrust],
  ['stream-text', streamText],
  ['tool-calls', toolCalls],
  ['file-edit', fileEdit],
  ['approval', approval],
  ['question', question],
  ['slow-stream', slowStream],
  ['crash-mid-turn', crashMidTurn],
  ['usage', usage],
  ['alerts', alerts],
  ['resume', resume],
];

const js = JSON.stringify;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** What the phases share: the data of the app and its start and end. */
class Run {
  scratch = mkdtempSync(join(tmpdir(), 'unimux-chat-'));
  // The sentence about Claude would wait for a click; `resume` has it on data of its own.
  seed = seedChatApp(this.scratch, { settings: { agentModeNoticeSeen: true } });
  child = null;
  page = null;
  ui = null;

  /** Starts the app with `env` for the fakes. */
  async start(env = {}, seed = this.seed) {
    const app = await startChatApp(seed, { env, onChild: (child) => { this.child = child; } });
    [this.page, this.ui] = [app.page, app.ui];
    return app;
  }

  /** Quits the running app, as the user does; also in the middle of a turn, where unimux asks first. */
  async quit() {
    const { child, page } = this;
    if (!child) return;
    const yes = `document.querySelector(${js(tid('confirm-ok'))})?.click()`;
    const answers = setInterval(() => { page.evaluate(yes).catch(() => undefined); }, 200);
    const isGone = await quitApp({ child, evaluate: page.evaluate });
    clearInterval(answers);
    page.close();
    this.child = null;
    assert(isGone, 'the app did not quit by itself');
  }
}

const rowOf = (kind) => `[data-row-kind="${kind}"]`;
const items = (model, kind) => model.entries.filter((e) => e.kind === 'item' && e.item.kind === kind).map((e) => e.item);
const lastTurn = (model) => model.entries.filter((e) => e.kind === 'turnEnd').at(-1);
const lastAnswer = (model) => items(model, 'agentMessage').at(-1)?.text;

function assertCompleted(model) {
  const { status } = lastTurn(model);
  assert(status.status === 'completed', `the turn ended as ${js(status)}`);
}

/** Runs in the page: the agent writes its answer. */
const isWriting = (m) => m.working && m.entries.some((e) => e.kind === 'item' && e.item.kind === 'agentMessage' && e.streaming && e.item.text !== '');

/** Opens the steps of the last finished turn, which are one row, and the step `id` among them. */
async function openSteps(ui, model, id) {
  const { turnId } = lastTurn(model);
  await ui.click(`${tid(`chat-row-work:${turnId}`)} ${tid('chat-work-toggle')}[aria-expanded="false"]`);
  if (id) await ui.click(`${tid(`chat-step-toggle-${id}`)}[aria-expanded="false"]`);
}

/** Waits until the settings on disk pass `ready` (an expression of `settings`): a restart brings back what is saved. */
const saved = (page, ready, label) => waitFor(page, `window.mc.loadSnapshot().then(({ state: { settings } }) => ${ready})`, 10000, label);

async function lazy(run) {
  const { page, ui } = await run.start();
  const loaded = () => page.evaluate(`performance.getEntriesByType('resource').map((e) => e.name)
    .filter((name) => /assets\\/(AgentMain|AssistantMarkdown|AgentList)-/.test(name))`);
  await sleep(5000);
  const early = await loaded();
  assert(early.length === 0, `CLI mode loaded ${early.join(', ')}`);
  // The names are right: Agent mode loads them.
  await ui.openAgentMode();
  assert((await loaded()).some((name) => name.includes('AgentMain')), 'Agent mode loaded no AgentMain chunk');
}

/** Keeps the lengths the last answer on the page had while its turn ran. */
const WATCH_ANSWER = `(() => {
  const lengths = window.__answerLengths = [];
  new MutationObserver(() => {
    const length = [...document.querySelectorAll('${rowOf('assistant')}')].at(-1)?.textContent.length ?? 0;
    if (document.querySelector('${tid('chat-live')}') && length > (lengths.at(-1) ?? 0)) lengths.push(length);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  return true;
})()`;

async function streamText(run) {
  // The fake writes without a pause; at this pace the answer takes more than a second.
  const { file, text } = pacedScenario(run.scratch, 'stream-text', 12);
  const { page, ui } = await run.start({ UNIMUX_FAKE_SCENARIO_FILE: file });
  await ui.openAgentMode();
  await page.evaluate(WATCH_ANSWER);
  const thread = await ui.newThread('hello');
  const model = await ui.turns(thread, 1);
  assertCompleted(model);
  await ui.gone(tid('chat-live'), 'line of the running turn');
  const lengths = await page.evaluate('window.__answerLengths');
  assert(lengths.length >= 2, `the answer did not grow on the page: ${js(lengths)}`);
  assert(lastAnswer(model) === text, `the window holds ${js(lastAnswer(model))}`);
  assert((await ui.text(rowOf('assistant'))).includes(text), 'the row does not show the whole answer');
  assert(await ui.text(rowOf('user')) === 'hello', 'the message of the user does not show');
}

async function toolCalls(run) {
  const { ui } = await run.start({ UNIMUX_FAKE_SCENARIO: 'tool-calls' });
  await ui.openAgentMode();
  const model = await ui.turns(await ui.newThread('look around'), 1);
  assertCompleted(model);
  const [command] = items(model, 'command');
  assert(!(await ui.has(tid(`chat-step-${command.id}`))), 'the steps of the finished turn are not folded');
  await openSteps(ui, model, command.id);
  await ui.see(rowOf('steps'), 'the row of steps');
  assert(command?.exitCode === 0, `the command is ${js(command)}`);
  const card = await ui.text(tid(`chat-step-${command.id}`));
  assert(card?.includes(command.command) && card.includes('Exit code 0'), `the command card says ${js(card)}`);
}

async function fileEdit(run) {
  const { ui } = await run.start({ UNIMUX_FAKE_SCENARIO: 'file-edit' });
  await ui.openAgentMode();
  const model = await ui.turns(await ui.newThread('fix the greeting'), 1);
  assertCompleted(model);
  const [change] = items(model, 'fileChange');
  assert(change?.changes[0]?.path.endsWith('hello.txt'), `the file change is ${js(change)}`);
  await openSteps(ui, model);
  const card = tid(`chat-step-${change.id}`);
  await ui.see(card, 'the line of the file change');
  assert(!(await ui.has(tid('git-diff-line'))), 'a diff is open before anybody asked');
  await ui.click(tid(`chat-step-toggle-${change.id}`));
  await ui.see(`${card} ${tid('git-diff-line')}`, 'the lines of the diff');
  await ui.shot('chat-diff');
}

async function approval(run) {
  const { page, ui } = await run.start({ UNIMUX_FAKE_SCENARIO: 'approval' });
  await ui.openAgentMode();
  const thread = await ui.newThread('clean up');
  const focused = (id) => waitFor(page, `document.activeElement?.dataset.testid === ${js(`approval-card-${id}`)}`, 5000, 'the focus in the request');
  const outcome = (model, id) => model.entries.find((e) => e.kind === 'approval' && e.request.requestId === id)?.outcome;

  const first = await ui.request();
  await focused(first);
  await ui.shot('chat-approval');
  await ui.click(tid('approval-option-allowOnce'));
  let model = await ui.turns(thread, 1);
  assertCompleted(model);
  assert(outcome(model, first)?.kind === 'allowOnce', `the click gave ${js(outcome(model, first))}`);
  assert(lastAnswer(model) === 'The build folder is gone.', `the agent went on with ${js(lastAnswer(model))}`);

  await ui.say('once more');
  const second = await ui.request(first);
  await focused(second);
  await ui.press('Escape', 27);
  model = await ui.turns(thread, 2);
  assertCompleted(model);
  assert(outcome(model, second)?.kind === 'deny' && outcome(model, second).by === 'user', `Escape gave ${js(outcome(model, second))}`);
  assert(lastAnswer(model) === 'I left the build folder in place.', `the agent went on with ${js(lastAnswer(model))}`);
  await openSteps(ui, model);
  const row = tid(`chat-step-approval:${second}`);
  await ui.see(row, 'the row of the denied request');
  assert((await ui.text(row)).includes('Denied'), `the row of the denied request says ${js(await ui.text(row))}`);
}

async function question(run) {
  const log = join(run.scratch, 'question.log');
  const { page, ui } = await run.start({ UNIMUX_FAKE_SCENARIO: 'question', UNIMUX_FAKE_LOG: log });
  await ui.openAgentMode();
  const thread = await ui.newThread('store the data');
  const id = await ui.request();
  await ui.shot('chat-question');
  assert(!(await ui.has(tid(`question-submit-${id}`))), 'an answer could be sent before a choice');
  // The first one, with a click of a mouse: only that is an answer by itself, a choice by keyboard waits for Enter.
  await page.evaluate(`document.querySelector(${js(tidStart('question-choice-'))}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))`);
  const model = await ui.turns(thread, 1);
  assertCompleted(model);
  assert(lastAnswer(model) === 'Thank you, I will use that.', `the agent went on with ${js(lastAnswer(model))}`);
  const replies = readText(log).split('\n').filter(Boolean).flatMap((line) => JSON.parse(line).mcp?.response.result.content[0].text ?? []);
  assert(Object.values(JSON.parse(replies[0]).updatedInput.answers)[0] === 'PostgreSQL', `the agent got ${replies[0]}`);
}

async function slowStream(run) {
  // Ten seconds a turn: time for the clicks.
  const { file } = pacedScenario(run.scratch, 'slow-stream', 60);
  const { page, ui } = await run.start({ UNIMUX_FAKE_SCENARIO_FILE: file });
  await ui.openAgentMode();
  const thread = await ui.newThread('write the report');
  await ui.model(thread, 'the first words', isWriting);

  await ui.sayLater('first queued');
  await ui.sayLater('second queued');
  const { queue: [first, second] } = await ui.model(thread, 'two messages in the queue', (m) => m.queue.length === 2);
  assert(first.text === 'first queued', `the queue starts with ${js(first.text)}`);
  await ui.openMenu(tid(`chat-queue-item-${first.id}`));
  await ui.see(tid(`chat-queue-down-${first.id}`), 'the menu of the message');
  await ui.click(tid(`chat-queue-down-${first.id}`));
  await ui.model(thread, 'the new order of the queue', (m, id) => m.queue.length === 2 && m.queue[0].id === id, second.id);
  const shown = await page.evaluate(`[...document.querySelectorAll(${js(`${tid('chat-queue')} ${tidStart('chat-queue-item-')}`)})].map((el) => el.dataset.testid)`);
  assert(shown.join() === `chat-queue-item-${second.id},chat-queue-item-${first.id}`, `the queue shows ${shown.join()}`);

  await ui.shot('chat-queue');

  const next = await ui.model(thread, 'the turn of the message that is first now', (m, text) =>
    m.working && m.entries.filter((e) => e.kind === 'turnEnd').length === 1
    && m.entries.at(-1).streaming === true && m.entries.some((e) => e.kind === 'user' && e.text === text), second.text);
  assertCompleted(next);
  const { turnId } = next.entries.find((e) => e.kind === 'user' && e.text === second.text);

  await ui.say('shorter, please');
  const steered = await ui.model(thread, 'the message that steers', (m) => m.entries.some((e) => e.kind === 'user' && e.text === 'shorter, please'));
  const message = steered.entries.find((e) => e.kind === 'user' && e.text === 'shorter, please');
  assert(steered.working && message.turnId === turnId, `the message went to ${message.turnId}, not to the running ${turnId}`);

  // No message starts after the stop: the one that Claude has not read is back in the queue and waits for the user.
  await ui.click(tid(`chat-queue-remove-${first.id}`));
  await ui.gone(tid('chat-queue'), 'queue');
  // The stop takes no click right after a message went out (TWICE_MS in Composer.tsx).
  await sleep(600);
  await ui.click(tid('chat-stop'));
  const stopped = await ui.model(thread, 'the end of the stopped turn', (m, id) => m.entries.some((e) => e.kind === 'turnEnd' && e.turnId === id), turnId);
  const { status } = stopped.entries.find((e) => e.kind === 'turnEnd' && e.turnId === turnId);
  assert(status.status === 'interrupted', `the stopped turn ended as ${js(status)}`);
  await ui.model(thread, 'the message that Claude gave back', (m) => !m.working && m.queue.length === 1 && m.queue[0].text === 'shorter, please');
}

/** The first row in view, and how far below the top of the list it starts. */
const READING = `(() => {
  const top = document.querySelector('${tid('chat-list')}').getBoundingClientRect().top;
  const row = [...document.querySelectorAll('${tid('chat-list')} ${tidStart('chat-row-')}')].find((el) => el.getBoundingClientRect().bottom > top + 1);
  return row ? { row: row.dataset.testid, offset: Math.round(row.getBoundingClientRect().top - top) } : null;
})()`;

/** `READING` once two looks in a row agree. */
async function settledReading(page) {
  for (let last = null, tries = 0; tries < 50; tries++) {
    const now = await page.evaluate(READING);
    if (now && last && now.row === last.row && now.offset === last.offset) return now;
    last = now;
    await sleep(200);
  }
  throw new Error('the list did not come to rest');
}

async function crashMidTurn(run) {
  const [thread, sessionId] = [randomUUID(), randomUUID()];
  const { dataDir, project: cwd, projectId } = run.seed;
  seedThread(dataDir, { threadId: thread, projectId, cwd, sessionId, items: 120, title: 'Long thread' });
  saveClaudeSession(run.scratch, sessionId);
  const { page, ui } = await run.start({ UNIMUX_FAKE_SCENARIO: 'crash-mid-turn' });
  await ui.openAgentMode();
  await ui.openThread(thread);
  await ui.see(tidStart(`chat-row-${thread}`), 'the messages of the thread');
  await settledReading(page);
  await page.evaluate(`(() => { const list = document.querySelector('${tid('chat-list')}'); list.scrollTop -= 2 * list.clientHeight; return true; })()`);
  const before = await settledReading(page);

  await ui.say('run the tests');
  const model = await ui.model(thread, 'the failed turn', (m) => !m.working && m.entries.some((e) => e.kind === 'turnEnd' && e.status.status === 'failed'));
  const { turnId, status } = lastTurn(model);
  assert(status.kind === 'process-exited', `the turn ended as ${js(status)}`);
  await ui.see(tid('chat-new-messages'), 'the button to the new messages');
  const after = await settledReading(page);
  assert(after.row === before.row && Math.abs(after.offset - before.offset) <= 1, `the list went from ${js(before)} to ${js(after)}`);

  await ui.shot('chat-new-messages');
  await ui.click(tid('chat-new-messages'));
  await ui.see(tid(`chat-error-${turnId}`), 'the error of the failed turn');
  await ui.gone(tid('chat-new-messages'), 'button to the new messages');
  await ui.shot('chat-error');
}

async function usage(run) {
  const { page, ui } = await run.start();
  await ui.openAgentMode();
  await checkCosts(page, { home: join(run.scratch, 'home') });
}

async function alerts(run) {
  const { page } = await run.start({ UNIMUX_FAKE_SCENARIO: 'slow-stream' });
  await checkAlerts(page);
}

/** Presses a button of the card before a first message, which ignores a click that comes with it. */
async function answerCard(ui, id) {
  await sleep(700);
  await ui.click(tid(id));
  await ui.gone(tid('first-send-card'), 'card before the first message');
}

/** On data of its own: the project of the other phases is trusted. */
async function folderTrust(run) {
  const seed = seedChatApp(join(run.scratch, 'untrusted'), { settings: { agentModeNoticeSeen: true }, trusted: false });
  writeFileSync(join(seed.project, '.mcp.json'), '{}');
  const { chat, ui } = await run.start({}, seed);
  await ui.openAgentMode();
  await ui.newFrom();
  await ui.say('hello');
  await ui.see(tid('folder-trust-path'), 'the question about the folder');
  assert((await ui.text(tid('folder-trust-files'))) === '.mcp.json', 'the question names the files of the folder');
  await ui.shot('chat-folder-trust');
  await answerCard(ui, 'first-send-later');
  assert((await run.page.evaluate(`document.querySelector(${js(tid('chat-composer'))}).value`)) === 'hello', 'the message stays in the composer');
  assert((await chat.call('list')).length === 0, 'a thread was made without trust');
  await ui.click(tid('chat-send'));
  await ui.see(tid('first-send-ok'), 'the question again');
  await answerCard(ui, 'first-send-ok');
  await ui.turns(await ui.shown(), 1);
  assert((await chat.call('trustedFolders')).length === 1, 'the answer was not kept');
}

async function resume(run) {
  const scenario = { UNIMUX_FAKE_SCENARIO: 'resume' };
  let { page, chat, ui } = await run.start(scenario);
  await ui.openAgentMode();
  const thread = await ui.newThread('hello');
  const first = lastAnswer(await ui.turns(thread, 1));
  assert(first === 'This is a new session, nothing was resumed.', `a new thread got ${js(first)}`);
  await saved(page, `settings.agentMode?.openThreads.includes(${js(thread)})`, 'the open tab saved');
  const { providerSessionId } = (await chat.call('list')).find((t) => t.id === thread);
  await run.quit();
  saveClaudeSession(run.scratch, providerSessionId);

  ({ page, ui } = await run.start(scenario));
  await ui.openAgentMode();
  await ui.shown(thread, 30000);
  await ui.model(thread, 'the messages from before the restart', (m) => m.entries.some((e) => e.kind === 'turnEnd'));
  await ui.say('go on');
  const answer = lastAnswer(await ui.turns(thread, 2));
  assert(answer.startsWith(`Resumed session ${providerSessionId} `), `after the restart the agent said ${js(answer)}`);
  await run.quit();

  await noticeShowsOnce(run);
}

/** The sentence about Claude Code on a subscription, on data that has not seen it. */
async function noticeShowsOnce(run) {
  const seed = seedChatApp(join(run.scratch, 'fresh'));
  let { page, ui } = await run.start({}, seed);
  await ui.openAgentMode();
  await ui.newFrom();
  await ui.say('hello');
  await ui.see(tid('first-send-notice'), 'the sentence about the account of Claude');
  await answerCard(ui, 'first-send-ok');
  const thread = await ui.shown();
  await ui.turns(thread, 1);
  await saved(page, `settings.agentModeNoticeSeen === true && settings.agentMode?.openThreads.includes(${js(thread)})`, 'the note marked as read');
  await run.quit();

  ({ page, ui } = await run.start({}, seed));
  await ui.openAgentMode();
  await ui.shown(thread, 30000);
  await ui.say('again');
  await ui.turns(thread, 2);
  assert(!(await ui.has(tid('first-send-card'))), 'the sentence about Claude shows again after a restart');
}

function chosenPhases() {
  const at = process.argv.indexOf('--phase');
  if (at < 0) return PHASES;
  const names = (process.argv[at + 1] ?? '').split(',');
  const unknown = names.filter((name) => !PHASES.some(([known]) => known === name));
  if (unknown.length > 0) throw new Error(`--phase takes names from: ${PHASES.map(([name]) => name).join(', ')}`);
  return PHASES.filter(([name]) => names.includes(name));
}

async function main() {
  const phases = chosenPhases();
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const run = new Run();
  let current = 'start';
  try {
    for (const [name, check] of phases) {
      current = name;
      await check(run);
      await run.quit();
      console.log(`ok ${name}`);
    }
    current = 'real profile';
    const after = realProfileMarkers().join('\n');
    assert(after === markers, `before:\n${markers}\nafter:\n${after}`);
  } catch (error) {
    if (run.child) console.error(`picture: ${await run.ui?.shot('chat-failed').catch((e) => e.message)}`);
    throw new Error(`${current}: ${error.message}`);
  } finally {
    await killAppTreeAndWait(run.child);
    if (process.argv.includes('--keep')) console.error(`kept ${run.scratch}`);
    else removeScratch(run.scratch);
  }
  console.log(`verify-chat: ok (${phases.map(([name]) => name).join(', ')})`);
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
