// Real-app check of the flows on the page of the automations (1.3.0): a workflow in the check build, against the fake Claude, on a
// scratch data dir and home. The fake answers in text (`risk: high`), so its answer comes through the parser:
//   editor          a prompt with typed answers, a branch with an approval in it and a notification, made in the list of a
//                   flow, which saves itself; the canvas has a node for each
//   try             one step runs alone from its node, and with what it gave the next one does
//   run             the button starts a run, and Claude does its step in a thread of the run
//   parsed answer   the answer in the text of Claude became a variable and chose the block of the branch
//   approval        one card and one notification ask; after "Approve" the last notification comes and the run is completed
//   restart         a run that waits for its approval still waits after a restart, with one card and no new notification
//   reject          "Reject" with a note stops the run, and nothing after the approval happens
//   by its time     a second flow gets a time in its first node and starts then; it is one row and one entry of the calendar
//   by its webhook  the same flow gets a webhook there; a request starts it, and what it sends, also nothing, is in the prompt
//   taken up again  a run that failed goes on from its step on the canvas, also after a restart, and the calendar says that it ended well
// Prints `ok <phase>` for each and `verify-workflows: ok` at the end. Exit code 1 at the first phase that fails, or when the
// real profile was touched.
//
//   npm run build:check
//   node scripts/verify-workflows.mjs [--keep]
import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, mainControl, quitApp, requireBuild } from './real-app.mjs';
import { freePort, readText, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const NAME = 'Release check';
const QUESTION = 'The risk is high. Go on?';
const NEWS = 'Finished, risk: high';
const NOTE = 'not today';
const BY_ITSELF = 'Look at it';
const MINUTE = 60_000;
/** The forms of the first node need this long: a time that is nearer may have passed. */
const EDIT_MS = 15_000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** The app with its workflows. */
class Run {
  scratch = mkdtempSync(join(tmpdir(), 'unimux-workflows-'));
  seed = seedChatApp(this.scratch, { settings: { agentModeNoticeSeen: true } });
  child = null;
  page = null;
  ui = null;
  main = null;

  async start() {
    const file = join(this.scratch, 'risk.jsonl');
    writeFileSync(file, `${js({ phase: 'turn', n: '*', steps: [{ text: 'I looked at the changes.\n\nrisk: high', chunks: 4 }] })}\n`);
    const env = { MC_FEATURES: 'agentMode=on', UNIMUX_FAKE_SCENARIO_FILE: file };
    const { page, ui } = await startChatApp(this.seed, { env, onChild: (child) => { this.child = child; } });
    [this.page, this.ui, this.main] = [page, ui, await mainControl({ evaluate: page.evaluate })];
    await ui.openPage('workflows', 'automations-page');
  }

  async quit() {
    const { child, page } = this;
    if (!child) return;
    const isGone = await quitApp({ child, evaluate: page.evaluate });
    page.close();
    this.child = null;
    assert(isGone, 'the app did not quit by itself');
  }

  /** The runs of the workflow, the newest first. */
  runs(id) { return this.page.evaluate(`window.mc.workflows.runs(${js(id)})`); }

  /** Waits until the page shows `status` as the last run of the workflow, and gives that run. */
  async status(id, status, label, timeoutMs = 60000) {
    await waitFor(this.page, `document.querySelector(${js(tid(`workflow-status-${id}`))})?.dataset.status === ${js(status)}`, timeoutMs, label);
    const [run] = await this.runs(id);
    assert(run.status === status, `the page shows ${status}, the last run is ${js(run)}`);
    return run;
  }

  /** How often this start of the app showed the notification `body`. */
  async notified(body) { return (await this.main.toasts()).filter((toast) => toast.body === body).length; }

  cards() { return this.page.evaluate(`document.querySelectorAll(${js(tidStart('workflow-approve-'))}).length`); }
}

/** Adds a step with a button of the editor and waits for its form. */
async function addStep(run, buttonId, kind, fieldId) {
  await run.ui.click(tid(buttonId));
  await run.ui.see(tid(`workflow-add-${kind}`), `"${kind}" in the menu of steps`);
  await run.ui.click(tid(`workflow-add-${kind}`));
  await run.ui.see(tid(fieldId), `the form of the step "${kind}"`);
}

async function editor(run) {
  const { ui } = run;
  await ui.click(tid('automation-new'));
  await ui.see(tid('automation-new-steps'), 'the ways to make a new one');
  await ui.click(tid('automation-new-steps'));
  await ui.see(tid('flow-page'), 'the flow');
  await ui.click(tid('flow-view-list'));
  await ui.see(tid('workflow-editor'), 'the list of the steps');
  await ui.click(tid('flow-rename'));
  await ui.fill('workflow-name', NAME);
  await run.page.evaluate(`(() => {
    const box = document.querySelector(${js(tid('workflow-name'))});
    const field = box.matches('input') ? box : box.querySelector('input');
    return field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true;
  })()`);
  await waitFor(run.page, `document.querySelector(${js(tid('flow-rename'))})?.textContent === ${js(NAME)}`, 5000, 'the new name');
  // The first step is there.
  await ui.see(tid('workflow-template'), 'the form of the first step');
  await ui.choose('workflow-agent', 'builtin:claude');
  await ui.fill('workflow-template', 'Look at the changes.');
  await ui.click(tid('workflow-step-more'));
  await ui.fill('workflow-outputs', 'risk: low|high');
  await addStep(run, 'workflow-add', 'branch', 'workflow-expr');
  await ui.fill('workflow-expr', 'risk == "high"');
  const thenButton = await run.page.evaluate(`document.querySelector(${js(tidStart('workflow-add-then-'))})?.dataset.testid`);
  assert(thenButton, 'the branch has no button to add a step to its first block');
  await addStep(run, thenButton, 'approval', 'workflow-text');
  await ui.fill('workflow-text', 'The risk is {{risk}}. Go on?');
  await addStep(run, 'workflow-add', 'notify', 'workflow-text');
  await ui.fill('workflow-text', 'Finished, risk: {{risk}}');
  await ui.click(tid('flow-view-canvas'));
  await waitFor(run.page, `document.querySelectorAll('[data-flow-node]').length === 5`, 5000, 'a node for the start and for every step');
  // The way back saves what is left.
  await ui.click(tid('flow-back'));
  await ui.gone(tid('flow-page'), 'flow');

  const [workflow, ...others] = await run.page.evaluate('window.mc.workflows.list()');
  assert(workflow && others.length === 0, 'the editor did not save exactly one workflow');
  const kinds = workflow.steps.map((step) => (step.kind === 'branch' ? `branch(${step.thenSteps.map((s) => s.kind)}|${step.elseSteps.map((s) => s.kind)})` : step.kind));
  assert(kinds.join() === 'prompt,branch(approval|),notify', `the steps are ${kinds.join()}`);
  assert(workflow.name === NAME && workflow.projectId === run.seed.projectId, `saved as ${js(workflow)}`);
  const older = await run.page.evaluate(`window.mc.workflows.versions(${js(workflow.id)})`);
  assert(older.length === 0, `the work of a minute left ${older.length} older versions`);
  await ui.see(tid(`workflow-row-${workflow.id}`), 'the workflow in the list');
  return workflow;
}

async function oneStep(run, workflow) {
  const { ui } = run;
  const [prompt, branch] = workflow.steps;
  await ui.click(tid(`workflow-menu-${workflow.id}`));
  await ui.see(tid('workflow-menu-edit'), 'the menu of the workflow');
  await ui.click(tid('workflow-menu-edit'));
  await ui.see(tid('flow-canvas'), 'the canvas');
  for (const step of [prompt, branch]) {
    await waitFor(run.page, `document.querySelector(${js(tid(`flow-try-${step.id}`))})?.disabled === false`, 15000, 'a step that can be tried');
    await ui.click(tid(`flow-try-${step.id}`));
    await waitFor(run.page, `window.mc.workflows.runs(${js(workflow.id)}).then(([last]) => last?.onlyStep === ${js(step.id)} && last.status === 'completed')`, 30000, `the try of the step "${step.kind}"`);
  }
  const [second, first] = await run.runs(workflow.id);
  assert(first.log.length === 1 && first.vars.risk === 'high', `the first try is ${js(first)}`);
  assert(second.log.length === 1 && second.log[0].output === true, `the second try is ${js(second)}`);
  await ui.click(tid('flow-back'));
  await ui.see(tid(`workflow-row-${workflow.id}`), 'the workflow in the list');
}

async function firstRun(run, workflow) {
  await run.ui.click(tid(`workflow-open-${workflow.id}`));
  await run.ui.see(tid(`workflow-run-${workflow.id}`), 'the open row');
  await run.ui.click(tid(`workflow-run-${workflow.id}`));
  const state = await run.status(workflow.id, 'waitingApproval', 'the approval of the first run');
  const threadId = state.threadIds['builtin:claude'];
  const thread = (await run.page.evaluate('window.mc.chat.list()')).find((t) => t.id === threadId);
  assert(thread, `the run has no thread of Claude: ${js(state.threadIds)}`);
  assert(thread.automation?.kind === 'workflow' && thread.automation.runId === state.runId, `the thread came from ${js(thread.automation)}`);
  return state;
}

async function parsedAnswer(run, workflow, state) {
  const [prompt, branch] = workflow.steps;
  const outputOf = (step) => state.log.find((record) => record.stepId === step.id)?.output;
  assert(state.vars.risk === 'high' && outputOf(prompt)?.risk === 'high', `the answer is ${js(outputOf(prompt))}, the variables are ${js(state.vars)}`);
  assert(outputOf(branch) === true, `the branch took ${js(outputOf(branch))}`);
  const shown = await run.ui.text(tid(`workflow-run-step-${state.runId}-${prompt.id}`));
  assert(shown?.includes('risk: high'), `the page shows the step as "${shown}"`);
}

async function approval(run, workflow, state) {
  const step = workflow.steps[1].thenSteps[0].id;
  const card = tid(`workflow-approval-${state.runId}-${step}`);
  assert((await run.ui.text(card))?.includes(QUESTION), 'the card does not ask the question of the step');
  assert(await run.cards() === 1, 'there is more than one approval card');
  assert(await run.notified(QUESTION) === 1, `the question was notified ${await run.notified(QUESTION)} times`);
  assert(await run.notified(NEWS) === 0, 'the last step ran before the approval');
  await run.ui.click(tid(`workflow-approve-${state.runId}-${step}`));
  await run.status(workflow.id, 'completed', 'the end of the first run');
  assert((await run.ui.text(tid(`workflow-status-${workflow.id}`)))?.endsWith('Done'), 'the page has another word for a completed run');
  assert(await run.notified(NEWS) === 1, `the last notification came ${await run.notified(NEWS)} times`);
  assert(await run.cards() === 0, 'the approval card is still there');
}

async function restart(run, workflow) {
  await run.ui.see(tid(`workflow-run-${workflow.id}`), 'the button of a new run after the first one');
  await run.ui.click(tid(`workflow-run-${workflow.id}`));
  const before = await run.status(workflow.id, 'waitingApproval', 'the approval of the second run');
  await run.quit();
  await run.start();
  const after = await run.status(workflow.id, 'waitingApproval', 'the approval after the restart');
  await run.ui.see(tidStart('workflow-approve-'), 'the approval card after the restart');
  // Long enough for a run that would go on by itself.
  await sleep(5000);
  const runs = await run.runs(workflow.id);
  assert(runs.length === 4 && runs[0].runId === before.runId && runs[0].status === 'waitingApproval', `after the restart the runs are ${js(runs)}`);
  assert(runs[0].log.length === after.log.length && after.log.length === before.log.length, 'the restart ran a step again');
  assert(await run.cards() === 1, 'the approval card is not there exactly once');
  const toasts = await run.main.toasts();
  assert(toasts.every((toast) => toast.title !== NAME), `the restart brought new notifications: ${js(toasts)}`);
  return after;
}

async function reject(run, workflow, state) {
  const id = `${state.runId}-${workflow.steps[1].thenSteps[0].id}`;
  await run.ui.fill(`workflow-note-${id}`, NOTE);
  await run.ui.click(tid(`workflow-reject-${id}`));
  const done = await run.status(workflow.id, 'stopped', 'the end of the rejected run');
  assert((await run.ui.text(tid(`workflow-status-${workflow.id}`)))?.endsWith('Rejected'), 'the page has another word for a rejected run');
  const last = done.log.at(-1);
  assert(last.status === 'rejected' && last.note === NOTE, `the approval ended as ${js(last)}`);
  assert(await run.notified(NEWS) === 0, 'the step after the approval ran');
}

/** Opens the flow of the row, with the form of its first node. */
async function openStart(run, id) {
  await run.ui.click(tid(`workflow-menu-${id}`));
  await run.ui.see(tid('workflow-menu-edit'), 'the menu of the workflow');
  await run.ui.click(tid('workflow-menu-edit'));
  await run.ui.see(tid('flow-open-trigger'), 'the first node');
  await run.ui.click(tid('flow-open-trigger'));
  await run.ui.see(tid('workflow-trigger'), 'the form of the first node');
}

async function toList(run, id) {
  await run.ui.click(tid('flow-back'));
  await run.ui.see(tid(`workflow-row-${id}`), 'the workflow in the list');
}

const clocks = (run) => run.page.evaluate('window.mc.routines.list()');
const history = (run, id) => run.page.evaluate(`window.mc.routines.history(${js(id)})`);

/** Waits for the run number `count` of the clock to end as `status`, and gives it. */
const clockRun = (run, id, count, status, label, timeoutMs = 60000) =>
  waitFor(run.page, `window.mc.routines.history(${js(id)}).then((runs) => (runs.length === ${count} && runs.at(-1).status === ${js(status)} ? runs.at(-1) : null))`, timeoutMs, label);

/** What the first agent of a run of the flow was asked. */
async function asked(run, runId) {
  const { threadIds } = await run.page.evaluate(`window.mc.workflows.runs().then((runs) => runs.find((one) => one.runId === ${js(runId)}))`);
  return readText(join(run.seed.dataDir, 'chat', 'threads', `${threadIds['builtin:claude']}.jsonl`));
}

/** The entries of the calendar as the page shows them. */
async function calendar(run) {
  await run.ui.click(tid('automations-view-calendar'));
  await run.ui.see(tid('automations-calendar'), 'the calendar');
  await run.ui.see(tidStart('calendar-entry-'), 'an entry of the calendar');
  const entries = await run.page.evaluate(`[...document.querySelectorAll(${js(tidStart('calendar-entry-'))})].map((el) => ({ id: el.dataset.testid, state: el.dataset.state, text: el.getAttribute('aria-label') }))`);
  return entries.filter(({ state }) => state !== 'planned');
}

async function byItsTime(run) {
  const target = { kind: 'agent', agentRef: 'builtin:claude' };
  const draft = { id: '', name: BY_ITSELF, projectId: run.seed.projectId, version: 0, trigger: 'manual', inputs: [], updatedAt: 0, steps: [{ kind: 'prompt', id: 'look', title: '', target, template: 'Look at this: {{payload}}.', outputs: '' }] };
  const saved = await run.page.evaluate(`window.mc.workflows.save(${js(draft)})`);
  assert(saved.ok, `the flow was not saved: ${js(saved)}`);
  const { id } = saved.workflow;
  await run.ui.see(tid(`workflow-row-${id}`), 'the second flow');
  await openStart(run, id);
  await run.ui.choose('workflow-trigger', 'clock');
  await run.ui.see(tid('workflow-clock-time'), 'the time of the flow');
  assert((await run.ui.text(tid('workflow-missing')))?.includes('payload'), 'nobody says that the variable has no value');
  const due = Math.ceil((Date.now() + EDIT_MS) / MINUTE) * MINUTE;
  const at = new Date(due);
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  await run.ui.fill('workflow-clock-time', time);
  await waitFor(run.page, `window.mc.routines.list().then(([clock]) => clock?.schedule.time === ${js(time)})`, 5000, 'the saved time');
  await run.ui.click(tid('workflow-trigger-on'));
  await run.ui.see(tid('confirm-ok'), 'the question whether agents may start by themselves');
  await run.ui.click(tid('confirm-ok'));
  await waitFor(run.page, 'window.mc.routines.list().then(([clock]) => clock?.enabled === true)', 5000, 'the clock that is on');
  const [clock, ...others] = await clocks(run);
  assert(others.length === 0 && clock.name === BY_ITSELF && clock.target.workflowId === id, `the clocks are ${js([clock, ...others])}`);
  assert(Date.now() < due, 'the forms took longer than the time that was left');
  await run.ui.click(tid('flow-close-trigger'));
  assert((await run.ui.text(tid('flow-node-trigger')))?.includes(time), 'the first node does not say when');
  await toList(run, id);
  const rows = await run.page.evaluate(`document.querySelectorAll(${js(`${tidStart('routine-row-')}, ${tidStart('workflow-row-')}`)}).length`);
  assert(rows === 2, `two flows, one with a clock, are ${rows} rows`);
  assert((await run.ui.text(tid(`workflow-open-${id}`)))?.includes(time), 'the row does not say when');
  const done = await clockRun(run, clock.id, 1, 'completed', 'the run at its time', due - Date.now() + 60000);
  assert(done.dueAt === due && done.startedAt - due < 5000, `the run was due at ${done.dueAt} and began at ${done.startedAt}, not at ${due}`);
  await run.status(id, 'completed', 'the run on the page');
  const [entry, ...more] = await calendar(run);
  assert(more.length === 0 && entry.state === 'completed' && entry.text.includes(BY_ITSELF), `the calendar has ${js([entry, ...more])}`);
  await run.ui.click(tid(entry.id));
  await run.ui.see(tid('calendar-edit'), 'the card of the run');
  await run.ui.click(tid('calendar-edit'));
  await run.ui.see(tid('flow-page'), 'the flow behind the entry');
  await run.ui.click(tid('flow-back'));
  await run.ui.see(tid('automations-calendar'), 'the calendar again');
  await run.ui.click(tid('automations-view-list'));
  return { id, clock: clock.id };
}

async function byItsWebhook(run, { id, clock }) {
  const port = await freePort();
  await run.page.evaluate(`window.__mc.useStore.getState().update((st) => ({ ...st, settings: { ...st.settings, webhookPort: ${port} } }))`);
  await openStart(run, id);
  await run.ui.choose('workflow-trigger', 'hook');
  await run.ui.see(tid('routine-hook-url'), 'the address of the flow');
  assert(!await run.ui.has(tid('workflow-missing')), 'the variable of the request counts as missing');
  const url = `http://127.0.0.1:${port}/run/${clock}`;
  await waitFor(run.page, `document.querySelector(${js(tid('routine-hook-url'))})?.textContent.includes(${js(url)})`, 10000, 'its address at the chosen port');
  const { token } = await run.page.evaluate(`window.mc.routines.hook(${js(clock)})`);
  assert(!(await run.page.evaluate('document.body.innerHTML')).includes(token), 'the page shows the token by itself');
  assert((await history(run, clock)).length === 1, 'the clock lost what it ran');
  await toList(run, id);
  const send = (body) => new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { authorization: `Bearer ${token}` } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(body);
  });
  for (const [count, body] of [[2, 'build 42 is red'], [3, '']]) {
    const answer = await send(body);
    assert(answer === 202, `the request was answered with ${answer}`);
    const { workflowRunId } = await clockRun(run, clock, count, 'completed', `the run of request ${count - 1}`);
    const words = await asked(run, workflowRunId);
    assert(words.includes('Look at this: ') && !words.includes('{{payload}}'), `the agent read ${words.slice(0, 2000)}`);
    if (body) assert(words.includes(body), 'the agent did not get what the request sent');
  }
  return send;
}

async function takenUpAgain(run, { id, clock }, send) {
  const flow = async () => (await run.page.evaluate('window.mc.workflows.list()')).find((one) => one.id === id);
  const withAgent = async (agentRef) => {
    const now = await flow();
    const next = { ...now, steps: [{ ...now.steps[0], target: { kind: 'agent', agentRef } }] };
    assert((await run.page.evaluate(`window.mc.workflows.save(${js(next)})`)).ok, 'the flow was not saved');
  };
  await withAgent('user:gone');
  assert(await send('x') === 202, 'the request was refused');
  const failed = await clockRun(run, clock, 4, 'failed', 'the run that fails');
  await withAgent('builtin:claude');
  await run.quit();
  await run.start();
  await run.ui.see(tid(`workflow-row-${id}`), 'the flow after the restart');
  assert((await history(run, clock)).at(-1).status === 'failed', 'the restart changed the failed run');
  await run.ui.click(tid(`workflow-menu-${id}`));
  await run.ui.see(tid('workflow-menu-edit'), 'the menu of the workflow');
  await run.ui.click(tid('workflow-menu-edit'));
  await run.ui.see(tid('flow-retry-look'), 'the button of the step that failed');
  await run.ui.click(tid('flow-retry-look'));
  const done = await clockRun(run, clock, 4, 'completed', 'the end of the run that was taken up again');
  assert(done.id === failed.id && done.workflowRunId === failed.workflowRunId, 'it is another run');
  await toList(run, id);
  const entries = await calendar(run);
  assert(entries.length > 0 && entries.every(({ state }) => state === 'completed'), `the calendar has ${js(entries)}`);
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const run = new Run();
  let current = 'start';
  const phase = async (name, check) => {
    current = name;
    const answer = await check();
    console.log(`ok ${name}`);
    return answer;
  };
  try {
    await run.start();
    const workflow = await phase('editor', () => editor(run));
    await phase('try', () => oneStep(run, workflow));
    const first = await phase('run', () => firstRun(run, workflow));
    await phase('parsed answer', () => parsedAnswer(run, workflow, first));
    await phase('approval', () => approval(run, workflow, first));
    const second = await phase('restart', () => restart(run, workflow));
    await phase('reject', () => reject(run, workflow, second));
    const own = await phase('by its time', () => byItsTime(run));
    const send = await phase('by its webhook', () => byItsWebhook(run, own));
    await phase('taken up again', () => takenUpAgain(run, own, send));
    await run.quit();
    current = 'real profile';
    const after = realProfileMarkers().join('\n');
    assert(after === markers, `before:\n${markers}\nafter:\n${after}`);
  } catch (error) {
    throw new Error(`${current}: ${error.message}`);
  } finally {
    await killAppTreeAndWait(run.child);
    if (process.argv.includes('--keep')) console.error(`kept ${run.scratch}`);
    else removeScratch(run.scratch);
  }
  console.log('verify-workflows: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
