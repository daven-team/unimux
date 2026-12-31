// Real-app check of removing an agent and a chat for good (1.3.1) on the check build with the fake Claude, a scratch data dir and
// home. Two agents and a chat of the built-in Claude, each with sessions of Claude on the disk, files, and automations. In order:
//   the question   an agent whose thread works, with a message in the queue: the question counts all of it, and "Cancel" removes nothing;
//   an agent       deleted through its menu and the question: its file is in the bin, and nothing on the disk names its chats any more
//                  or has a word of them; the other agent, the chat of the built-in one, the project and a session that somebody began
//                  in a terminal are byte for byte as they were;
//   one chat       deleted through its menu on the page of the threads: the main chat of its agent and the agent stay;
//   the archive    an agent deleted with "Keep the chats in the archive": its file and its automation go, its chats and their sessions stay;
//   after the end  the app quits and starts again: nothing came back.
// Everything is read on the disk, not asked of the app. The bin is a folder in the scratch folder (MC_TRASH_DIR).
// Prints `ok <check>` for each and `verify-removal: ok` at the end. Exit code 1 at the first check that fails, or when the real
// profile was touched. Takes about 20 seconds.
//
//   npm run build:check && node scripts/verify-removal.mjs        (--keep leaves the scratch folder for inspection)
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { pacedScenario, seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { listDir, readText, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
/** Stays by design (`unimux-chat/src/removal/kinds.rs`): statistics, the log and the lock of the app, and what the browser engine and the
 *  graphics driver keep for themselves. */
const NOT_LOOKED_AT = /^(home[\\/]AppData[\\/](?!.*unimux)|data[\\/](webview2|usage|instance\.lock|crash\.log|conversation-index))/;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Every file below `dir`, relative to it. */
function filesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)));
}

class Run {
  scratch = mkdtempSync(join(tmpdir(), 'unimux-removal-'));
  seed = seedChatApp(this.scratch, { settings: { agentModeNoticeSeen: true, agentModeIntroDismissed: true } });
  data = this.seed.dataDir;
  trash = join(this.scratch, 'trash');
  sessions = join(this.scratch, 'home', '.claude', 'projects');
  child = null;

  async start() {
    // Without a `/scenario` an agent writes for minutes: it still works as it is removed.
    const { file } = pacedScenario(this.scratch, 'slow-stream', 1);
    const env = { CLAUDE_CONFIG_DIR: join(this.scratch, 'home', '.claude'), MC_TRASH_DIR: this.trash, UNIMUX_FAKE_SCENARIO_FILE: file };
    Object.assign(this, await startChatApp(this.seed, { env, onChild: (child) => { this.child = child; } }));
  }

  async quit() {
    const isGone = await quitApp({ child: this.child, evaluate: this.page.evaluate });
    this.page.close();
    assert(isGone, 'the app did not quit by itself');
  }

  async agent(name) {
    const def = { name, description: `Made to check ${name}.`, tools: null, model: null, color: null, instructions: `You are ${name}.`, unimux: { provider: 'claude', permission: 'auto' }, extra: {} };
    const saved = await this.page.evaluate(`window.mc.catalog.save(${js(`unimux:${name}`)}, ${js(def)}, null)`);
    assert(saved.ok, `the agent ${name} was not saved: ${js(saved)}`);
    return `unimux:${name}`;
  }

  /** A chat with one finished turn, and a file of the project in it when `fileText` is given. */
  async chatOf(agentRef, place, text, fileText) {
    const { thread: { id } } = await this.chat.call('start', { projectId: this.seed.projectId, agentRef, place, title: text });
    const attachments = [];
    if (fileText) {
      const path = join(this.seed.project, `${place}-${id.slice(0, 8)}.txt`);
      writeFileSync(path, fileText);
      const { media } = await this.chat.call('media.addPath', { thread: id }, path);
      attachments.push({ kind: 'path', path, mime: null, media });
    }
    await this.chat.call('send', id, { text: `/scenario file-edit\n${text}`, attachments }, 'queue');
    await this.until(() => this.log(id).includes('"turnEnded"'), `the end of the turn of "${text}"`, 30000);
    const session = (await this.row(id)).providerSessionId;
    assert(session && this.sessionFiles(session).length === 1, `"${text}" has no session of Claude on the disk: ${session}`);
    return { id, session, text };
  }

  async routine(name, agentRef) {
    const draft = { id: '', name, enabled: true, target: { kind: 'agent', agentRef, projectId: this.seed.projectId }, prompt: `The work of ${name}.`, schedule: { kind: 'daily', time: '03:33' }, quiet: false };
    const saved = await this.page.evaluate(`window.mc.routines.save(${js(draft)})`);
    assert(saved.ok, `the automation ${name} was not saved: ${js(saved)}`);
    return saved.routine.id;
  }

  async row(id) { return (await this.page.evaluate('window.mc.chat.list({ includeArchived: true })')).find((t) => t.id === id); }

  // What lies on the disk.
  log(id) {
    const file = join(this.data, 'chat', 'threads', `${id}.jsonl`);
    return existsSync(file) ? readText(file) : '';
  }
  sessionFiles(session) { return filesIn(this.sessions).filter((file) => file.includes(session)); }
  text(...path) {
    const file = join(this.data, ...path);
    return existsSync(file) ? readText(file) : '';
  }
  /** The content of a file of the scratch folder; one that went a moment ago is empty. */
  bytes(file) {
    try {
      return readFileSync(join(this.scratch, file));
    } catch (e) {
      if (e.code === 'ENOENT') return Buffer.alloc(0);
      throw new Error(`${file}: ${e.message}`);
    }
  }
  /** Where one of `words` still is, in a name or inside a file. */
  traces(words) {
    return filesIn(this.scratch).filter((file) => !NOT_LOOKED_AT.test(file)).flatMap((file) => {
      const text = this.bytes(file).toString('latin1');
      const found = words.filter((word) => file.includes(word) || text.includes(word));
      return found.length > 0 ? [`${file} (${found.join(', ')})`] : [];
    });
  }
  /** The files of `chats`, the project and the session of somebody else with their content: nothing of them may change as a neighbour goes. */
  kept(chats) {
    const ids = chats.flatMap(({ id, session }) => [id, session]);
    const files = filesIn(this.scratch).filter((file) => !NOT_LOOKED_AT.test(file) && ids.some((id) => file.includes(id)));
    const all = [...files, ...filesIn(this.seed.project).map((file) => join('project', file)), relative(this.scratch, this.foreign)];
    return Object.fromEntries(all.map((file) => [file, this.bytes(file)]));
  }
  /** `mayGrow`: an agent that ended since writes its last lines (Claude: what the session cost), so what was there has to be there still. */
  same(before, what, mayGrow = false) {
    for (const [file, bytes] of Object.entries(before)) {
      assert(existsSync(join(this.scratch, file)), `${what}: ${file} is gone, and it is somebody else's`);
      const now = this.bytes(file);
      const grows = mayGrow && file.endsWith('.jsonl') && file !== relative(this.scratch, this.foreign);
      assert((grows ? now.subarray(0, bytes.length) : now).equals(bytes), `${what}: ${file} changed, and it is somebody else's`);
    }
  }
  async until(isDone, label, timeoutMs = 15000) {
    const until = Date.now() + timeoutMs;
    while (!isDone()) {
      assert(Date.now() < until, `waited in vain for ${label}`);
      await sleep(100);
    }
  }

  // The question.
  async ask(row, item) {
    await this.ui.see(row, `the row ${row}`);
    await this.ui.openMenu(row);
    await this.ui.see(tid(item), 'the menu');
    await this.ui.click(tid(item));
    await this.ui.see(tid('removal-question'), 'the question');
    return this.ui.text(tid('removal-question'));
  }
  async agree(isGone) {
    await this.ui.click(tid('confirm-ok'));
    await this.ui.gone(tid('dialog-confirm'), 'question');
    await this.until(isGone, 'what the user agreed to');
    await this.until(() => listDir(join(this.data, 'chat', 'removals')).length === 0, 'the end of the removal');
  }
  /** What is gone now has to stay so: the state is saved a moment later, and late events of a stopped agent come too. */
  async nothingOf(words, what) {
    await this.until(() => this.traces(words).length === 0, `${what} to leave the disk`, 10000).catch(() => {});
    await sleep(2500);
    const left = this.traces(words);
    assert(left.length === 0, `${what} is still on the disk:\n  ${left.join('\n  ')}`);
  }
}

async function check(run) {
  const { chat, ui, page, data } = run;
  const phase = (name) => console.log(`ok ${name}`);

  const doomed = await run.agent('doomed');
  const keeper = await run.agent('keeper');
  const main = await run.chatOf(doomed, 'main', 'Apricot main chat', 'apricot file text');
  const thread = await run.chatOf(doomed, 'thread', 'Bramble thread', 'bramble file text');
  const [folder] = listDir(run.sessions);
  // Somebody else's session in the same folder of Claude, begun in a terminal.
  run.foreign = join(run.sessions, folder, `${randomUUID()}.jsonl`);
  writeFileSync(run.foreign, `${js({ type: 'user', cwd: run.seed.project, timestamp: new Date().toISOString(), message: { role: 'user', content: 'from a terminal' } })}\n`);
  // Claude keeps the helpers of a session in a folder beside its file.
  const helpers = join(run.sessions, folder, thread.session, 'subagents');
  mkdirSync(helpers, { recursive: true });
  writeFileSync(join(helpers, 'agent-1.jsonl'), '{}\n');
  const keeperMain = await run.chatOf(keeper, 'main', 'Cedar main chat', 'cedar file text');
  const keeperThread = await run.chatOf(keeper, 'thread', 'Dahlia thread', 'dahlia file text');
  const other = await run.chatOf('builtin:claude', 'main', 'Elder main chat', 'elder file text');
  const doomedRoutine = await run.routine('Foxglove report', doomed);
  const keeperRoutine = await run.routine('Gentian report', keeper);
  await chat.send(thread.id, 'Work for long.');
  await run.until(() => run.log(thread.id).includes('Work for long.'), 'the second turn');
  await chat.send(thread.id, 'Hawthorn in the queue');
  await run.until(() => run.text('chat', 'queues', `${thread.id}.json`).includes('Hawthorn') || run.log(thread.id).includes('Hawthorn'), 'the message in the queue');
  for (const { id } of [main, thread, keeperMain, keeperThread]) assert(listDir(join(data, 'chat', 'media', id)).length > 0, `no file was kept in ${id}`);

  await ui.openAgentMode();
  const before = run.kept([keeperMain, keeperThread, other]);
  const own = run.kept([main, thread]);
  const words = [main, thread].flatMap(({ id, session, text }) => [id, session, text]).concat('Hawthorn', doomed, doomedRoutine, 'Foxglove');
  for (const word of words) assert(run.traces([word]).length > 0, `"${word}" is nowhere on the disk before the removal: this check would see nothing`);
  const row = tid('agent-item-unimux-doomed');
  const question = await run.ask(row, 'agent-menu-remove');
  for (const part of ['Foxglove report', 'doomed.md', 'Chats with this agent: 2', 'Queued messages: 1']) assert(question.includes(part), `the question does not say "${part}": ${question}`);
  assert(!question.includes('Gentian'), `the question names what is not its own: ${question}`);
  await ui.shot('removal-question');
  await ui.click(tid('confirm-cancel'));
  await ui.gone(tid('dialog-confirm'), 'question');
  await sleep(500);
  assert(existsSync(join(data, 'agents', 'doomed.md')) && Object.keys(own).every((file) => existsSync(join(run.scratch, file))), '"Cancel" removed something');
  phase('the question counts what goes, and "Cancel" removes nothing');

  await run.ask(row, 'agent-menu-remove');
  await run.agree(() => !existsSync(join(data, 'agents', 'doomed.md')));
  await ui.gone(row, 'row of the agent that is gone');
  assert(listDir(run.trash).some((name) => name.endsWith('doomed.md')), `the file of the agent is not in the bin: ${listDir(run.trash)}`);
  await run.nothingOf(words, 'the agent');
  for (const file of ['apricot file text', 'bramble file text']) assert(run.traces([file]).every((path) => path.startsWith('project')), `a copy of a file stayed: ${run.traces([file])}`);
  run.same(before, 'removing an agent');
  for (const part of [keeperRoutine, keeper]) assert(run.text('automation', 'routines.json').includes(part), `the automation of the other agent lost ${part}`);
  for (const { id } of [keeperMain, keeperThread, other]) assert(run.text('chat', 'threads.json').includes(id), `the chat ${id} is not in the list any more`);
  phase('an agent goes with its chats, sessions, files, queue and automation, and its neighbours stay');

  await ui.openPage('threads', 'threads-page');
  const kept = run.kept([keeperMain, other]);
  await run.ask(tid(`threads-row-${keeperThread.id}`), 'thread-menu-remove');
  await run.agree(() => !run.text('chat', 'threads.json').includes(keeperThread.id));
  await run.nothingOf([keeperThread.id, keeperThread.session, keeperThread.text], 'the chat');
  run.same(kept, 'removing a chat');
  assert(existsSync(join(data, 'agents', 'keeper.md')) && run.text('automation', 'routines.json').includes(keeperRoutine), 'the agent of the chat lost something');
  phase('one chat goes alone');

  await ui.openAgentMode();
  await run.ask(tid('agent-item-unimux-keeper'), 'agent-menu-remove');
  await ui.click(tid('removal-keep-chats'));
  await waitFor(page, `document.querySelector(${js(tid('removal-keep-chats'))}).getAttribute('aria-checked') === 'true'`, 5000, 'the choice to keep the chats');
  // The log of an archived chat says that it is one, and what its agent was started with goes as with every archived chat.
  const isForAgent = (file) => ['threads', 'mcp', 'prompts', 'bridge'].some((name) => file.startsWith(join('data', 'chat', name)));
  const stays = Object.fromEntries(Object.entries(kept).filter(([file]) => !isForAgent(file) || file.includes(other.id)));
  for (const part of ['media', keeperMain.session]) assert(Object.keys(stays).some((file) => file.includes(part)), `nothing of ${part} is looked at`);
  await run.agree(() => !existsSync(join(data, 'agents', 'keeper.md')));
  await run.until(() => !run.text('automation', 'routines.json').includes(keeperRoutine), 'the automation to go');
  assert((await run.row(keeperMain.id))?.archived === true, 'the chat is not in the archive');
  assert(run.log(keeperMain.id).includes(keeperMain.text), 'the chat in the archive is empty');
  run.same(stays, 'removing an agent without its chats', true);
  phase('"Keep the chats in the archive" leaves them, with their files and sessions');

  await run.quit();
  await run.start();
  await sleep(1500);
  await run.nothingOf([...words, keeperThread.id, keeperThread.session, keeperThread.text, keeperRoutine], 'what was removed');
  run.same(stays, 'the next start', true);
  assert((await run.row(keeperMain.id))?.archived === true, 'the chat left the archive with the next start');
  await run.quit();
  phase('nothing comes back with the next start');
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const run = new Run();
  try {
    await run.start();
    await check(run);
    const after = realProfileMarkers().join('\n');
    assert(after === markers, `the real profile changed\nbefore:\n${markers}\nafter:\n${after}`);
  } finally {
    await killAppTreeAndWait(run.child);
    if (process.argv.includes('--keep')) console.error(`kept ${run.scratch}`);
    else removeScratch(run.scratch);
  }
  console.log('verify-removal: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
