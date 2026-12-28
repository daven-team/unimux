// Real-app check of the conductor (1.3.0, spec 5.5.15 and 12.3) on the check build with the fake providers and a scratch data
// dir and home: a git project and three members of the user's own (`<data>/agents/*.md`) that may edit files, so each works in
// a worktree of its own. In order:
//   1. group: made in the dialog from the faces, with Claude chosen as the lead; it has the usual numbers, two members at once and
//      eight assignments;
//   2. mention: "@reviewer check" makes a task of the thread of reviewer, and the lead's chat has the routing line;
//   3. worktree: that thread came from the conductor and works in a worktree;
//   4. completion: the end of the member's turn completes the task;
//   5. parallel: "@wszyscy status" goes to two members, the third waits and gets it when one is done;
//   6. digest: the lead gets the answers in one turn;
//   7. reroute: "Correct" sends a request to another member; the one that had begun finishes its turn;
//   8. cleanup: archiving a member removes its worktree but not what a `node_modules` link in it leads to; a worktree with work
//      in it stays, and its card removes it after two questions;
//   9. nothing new in the real profile.
// Pictures: conductor-*.png, and conductor-failed.png of the window when a check fails.
// Prints `ok   <check>` for each and `verify-conductor: ok` at the end. Exit code 1 at the first check that fails.
//
//   npm run build:check && node scripts/verify-conductor.mjs        (--keep leaves the scratch folder for inspection)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const LEAD = 'builtin:claude';
const MEMBERS = ['reviewer', 'tester', 'writer'];
/** How long a turn takes: long enough to look at the tasks and to correct a request meanwhile. */
const TURN_MS = 8000;
const ok = (line) => console.log(`ok   ${line}`);
const refOf = (name) => `unimux:${name}`;

/** The members, and a commit in the project: without one there are no worktrees. */
function seedProject({ dataDir, project }) {
  const agents = join(dataDir, 'agents');
  mkdirSync(agents, { recursive: true });
  for (const name of MEMBERS) writeFileSync(join(agents, `${name}.md`), `---\nname: ${name}\ndescription: Does the work of a ${name}\ntools: Read, Edit\n---\nDo what you are asked.\n`);
  writeFileSync(join(project, '.gitignore'), 'node_modules\n');
  writeFileSync(join(project, 'readme.md'), '# Conductor check\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  git('init', '-b', 'main');
  git('add', '-A');
  git('commit', '-m', 'start');
}

function writeScenario(file) {
  writeFileSync(file, `${js({ phase: 'turn', n: '*', steps: [{ sleepMs: TURN_MS }, { text: 'Checked, all is well.' }, { end: {} }] })}\n`);
}

/** The origins of the turns in the log of a thread. */
function turnOrigins(dataDir, threadId) {
  const file = join(dataDir, 'chat', 'threads', `${threadId}.jsonl`);
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : [];
  return lines.map((line) => JSON.parse(line).event).filter((e) => e.type === 'turnStarted').map((e) => e.origin);
}

async function until(probe, label, timeoutMs = 30000) {
  for (const end = Date.now() + timeoutMs; ;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(100);
  }
}

async function check({ page, chat, ui }, { dataDir, scratch, projectId }) {
  const tasks = () => page.evaluate('window.__mc.useStore.getState().s.automation.tasks');
  const requests = (channelId) => page.evaluate(`window.mc.chat.channels.requests(${js(channelId)})`);
  const memberThread = async (name) => (await chat.call('list')).find((t) => t.agentRef === refOf(name));

  // 1. the group
  await ui.openAgentMode();
  await ui.newFrom('group');
  await ui.see(tid(`list-new-group-unimux-${MEMBERS[0]}`), 'the agents a group can begin with');
  await ui.click(tid(`list-new-group-unimux-${MEMBERS[0]}`));
  // Its name is ready to type.
  await waitFor(page, `document.activeElement === document.querySelector(${js(tid('channel-name'))})`, 5000, 'the name of the group with the focus');
  await page.send('Input.insertText', { text: 'Reviews' });
  await ui.press('Enter', 13);
  await ui.gone(tid('channel-name'), 'field of the name');
  const groups = () => page.evaluate(`window.mc.chat.channels.list(${js(projectId)})`);
  const { id: groupId } = await until(async () => (await groups()).find((c) => c.name === 'Reviews'), 'the group with its name');
  /** Chooses in the menu of the group: a row that opens another menu, then one in there. */
  const inMenu = async (item, choice) => {
    await ui.openMenu(tid(`channel-item-${groupId}`));
    await ui.see(tid(item), `${item} in the menu of the group`);
    await ui.click(tid(item));
    await ui.see(tid(choice), `${choice} in the menu of the group`);
    await ui.click(tid(choice));
  };
  for (const slug of [...MEMBERS.slice(1).map((name) => `unimux-${name}`), 'builtin-claude']) {
    await inMenu('channel-menu-add', `channel-add-${slug}`);
    await ui.see(`.list-group ${tid(`agent-item-${slug}`)}`, `${slug} in the group`);
  }
  // Whoever it began with leads until the user says otherwise.
  await inMenu('channel-menu-lead', 'channel-lead-builtin-claude');
  await until(async () => (await groups()).some((c) => c.leadAgentRef === LEAD), 'Claude as the lead');
  await ui.shot('conductor-group');
  const [channel, ...others] = await groups();
  const expected = { id: channel.id, name: 'Reviews', projectId, leadAgentRef: LEAD, memberAgentRefs: MEMBERS.map(refOf), maxParallel: 2, maxAutoAssignmentsPerRequest: 8 };
  assert.deepEqual([channel, others], [expected, []]);
  await ui.click(tid(`channel-item-${channel.id}`));
  const lead = await ui.shown();
  await ui.see(tid(`conductor-header-${channel.id}`), 'the header of the channel');
  ok('group: made in the list, and its lead has a thread');

  // 2. a mention
  /** The rows of the newest request in the chat of the lead: a member with its state each. */
  const rows = async (...names) => waitFor(page, `(() => {
    const card = [...document.querySelectorAll(${js(tidStart('conductor-request-'))})].at(-1);
    return JSON.stringify([...card?.querySelectorAll(${js(tidStart('conductor-task-'))}) ?? []].map((el) => el.dataset.testid.replace('conductor-task-unimux-', ''))) === ${js(js(names))};
  })()`, 15000, `the rows of ${names.join(', ')}`);
  await ui.say('@reviewer check');
  await rows('reviewer');
  // The row shows before the task has gone to the member.
  const first = await until(async () => (await requests(channel.id)).find((r) => !r.queued.length), 'the request with its member');
  assert.deepEqual([first.routedTo, first.queued, first.byLead, first.done], [[refOf('reviewer')], [], false, false]);
  // The thread shows at once; Git makes its worktree afterwards.
  const reviewer = await until(async () => { const t = await memberThread('reviewer'); return t?.worktree && t; }, 'the worktree of reviewer');
  const task = (await until(tasks, 'a task')).find((t) => t.id === first.tasks[refOf('reviewer')]);
  assert.equal(task?.cellId, `thread:${reviewer.id}`);
  await ui.model(lead, 'the routing line in the chat of the lead', (m) => JSON.stringify(m.entries).includes('Przekazuj'));
  assert.deepEqual(turnOrigins(dataDir, lead), [], 'the lead took a turn');
  ok('mention: a task for the thread of reviewer, the rows of the request in the chat of the lead');

  // 3. its worktree
  assert.deepEqual(reviewer.automation, { kind: 'conductor', channelId: channel.id });
  assert.ok(reviewer.worktree && existsSync(join(reviewer.worktree.path, 'readme.md')), js(reviewer));
  assert.notEqual(reviewer.cwd, join(scratch, 'project'));
  ok('worktree: the member came from the conductor and works in a worktree');

  // 4. the end of its turn
  const finished = (id) => until(async () => (await requests(channel.id)).find((r) => r.id === id && r.done), 'the end of the request', 90000);
  await finished(first.id);
  assert.equal((await tasks()).find((t) => t.id === task.id).status, 'completed');
  await waitFor(page, `document.querySelector(${js(tid(`conductor-request-${first.id}`))})?.textContent.includes('Checked, all is well.')`, 10000, 'the answer in the card of the request');
  ok('completion: the end of the turn completed the task, and the card has the answer');

  // 5. everyone, two at once
  await ui.say('@wszyscy status');
  await rows('reviewer', 'tester', 'writer');
  // Everyone is queued at first, and the members get their tasks one after another.
  const all = await until(async () => { const last = (await requests(channel.id)).at(-1); return last.queued.length < 2 && last; }, 'the tasks of the first two');
  assert.deepEqual([Object.keys(all.tasks).sort(), all.queued], [[refOf('reviewer'), refOf('tester')], [refOf('writer')]]);
  await waitFor(page, `[...document.querySelectorAll(${js(tid('conductor-task-unimux-writer'))})].at(-1)?.textContent === 'Queued'`, 5000, 'writer in the queue');
  const delivered = await until(async () => { const last = (await requests(channel.id)).at(-1); return Object.keys(last.tasks).length === 3 && last; }, 'the task of writer', 60000);
  assert.equal(Object.keys(delivered.tasks).length, 3, js(delivered));
  await ui.shot('conductor-group');
  ok('parallel: two members at once, the third got its task when there was a place');

  // 6. the digest
  await finished(all.id);
  const digests = () => turnOrigins(dataDir, lead).filter((origin) => origin === 'conductor').length;
  await until(() => digests() > 0, 'the digest for the lead');
  await ui.turns(lead, 1);
  await sleep(1000);
  assert.deepEqual(turnOrigins(dataDir, lead), ['conductor']);
  await waitFor(page, `document.querySelector(${js('[data-row-kind="automatic"]')})?.textContent.startsWith('Answers: ')`, 10000, 'the quiet line of the answers');
  assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-row-kind="user"]')].some((el) => /Answers of the members|unimux: new/.test(el.textContent))`), false, 'unimux speaks as the user');
  ok('digest: the lead read the three answers in one turn');

  // 7. a correction
  await ui.say('@reviewer look again');
  await rows('reviewer');
  // Whoever has begun goes on beside the new one, so that is what the correction finds.
  const old = await until(async () => {
    const id = (await requests(channel.id)).at(-1).tasks[refOf('reviewer')];
    return (await tasks()).find((t) => t.id === id && t.status === 'in_progress');
  }, 'reviewer at work');
  await ui.click(tid('conductor-correct'));
  await ui.see(tid('conductor-reroute'), 'the choice of members');
  await ui.shot('conductor-correct');
  await ui.click(tid('conductor-pick-unimux-reviewer'));
  await ui.click(tid('conductor-pick-unimux-writer'));
  await ui.click(tid('conductor-reroute-send'));
  await rows('writer', 'reviewer');
  const corrected = (await requests(channel.id)).at(-1);
  assert.deepEqual([corrected.text, corrected.routedTo, Object.keys(corrected.tasks).sort(), corrected.tasks[refOf('reviewer')]], ['@reviewer look again', [refOf('writer')], [refOf('reviewer'), refOf('writer')], old.id]);
  const moved = (await tasks()).find((t) => t.id === corrected.tasks[refOf('writer')]);
  assert.equal(moved?.cellId, `thread:${(await memberThread('writer')).id}`);
  await finished(corrected.id);
  assert.deepEqual((await tasks()).filter((t) => [old.id, moved.id].includes(t.id)).map((t) => t.status), ['completed', 'completed']);
  ok('reroute: the request went to writer, and reviewer finished what it had begun');

  // 8. what the members leave
  const idle = (id) => until(async () => (await chat.call('list')).some((t) => t.id === id && ['idle', 'stopped'].includes(t.status)), 'the end of the turn');
  const gone = (id, path) => until(async () => !existsSync(path) && !(await chat.call('list', { includeArchived: true })).find((t) => t.id === id).worktree, `the worktree ${path} to go`);
  const modules = join(scratch, 'modules');
  mkdirSync(modules);
  writeFileSync(join(modules, 'kept.txt'), 'kept');
  const link = join(reviewer.worktree.path, 'node_modules');
  if (!existsSync(link)) symlinkSync(modules, link, 'junction');
  assert.ok(existsSync(join(link, 'kept.txt')), 'the link in the worktree');
  await idle(reviewer.id);
  await chat.call('archive', reviewer.id, true);
  await gone(reviewer.id, reviewer.worktree.path);
  assert.equal(readFileSync(join(modules, 'kept.txt'), 'utf8'), 'kept');

  const tester = await memberThread('tester');
  await idle(tester.id);
  writeFileSync(join(tester.worktree.path, 'work.txt'), 'not committed');
  await ui.click(tid(`channel-item-${channel.id}`));
  await ui.shown(lead);
  await ui.say('@tester once more');
  // Its name is also in the card of an older request.
  await rows('tester');
  await finished((await requests(channel.id)).at(-1).id);
  await ui.click(tid('conductor-member-unimux-tester'));
  await ui.shown(tester.id);
  await idle(tester.id);
  await chat.call('archive', tester.id, true);
  await ui.see(tidStart('worktree-card-'), 'the card of the worktree that stayed');
  await ui.shot('conductor-worktree');
  assert.ok(existsSync(join(tester.worktree.path, 'work.txt')), 'the work is gone');
  await ui.click(tid(`worktree-remove-${tester.id}`));
  for (const answer of ['remove', 'force']) {
    await ui.see(tid(`confirm-action-${answer}`), `the answer ${answer}`);
    await ui.click(tid(`confirm-action-${answer}`));
  }
  await gone(tester.id, tester.worktree.path);
  await ui.gone(tidStart('worktree-card-'), 'card of the worktree');
  ok('cleanup: the worktree went and the target of its link stayed; one with work went only after two questions');
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-conductor-'));
  let child = null;
  try {
    const seed = seedChatApp(scratch, { settings: { agentModeNoticeSeen: true, agentModeIntroDismissed: true } });
    seedProject(seed);
    const scenario = join(scratch, 'turns.jsonl');
    writeScenario(scenario);
    const env = { MC_FEATURES: 'agentMode=on', UNIMUX_FAKE_SCENARIO_FILE: scenario };
    const app = await startChatApp(seed, { env, onChild: (c) => { child = c; } });
    await check(app, seed).catch(async (error) => {
      console.error(`picture: ${await app.ui.shot('conductor-failed')}`);
      throw error;
    });
    assert.ok(await quitApp({ child, evaluate: app.page.evaluate }), 'the app did not quit by itself');
    app.page.close();
    assert.equal(realProfileMarkers().join('\n'), markers, 'the real profile changed');
  } finally {
    await killAppTreeAndWait(child);
    if (process.argv.includes('--keep')) console.error(`kept ${scratch}`);
    else removeScratch(scratch);
  }
  console.log('verify-conductor: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
