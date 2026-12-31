// Real-app check of an agent that leads others (1.3.1) on the check build with the fake Claude, a scratch data dir and home and
// one project. The script calls the unimux tools with the token of the chat, as its agent would. In order:
//   1. "Kierownik" is the first agent an empty app offers; a click on its first template fills the message field;
//   2. a team is one question with a line for each agent that opens to its instructions; a yes makes them all;
//   3. the strip above the message field has the agents of every level, opens one and stops one with those below it;
//   4. their answers come back with the files they changed;
//   5. the limit for one message of the user refuses the next start and says so once in the chat;
//   6. "stop all" ends what works for this chat, and a chat of the user goes on;
//   7. a team with one agent that cannot be made asks nobody; after two refusals nobody is asked any more.
// Prints `ok <check>` for each and `verify-team: ok` at the end. Exit code 1 at the first check that fails.
//
//   npm run build:check && node scripts/verify-team.mjs        (--keep leaves the scratch folder for inspection)
// The pictures go to the folder of `MC_SHOTS_DIR`: every state light and dark, at 1400 and at 800 px.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const MOST = 4;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const TEAM = {
  action: 'team', name: 'Sklep internetowy', projectId: 'current',
  agents: [
    { name: 'shop-frontend', displayName: 'Frontend sklepu', title: 'Buduje strony i koszyk', icon: 'sparkle', color: '#8fb4d9', effort: 'high',
      description: 'Buduje strony sklepu, koszyk i formularze.', instructions: 'Odpowiadasz za strony sklepu.\n\n- Trzymaj się komponentów, które już są.\n- Po każdej zmianie uruchom testy i otwórz stronę w dwóch rozmiarach.\n- Na koniec wymień zmienione pliki.' },
    { name: 'shop-tests', displayName: 'Tester sklepu', title: 'Szuka błędów, zanim znajdą je klienci', icon: 'owl', color: '#a9c49a', model: 'sonnet', tools: ['Read', 'Bash'],
      description: 'Sprawdza sklep od strony klienta.', instructions: 'Sprawdzasz pracę innych. Nie zmieniasz kodu, tylko opisujesz, co nie działa i jak to powtórzyć.' },
    { name: 'shop-copy', displayName: 'Autor opisów', title: 'Pisze opisy produktów', icon: 'cat', color: '#c9a94a',
      description: 'Pisze opisy produktów i teksty przycisków.', instructions: 'Piszesz krótko i konkretnie, w języku klienta.' },
  ],
};
const NAMES = TEAM.agents.map((agent) => agent.displayName);

/** The first turn of the chat that leads waits for the script; every other first turn is one of a helper. */
function writeScenario(file) {
  const end = { end: { usage: { input_tokens: 12, output_tokens: 85 } } };
  const edit = (name) => [
    { toolUse: { name: 'Write', input: { file_path: `$cwd\${sep}${name}`, content: 'x\n' } } },
    { toolResult: { content: 'The file has been created.', output: { type: 'create', filePath: `$cwd\${sep}${name}`, content: 'x\n', structuredPatch: [], originalFile: null } } },
  ];
  const created = js({ created: TEAM.agents.map((agent) => ({ agentRef: `unimux:${agent.name}`, displayName: agent.displayName })) });
  const leads = [
    { text: 'Do sklepu proponuję trzech agentów: jednego do stron, jednego do testów i jednego do opisów.' },
    { toolUse: { name: 'mcp__unimux__unimux_more', input: { action: 'call', name: 'agents', arguments: TEAM } } },
    { sleepMs: 25000 }, { toolResult: { content: created } },
    { text: 'Zespół jest gotowy, rozdzielam pracę.' }, { sleepMs: 35000 }, end,
  ];
  const helps = [
    { toolUse: { name: 'Bash', input: { command: 'npm test', description: 'Uruchamia testy koszyka' } } }, { sleepMs: 40000 },
    { toolResult: { content: 'ok', output: { stdout: 'ok', stderr: '', interrupted: false } } },
    ...edit('koszyk.tsx'), ...edit('koszyk.test.ts'), { text: 'Koszyk działa, testy przechodzą.' }, end,
  ];
  writeFileSync(file, [
    { phase: 'turn', n: 1, steps: [{ prompt: 'ends', cases: { sklepu: leads, spokojnie: [{ sleepMs: 600000 }, end], '*': helps } }] },
    { phase: 'turn', n: '*', steps: [{ prompt: 'ends', cases: { dalej: [{ sleepMs: 600000 }, end], '*': [{ text: 'Koszyk jest gotowy. Zmiany są w dwóch plikach, testy przechodzą.' }, end] } }] },
  ].map(js).join('\n'));
}

/** The unimux tools with the token that the fake Claude of a process got: `call(args)` runs an action of `agents`. */
function toolsOf(argv) {
  const at = argv.indexOf('--mcp-config') + 1;
  assert(at > 0, 'the agent got no MCP servers');
  const text = argv[at].trimStart().startsWith('{') ? argv[at] : readFileSync(argv[at], 'utf8');
  const { url, headers } = JSON.parse(text).mcpServers.unimux;
  let [id, session] = [0, null];
  const post = async (method, params, isCall = true) => {
    const answer = await fetch(url, {
      method: 'POST', body: js({ jsonrpc: '2.0', ...(isCall && { id: ++id }), method, params }),
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', ...(session && { 'Mcp-Session-Id': session }) },
    });
    session = answer.headers.get('mcp-session-id') ?? session;
    const body = await answer.text();
    assert(answer.ok, `HTTP ${answer.status}: ${body}`);
    if (!isCall) return null;
    const messages = body.startsWith('{') ? [body] : body.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5));
    return messages.filter((message) => message.trim()).map((message) => JSON.parse(message)).find((message) => message.id === id);
  };
  let ready = null;
  return async (args) => {
    ready ??= post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.354' } })
      .then(() => post('notifications/initialized', {}, false));
    await ready;
    const { result, error } = await post('tools/call', { name: 'unimux_more', arguments: { action: 'call', name: 'agents', arguments: args } });
    const said = result?.content?.[0]?.text ?? js(error);
    return result && !result.isError ? JSON.parse(said) : { refused: said };
  };
}

async function check({ page, chat, ui, projectId, log }) {
  const processes = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.argv && !line.argv.includes('--version'));
  const theme = (name) => page.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, theme: ${js(name)} } } })), 0`);
  const shots = async (name) => {
    for (const look of ['light', 'dark']) {
      await theme(look);
      await waitFor(page, `matchMedia('(prefers-color-scheme: ${look})').matches || document.documentElement.dataset.theme === ${js(look)}`, 5000, `the theme ${look}`);
      // The new theme opens like a circle over the old one.
      await sleep(900);
      for (const size of [[1400, 900], [800, 700]]) await ui.shot(`${name}-${look}-${size[0]}`, size);
    }
  };
  const text = (selector) => page.evaluate(`document.querySelector(${js(selector)})?.innerText ?? ''`);
  const stripHas = (count) => waitFor(page, `document.querySelector(${js(tid('helper-strip-toggle'))})?.textContent.includes(${js(`: ${count}`)})`, 30000, `${count} agents in the strip`);

  await ui.openAgentMode();
  const offered = await waitFor(page, `(() => { const all = [...document.querySelectorAll(${js(`${tid('agent-main')} button`)})].map((el) => el.innerText).filter((text) => /Kierownik|Recenzent|Strony/.test(text)); return all.length ? all : null; })()`, 20000, 'the agents an empty app offers');
  assert(offered[0].includes('Kierownik'), `the first agent offered is ${js(offered)}`);
  await shots('1-pierwszy');
  await page.evaluate(`[...document.querySelectorAll(${js(`${tid('agent-main')} button`)})].find((el) => el.innerText.includes('Kierownik')).click()`);
  await sleep(800);
  if (await ui.has(tid('agent-new-create'))) await ui.click(tid('agent-new-create'));
  await ui.see(tid('chat-composer'), 'the chat of the new agent', 30000);
  await ui.see(tidStart('chat-starter-'), 'its templates');
  const starter = await page.evaluate(`[...document.querySelectorAll(${js(tidStart('chat-starter-'))})].find((el) => el.innerText.includes('Zbuduj mi zespół'))?.dataset.testid ?? null`);
  assert(starter, 'no template "Zbuduj mi zespół"');
  await shots('2-szablon');
  await ui.click(tid(starter));
  await waitFor(page, `document.querySelector(${js(tid('chat-composer'))})?.value.startsWith('Zbuduj mi zespół')`, 5000, 'the template in the field');
  console.log('ok "Kierownik" comes first, and its template fills the field');

  await page.evaluate(`(document.querySelector(${js(tid('chat-composer'))}).focus(), 0)`);
  await page.send('Input.insertText', { text: ' koszyk naszego sklepu' });
  await waitFor(page, `document.querySelector(${js(tid('chat-composer'))})?.value.endsWith('sklepu')`, 5000, 'the rest of the message');
  await ui.click(tid('chat-send'));
  const main = await ui.shown();
  await waitFor(page, `document.querySelector(${js(tid('chat-list'))})?.innerText.includes('trzech agentów')`, 30000, 'the plan');
  const mine = toolsOf(processes().at(-1).argv);
  let running = mine(TEAM);
  let request = await Promise.race([ui.request(), running.then((early) => { throw new Error(`the team was not asked about: ${js(early)}`); })]);
  const card = tid(`approval-card-${request}`);
  const asked = await text(card);
  assert(NAMES.every((name) => asked.includes(name)) && asked.includes('Sklep internetowy'), `the question: ${asked}`);
  assert(!asked.includes('Trzymaj się komponentów'), 'the instructions are folded');
  await shots('3-pytanie');
  await ui.click(`${tid('team-agent-shop-frontend')} button`);
  await waitFor(page, `document.querySelector(${js(card)})?.innerText.includes('Trzymaj się komponentów')`, 5000, 'the instructions');
  await shots('4-pytanie-otwarte');
  await ui.click(tid('approval-option-allowOnce'));
  let answer = await running;
  assert(answer.created?.length === 3, `the team: ${js(answer)}`);
  await waitFor(page, `document.querySelector(${js(tid('chat-list'))})?.innerText.includes('Zespół jest gotowy')`, 40000, 'the agents in the chat');
  await shots('5-zespol');
  console.log('ok a team is one question and a yes makes it');

  const start = (agent, prompt) => ({ action: 'start', agentRef: `unimux:${agent}`, prompt });
  const first = await mine(start('shop-frontend', 'Zbuduj koszyk.'));
  assert(first.threadId, `a start: ${js(first)}`);
  await sleep(1500);
  const child = toolsOf(processes().at(-1).argv);
  const second = await mine(start('shop-tests', 'Sprawdź koszyk.'));
  assert(second.threadId, `a start: ${js(second)}`);
  running = child(start('shop-copy', 'Napisz teksty przycisków.'));
  // An agent that was started itself starts another one: the user is asked, in its chat.
  await ui.openThread(first.threadId, 'unimux-shop-frontend');
  request = await ui.request(request);
  await ui.click(tid('approval-option-allowOnce'));
  const third = await running;
  assert(third.threadId, `a start of a helper: ${js(third)}`);
  await ui.openThread(main, 'unimux-kierownik');
  await stripHas(3);
  await ui.click(tid('helper-strip-toggle'));
  await ui.see(tid(`helper-strip-open-${third.threadId}`), 'the agent of the second level');
  await shots('6-pasek');
  await ui.click(tid(`helper-strip-stop-${first.threadId}`));
  await stripHas(1);
  console.log('ok the strip has every level, and stopping one takes those below it along');

  answer = await mine(start('shop-tests', 'Jeszcze raz.'));
  answer = answer.refused ? answer : await mine(start('shop-tests', 'I jeszcze raz.'));
  assert(answer.refused?.includes(`did ${MOST} tasks`), `the limit: ${js(answer)}`);
  await mine(start('shop-tests', 'Znowu.'));
  const limits = () => page.evaluate(`document.querySelector(${js(tid('chat-list'))}).innerText.split('ile mogą dla jednej prośby').length - 1`);
  await waitFor(page, `document.querySelector(${js(tid('chat-list'))}).innerText.includes('ile mogą dla jednej prośby')`, 10000, 'the notice');
  assert(await limits() === 1, `the notice stands ${await limits()} times`);
  await shots('7-limit');
  console.log('ok the limit for one message holds and is said once');

  // The turn that asked is over by itself, and the answers begin the next ones.
  await waitFor(page, `document.querySelector(${js(tid('chat-list'))}).innerText.includes('Koszyk jest gotowy')`, 90000, 'the answers and the report');
  await ui.gone(tid('helper-strip'), 'agents at work', 60000);
  await sleep(1500);
  await page.evaluate(`document.querySelector(${js(tid('chat-automatic-toggle'))})?.click()`);
  await waitFor(page, `document.querySelector(${js(tid('chat-list'))}).innerText.includes('koszyk.test.ts')`, 10000, 'the files in the answer');
  await shots('8-odpowiedzi');
  console.log('ok the answers name the files');

  const quiet = await chat.call('start', { projectId, provider: 'claude', permission: 'ask', title: 'Osobno', initialMessage: { text: 'pracuj spokojnie', attachments: [] } });
  await ui.say('Rób dalej');
  await sleep(1500);
  for (const agent of ['shop-frontend', 'shop-tests']) assert((await mine(start(agent, 'Popraw koszyk.'))).threadId, 'a new message, a new count');
  await stripHas(2);
  if (!(await ui.has(tid('helper-strip-stop-all')))) await ui.click(tid('helper-strip-toggle'));
  await ui.click(tid('helper-strip-stop-all'));
  await ui.gone(tid('helper-strip'), 'agents at work', 30000);
  const status = (id) => page.evaluate(`window.mc.chat.list({}).then((all) => (all.threads ?? all).find((t) => t.id === ${js(id)})?.status)`);
  assert(await status(quiet.thread.id) === 'working' && await status(main) === 'working', `the others: ${await status(quiet.thread.id)}, ${await status(main)}`);
  console.log('ok "stop all" ends the agents of this chat and nothing else');

  const team = { ...TEAM, name: 'Drugi', agents: TEAM.agents.map((agent) => ({ ...agent, name: `${agent.name}-2` })) };
  answer = await mine({ ...team, agents: [team.agents[0], { ...team.agents[1], permission: 'full' }] });
  assert(answer.refused?.includes('agents[1]'), `one wrong agent: ${js(answer)}`);
  answer = await mine({ ...team, agents: [team.agents[0], TEAM.agents[1]] });
  assert(answer.refused?.includes('exists already'), `one that is there: ${js(answer)}`);
  for (let i = 0; i < 2; i += 1) {
    running = mine(team);
    request = await ui.request(request);
    await ui.click(tid('approval-option-deny'));
    assert((await running).denied === true, 'the user said no');
    await ui.gone(tid(`approval-card-${request}`), 'the question');
  }
  answer = await mine(team);
  assert(answer.refused?.includes('no to two teams'), `the third team: ${js(answer)}`);
  assert(!existsSync(join(log, '..', 'data', 'agents', 'shop-frontend-2.md')), 'nothing was made');
  console.log('ok a wrong team asks nobody, and two refusals are the last word');
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-team-'));
  let child = null;
  try {
    const agentMode = { defaultPermission: 'auto', permissionChosen: true, caps: { perProject: 8, maxDepth: 2, perMinute: 60, perDay: 500, perRequest: MOST } };
    const seed = seedChatApp(scratch, { agentMode, settings: { language: 'pl', agentModeNoticeSeen: true, agentModeIntroDismissed: true } });
    const [scenario, log] = [join(scratch, 'team.jsonl'), join(scratch, 'fake.log')];
    writeScenario(scenario);
    const app = await startChatApp(seed, { env: { UNIMUX_FAKE_SCENARIO_FILE: scenario, UNIMUX_FAKE_LOG: log }, onChild: (c) => { child = c; } });
    await app.page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      await check({ ...app, projectId: seed.projectId, log });
    } catch (error) {
      await app.ui.shot('fail', [1400, 900]).catch(() => {});
      throw error;
    }
    for (const { id, status } of await app.page.evaluate(`window.mc.chat.list({}).then((all) => all.threads ?? all)`)) if (status === 'working') await app.chat.call('interrupt', id);
    assert(await quitApp({ child, evaluate: app.page.evaluate }), 'the app did not quit by itself');
    app.page.close();
    const after = realProfileMarkers().join('\n');
    assert(after === markers, `the real profile changed\nbefore:\n${markers}\nafter:\n${after}`);
  } finally {
    await killAppTreeAndWait(child);
    if (process.argv.includes('--keep')) console.error(`kept ${scratch}`);
    else removeScratch(scratch);
  }
  console.log('verify-team: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
