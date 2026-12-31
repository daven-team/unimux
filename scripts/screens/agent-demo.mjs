// The Agent mode screens of the tour (scripts/screens/tour.mjs): the demo workspace with saved threads, own agents, skills and
// MCP servers, and the fake provider CLIs in place of the real ones. The texts are Polish: the screenshots are for the checks of
// the Polish UI. The app runs on a copy of the demo data, so the CLI screens never see any of it.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { STORE, closeRight, openRight } from '../demo-workspace.mjs';
import { seedTrust } from '../chat-seed.mjs';
import { fakeProvidersDir } from '../fake-providers.mjs';
import { bridgeCall } from '../real-app.mjs';
import { tid, tidStart } from '../testids.mjs';
import { orchestrationScreens, writeOrchestration } from './orchestration-demo.mjs';

const js = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (selector) => `document.querySelector(${js(selector)})`;
const has = (selector) => `!!${q(selector)}`;

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** The session of the thread with the full conversation: the fake answers a resumed session with a request. */
const CART = '0c1a7e00-0000-4000-8000-000000000001';
const CART_SESSION = '0c1a7e00-0000-4000-8000-0000000000aa';
const PAYMENTS = '0c1a7e00-0000-4000-8000-000000000002';
const thread = (n) => `0c1a7e00-0000-4000-8000-${String(n).padStart(12, '0')}`;

const DIFF = `@@ -12,5 +12,8 @@ export function parsePrice(input) {
   const cents = Math.round(Number(input.replace(',', '.')) * 100);
   if (Number.isNaN(cents)) throw new RangeError('Nieprawidłowa cena: ' + input);
-  return cents; // brak sprawdzenia, czy kwota jest ujemna
+  if (cents < 0) {
+    throw new RangeError('Cena nie może być ujemna: ' + input);
+  }
+  return cents;
 }
`;
const TEST_DIFF = `@@ -30,3 +30,8 @@ test('formatuje cenę', () => {
   assert.equal(formatPrice(79), '$79');
 });
+
+test('odrzuca ujemną cenę', () => {
+  assert.throws(() => parsePrice('-1'), RangeError);
+  assert.throws(() => parsePrice('-0,01'), RangeError);
+});
`;
const ANSWER = `Funkcja \`parsePrice\` przepuszcza kwoty ujemne, bo sprawdza tylko, czy wynik jest liczbą. Dopiszę warunek i test.

| Wejście | Teraz | Po zmianie |
| --- | --- | --- |
| \`12,50\` | 1250 | 1250 |
| \`-1\` | -100 | błąd |
| \`abc\` | błąd | błąd |

\`\`\`js
export function parsePrice(input) {
  const cents = Math.round(Number(input.replace(',', '.')) * 100);
  if (Number.isNaN(cents)) throw new RangeError('Nieprawidłowa cena: ' + input);
  return cents;
}
\`\`\`

Kolejność prac:

1. warunek w \`src/catalog.mjs\`
2. test dla kwot ujemnych
3. **cały zestaw testów**
`;

const USAGE = { inputUncached: 1200, inputCached: 38_400, cacheWrite5m: 2100, cacheWrite1h: null, output: 1850, reasoning: null };

const MODELS = { claude: 'claude-sonnet-5-5', codex: 'gpt-5.6-codex', gemini: 'gemini-3-pro', opencode: 'glm-5' };

/** Writes the log of a thread and gives its row of the index. `turns` are lists of `{ user }` and item bodies. */
export function writeThread(dataDir, cwd, t, turns) {
  const dir = join(dataDir, 'chat', 'threads');
  mkdirSync(dir, { recursive: true });
  const lines = [];
  const updatedAt = Date.now() - (t.age ?? MIN);
  let at = updatedAt - turns.length * 90_000;
  const add = (event) => lines.push(js({ seq: lines.length + 1, at, event }));
  turns.forEach(({ user, items, status = { status: 'completed' }, model = MODELS[t.provider], costUsd = 0.62 }, i) => {
    const turnId = `${t.id}:${i + 1}`;
    add({ type: 'turnStarted', turnId, origin: 'user' });
    add({ type: 'userMessage', itemId: `${turnId}:0`, text: user, attachments: [] });
    items.forEach((body, n) => {
      at += 4000;
      add({ type: 'itemCompleted', item: { id: `${turnId}:${n + 1}`, turnId, startedAt: at - 3000, endedAt: at, ...body } });
    });
    if (costUsd !== null) add({ type: 'usage', turnId, model, tokens: USAGE, reportedCostUsd: costUsd, source: 'result', costUsd, costSource: 'reported' });
    add({ type: 'turnEnded', turnId, status, durationMs: 72_000 });
    at += 5000;
  });
  writeFileSync(join(dir, `${t.id}.jsonl`), `${lines.join('\n')}\n`);
  const { age: _, ...own } = t;
  return {
    agentRef: `builtin:${t.provider}`, projectId: 'atlas', cwd, titleSource: 'user', model: null, permission: 'ask', status: 'stopped',
    createdAt: updatedAt - HOUR, updatedAt, archived: false, unread: 0, needsYou: false, costUsd: turns.reduce((sum, x) => sum + (x.costUsd === undefined ? 0.62 : x.costUsd ?? 0), 0) || null, tokens: USAGE, ...own,
  };
}

const say = (text) => ({ kind: 'agentMessage', text });
const read = (path) => ({ kind: 'toolCall', server: null, name: 'Read', inputSummary: path, resultSummary: '64 linie', isError: false });
const short = (user, answer, more = {}) => [{ user, items: [say(answer)], costUsd: 0.31, ...more }];

function writeThreads(dataDir, cwd) {
  const threads = [
    writeThread(dataDir, cwd, { id: CART, provider: 'claude', title: 'Walidacja cen w koszyku', providerSessionId: CART_SESSION, age: 2 * MIN }, [
      { user: 'Sprawdź, czy koszyk przyjmuje ujemne ceny, i popraw to razem z testem.', costUsd: 1.22, items: [
        { kind: 'reasoning', text: 'Najpierw zajrzę do funkcji, która czyta cenę, a potem do jej testów.' },
        read('src/catalog.mjs'), read('test/catalog.test.mjs'),
        say(ANSWER),
        { kind: 'command', command: 'npm test', cwd, exitCode: 1, durationMs: 4200, outputTail: '✔ filtruje po nazwie (1.2 ms)\n✔ formatuje cenę (0.4 ms)\n✖ odrzuca ujemną cenę (0.9 ms)\n\nℹ tests 3\nℹ pass 2\nℹ fail 1\n' },
        { kind: 'fileChange', changes: [
          { path: 'src/catalog.mjs', kind: 'edit', unifiedDiff: DIFF, stats: { added: 4, removed: 1 }, truncated: false },
          { path: 'test/catalog.test.mjs', kind: 'edit', unifiedDiff: TEST_DIFF, stats: { added: 5, removed: 0 }, truncated: false },
        ] },
        say('Warunek i test są gotowe, cały zestaw przechodzi (4 z 4).'),
      ] },
    ]),
    writeThread(dataDir, cwd, { id: thread(3), provider: 'claude', title: 'Migracja cen do groszy', unread: 1, age: 18 * MIN }, short('Przenieś ceny z kwot dziesiętnych na grosze.', 'Gotowe: zmieniłem 3 pliki, testy przechodzą.')),
    writeThread(dataDir, cwd, { id: thread(4), provider: 'claude', title: 'Opis zmian do wydania', age: 26 * HOUR }, short('Napisz opis zmian do wydania 2.4.', 'Opis jest w pliku CHANGELOG.md.')),
    writeThread(dataDir, cwd, { id: thread(5), provider: 'claude', title: 'Porządki w stylach', archived: true, age: 6 * DAY }, short('Usuń nieużywane style.', 'Usunąłem 14 reguł.')),
    writeThread(dataDir, cwd, { id: thread(6), provider: 'claude', title: 'Nazwy kategorii', archived: true, age: 9 * DAY }, short('Ujednolić nazwy kategorii.', 'Nazwy są wspólne dla sklepu i API.')),
    writeThread(dataDir, cwd, { id: PAYMENTS, provider: 'codex', title: 'Testy modułu płatności', age: 32 * MIN }, [
      { user: 'Dopisz testy modułu płatności. Zacznij od planu.', costUsd: null, items: [
        { kind: 'plan', steps: [{ text: 'Przejrzeć moduł płatności', status: 'done' }, { text: 'Dopisać testy zwrotów', status: 'inProgress' }, { text: 'Uruchomić cały zestaw', status: 'pending' }] },
        { kind: 'webSearch', query: 'node test runner mock timers', results: [{ title: 'Test runner | Node.js', url: 'https://nodejs.org/api/test.html' }] },
        { kind: 'toolCall', server: 'docs', name: 'search', inputSummary: 'zwroty częściowe', resultSummary: 'Serwer nie odpowiada', isError: true },
        { kind: 'subagent', name: 'Recenzent', description: 'Przegląd testów zwrotów', status: 'done' },
        { kind: 'command', command: 'node --test test/payments.test.mjs', cwd, exitCode: 0, durationMs: 2300, outputTail: '✔ zwrot częściowy (2.1 ms)\n✔ zwrot całości (0.8 ms)\n' },
        say('Testy zwrotów są gotowe. Został jeszcze cały zestaw.'),
      ] },
      { user: 'Uruchom cały zestaw.', costUsd: null, status: { status: 'failed', kind: 'process-exited', message: 'codex app-server exited with code 1' }, items: [say('Uruchamiam testy.')] },
    ]),
    writeThread(dataDir, cwd, { id: thread(7), provider: 'gemini', title: 'Dokumentacja API', unread: 3, age: 41 * MIN }, short('Opisz publiczne funkcje katalogu.', 'Dopisałem 12 przykładów do README.')),
    writeThread(dataDir, cwd, { id: thread(8), provider: 'opencode', title: 'Aktualizacja zależności', age: 3 * HOUR }, short('Podnieś zależności do najnowszych wersji.', 'Podniosłem 5 pakietów.')),
    writeThread(dataDir, cwd, { id: thread(9), provider: 'claude', agentRef: 'unimux:recenzent', title: 'Przegląd filtrów', projectId: 'design', age: 5 * HOUR }, short('Przejrzyj filtry.', 'Nie widzę błędów.')),
  ];
  writeFileSync(join(dataDir, 'chat', 'threads.json'), js({ version: 1, threads }));
}

/** What the fake Claude does: a resumed session asks for a command, one with a chosen model asks a question, the others write. */
function writeScenario(file) {
  const end = { end: { usage: { input_tokens: 12, cache_read_input_tokens: 2400, cache_creation_input_tokens: 300, output_tokens: 85 }, costUsd: 0.0125 } };
  const allowed = (steps) => ({ mcp: { tool: 'approval' }, branch: '/behavior', cases: { allow: steps, deny: [{ toolResult: { content: '$answer', isError: true } }, { text: 'Dobrze, zostawiam to.' }] } });
  const command = [
    { text: 'Zostały testy w przeglądarce. Uruchamiają lokalny serwer, więc proszę o zgodę.' },
    { toolUse: { name: 'Bash', input: { command: 'npm run test:e2e -- --project=cart', description: 'Testy koszyka w przeglądarce' } } },
    allowed([{ toolResult: { content: 'ok', output: { stdout: 'ok', stderr: '', interrupted: false } } }, { text: 'Testy przechodzą.' }]),
  ];
  const question = [
    { text: 'Mogę zapisać raport na dwa sposoby.' },
    { toolUse: { name: 'AskUserQuestion', input: { questions: [
      { question: 'W jakim formacie zapisać raport?', header: 'Format', multiSelect: false, options: [{ label: 'CSV', description: 'Jeden plik, otworzy go każdy arkusz' }, { label: 'XLSX', description: 'Arkusz z formatowaniem kwot' }] },
    ] } } },
    allowed([{ toolResult: { content: '$answer' } }, { text: 'Zapisuję.' }]),
  ];
  const report = 'Zbieram dane do raportu. Najpierw **zamówienia z ostatniego tygodnia**, potem zwroty, a na końcu porównanie z poprzednim tygodniem. ';
  const writing = [{ rate: 6 }, { text: `## Raport tygodniowy\n\n${report.repeat(12)}`, chunks: 200 }];
  // The later turns of the thread with the question: `LIVE_APPROVALS`.
  const fields = [{ toolUse: { name: 'Bash', input: { command: 'npm run dev -- --port 5180', description: 'Podgląd sklepu do sprawdzenia koszyka', timeout: 600000, run_in_background: true, env: { SKLEP_BAZA: 'kopia-robocza', SKLEP_JEZYK: 'pl' } } } }, allowed([])];
  const long = [{ toolUse: { name: 'Bash', input: { command: LONG_COMMAND, description: 'Przeliczenie starych zamówień' } } }, allowed([])];
  const turn = (n, withModel) => js({ phase: 'turn', n, steps: [
    { flag: '--resume', cases: { present: command, absent: [{ flag: '--model', cases: { present: withModel, absent: writing } }] } }, end,
  ] });
  writeFileSync(file, `${turn(2, fields)}\n${turn(3, long)}\n${turn('*', question)}\n`);
}

/** Over 4000 characters: the card shows a part of it first. */
const LONG_COMMAND = `node scripts/recalculate.mjs --od 2026-01-01 --do 2026-12-31 ${Array.from({ length: 220 }, (_, i) => `--zamowienie=ZAM-${String(20417 + i * 7)}`).join(' ')} && npm run report`;

const PAGE = 'strona-sprzedaz';
/** A page as an agent would write it: static it shows the table, running it also draws the bars with the colours of the theme. */
const HTML_PAGE = `<!doctype html><meta charset="utf-8"><style>
body { margin: 0; padding: 20px; background: var(--surface-page, #14161a); color: var(--text-primary, #e8eaed); font: 13px/1.5 var(--font-ui, sans-serif); }
table { border-collapse: collapse; } td, th { padding: 6px 14px 6px 0; border-bottom: 1px solid var(--border-subtle, #333); text-align: left; }
.bar { height: 10px; border-radius: 3px; background: var(--chart-1, #888); }
</style><h2>Sprzedaż według kategorii</h2><table><tr><th>Kategoria</th><th>Zamówienia</th><th>Udział</th></tr>
<tr><td>Kuchnia</td><td>184</td><td data-share="46"></td></tr><tr><td>Biuro</td><td>121</td><td data-share="30"></td></tr><tr><td>Ogród</td><td>96</td><td data-share="24"></td></tr></table>
<script>
addEventListener('message', (e) => { for (const [name, value] of Object.entries(e.data?.vars ?? {})) document.documentElement.style.setProperty(name, value); });
for (const td of document.querySelectorAll('[data-share]')) { const bar = document.createElement('div'); bar.className = 'bar'; bar.style.width = td.dataset.share * 5 + 'px'; td.append(bar); }
</script>`;

/** The dashboard of the demo: a card of every kind that shows data, one with a script that failed, and an HTML page. */
function writeDashboard(dataDir) {
  const own = { ownerKind: 'agent', ownerId: 'builtin:claude', projectId: 'atlas', updatedAt: Date.now() - 4 * MIN };
  const cards = [
    { id: 'zamowienia', title: 'Zamówienia dzisiaj', request: 'Pokaż liczbę zamówień.', size: 'small', body: { kind: 'stat', value: 128, caption: 'od północy', change: { text: '+12%', direction: 'up', tone: 'ok' }, trend: [82, 91, 88, 104, 99, 117, 128] } },
    { id: 'testy', title: 'Testy', request: 'Pokaż stan testów.', size: 'small', body: { kind: 'stat', value: '46 z 48', progress: { value: 46, max: 48, shape: 'bar' } } },
    { id: 'sklep', title: 'Sklep', request: 'Najważniejsze liczby sklepu.', size: 'wide', body: { kind: 'numbers', items: [{ label: 'Przychód', value: '12 480 zł', caption: 'dzisiaj' }, { label: 'Zwroty', value: 3 }, { label: 'Koszyki', value: 41 }] } },
    { id: 'zwroty', title: 'Zwroty do sprawdzenia', request: 'Lista zwrotów.', size: 'large', refresh: { argv: ['node', 'scripts/returns.mjs'], everySeconds: 1800, parse: 'json' }, failures: 1, lastRefresh: { at: Date.now() - 6 * MIN, ok: false, kind: 'exit', message: 'exit 1' }, body: { kind: 'table', columns: ['Numer', 'Klient', 'Kwota'], rows: [['R-1041', 'Biuro Nowak', '249,00 zł'], ['R-1042', 'Sklep Zielony', '79,00 zł'], ['R-1043', 'Pracownia 12', '1 120,00 zł']] } },
    { id: 'notatka', title: 'Na dziś', request: 'Plan dnia.', size: 'large', body: { kind: 'text', markdown: '1. Sprawdzić **zwroty**\n2. Wydać wersję 2.4\n3. Opisać zmiany w `CHANGELOG.md`' } },
  ].map((card, position) => ({ ...own, position, ...card }));
  mkdirSync(join(dataDir, 'dashboard'), { recursive: true });
  writeFileSync(join(dataDir, 'dashboard', 'dashboard-v1.json'), js({ version: 1, revision: 1, cards, pages: [{ ...own, id: PAGE, title: 'Sprzedaż', kind: 'html', content: HTML_PAGE, rev: 1 }] }));
}

export const AGENT = (name, description, provider, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}unimux:\n  provider: ${provider}\n---\n`;
export const SKILL = (name, description, body) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

/** Seeds the copy of the demo data and gives the variables the app starts with (`ScreenDef.prepare`). */
export async function prepareAgentDemo(ws) {
  const dataDir = join(ws.root, 'agent-data');
  // Without the browser's own files: it holds some of them for a moment after the app quit.
  cpSync(ws.data, dataDir, { recursive: true, filter: (from) => basename(from) !== 'webview2' });
  const stateFile = join(dataDir, 'state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  Object.assign(state.settings, {
    appMode: 'agent', agentModeNoticeSeen: true, agentModeIntroDismissed: true, sidePanels: { ...state.settings.sidePanels },
    agentMode: { openThreads: [CART, PAYMENTS, thread(3)] },
    providers: Object.fromEntries(['claude', 'codex', 'gemini', 'opencode', 'cursor'].map((id) => [id, { enabled: true }])),
    mcpServers: [
      { id: 'srv-docs', name: 'docs', transport: 'http', url: 'https://docs.example.com/mcp', secretEnv: ['DOCS_TOKEN'], headersFromEnv: [{ header: 'Authorization', env: 'DOCS_TOKEN' }], enabled: true, scope: {} },
      { id: 'srv-shop', name: 'shop-db', transport: 'stdio', command: 'npx', args: ['-y', '@example/shop-db-mcp'], enabled: true, scope: { projects: ['atlas'] } },
      { id: 'srv-old', name: 'browser', transport: 'stdio', command: 'npx', args: ['-y', '@example/browser-mcp'], enabled: false, scope: {} },
    ],
  });
  seedTrust(dataDir, ws.project);
  writeThreads(dataDir, ws.project);
  writeOrchestration(dataDir, state, thread(4));
  writeFileSync(stateFile, js(state));
  writeDashboard(dataDir);

  const agents = join(dataDir, 'agents');
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, 'recenzent.md'), `${AGENT('recenzent', 'Sprawdza zmiany przed połączeniem gałęzi.', 'claude', 'model: sonnet\n')}Przeglądasz zmiany w kodzie.\n\n- Najpierw błędy, potem styl.\n- Każdą uwagę poprzyj numerem linii.\n`);
  writeFileSync(join(agents, 'dokumentalista.md'), `${AGENT('dokumentalista', 'Pisze i poprawia dokumentację.', 'codex')}Piszesz krótko i prosto.\n`);
  // One of the project's own agents, on a provider that never asks: it is not started.
  mkdirSync(join(ws.project, '.claude', 'agents'), { recursive: true });
  writeFileSync(join(ws.project, '.claude', 'agents', 'tester.md'), `${AGENT('tester', 'Uruchamia testy sklepu.', 'pi')}Uruchamiasz testy i opisujesz błędy.\n`);
  for (const [dir, name, description] of [
    [join(ws.project, '.claude', 'skills'), 'wydanie', 'Przygotowuje wydanie: wersja, opis zmian i znacznik.'],
    [join(ws.project, '.claude', 'skills'), 'przeglad-cen', 'Sprawdza ceny w katalogu i zaokrąglenia.'],
    [join(ws.home, '.claude', 'skills'), 'opis-zmian', 'Pisze opis zmian na podstawie historii gita.'],
  ]) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'SKILL.md'), SKILL(name, description, '1. Przeczytaj historię od ostatniego znacznika.\n2. Zapisz zmiany w CHANGELOG.md.'));
  }
  // The fake Claude resumes a session only when its transcript exists.
  const transcripts = join(ws.home, '.claude', 'projects', 'agent-demo');
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(join(transcripts, `${CART_SESSION}.jsonl`), '{}\n');
  const scenario = join(ws.root, 'agent-demo.jsonl');
  writeScenario(scenario);
  return { MC_DATA_DIR: dataDir, MC_FAKE_PROVIDERS: await fakeProvidersDir(), UNIMUX_FAKE_SCENARIO_FILE: scenario };
}

// ── steps ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const live = { question: null, report: null, approvals: null };

export async function toAgent(app) {
  const button = tid('mode-switch-agent');
  await app.until(has(button), 'the mode switch');
  if (!(await app.evaluate(`${q(button)}.getAttribute('aria-checked') === 'true'`))) await app.click(button);
  const tile = tid('rail-tile-agents');
  await app.until(has(tile), 'the rail of Agent mode');
  await app.until(has(tid('agent-main')), 'the workspace of Agent mode');
  // The tile, not the list: the list is loaded later, and a click on the open panel's tile closes it.
  if (!(await app.evaluate(`${q(tile)}.getAttribute('aria-pressed') === 'true'`))) await app.click(tile);
  await app.until(`${has(tid('agent-main'))} && ${has(tid('list-new'))}`, 'Agent mode');
}

export const chat = async (app, method, ...args) => {
  const answer = await app.evaluate(`window.mc.chat.${method}(...${js(args)})`);
  if (answer?.ok === false) throw new Error(`chat.${method}: ${js(answer)}`);
  return answer;
};

/** The live threads: one that waits for a permission with two messages in its queue, one with a question and one that writes. */
async function startLive(app) {
  if (live.question) return;
  const input = (text) => ({ text, attachments: [] });
  await chat(app, 'send', CART, input('Uruchom jeszcze testy w przeglądarce.'), 'queue');
  await app.until(`window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(CART)}).needsYou)`, 'the request for a command');
  await chat(app, 'send', CART, input('Dopisz też przypadki dla kwoty 0 i bardzo dużych liczb'), 'queue');
  await chat(app, 'send', CART, input('Na koniec przygotuj krótki opis zmian do pull requestu'), 'queue');
  live.question = (await chat(app, 'start', { projectId: 'atlas', provider: 'claude', model: 'sonnet', permission: 'ask', title: 'Eksport raportu', initialMessage: input('Dodaj eksport raportu sprzedaży.') })).thread.id;
  live.report = (await chat(app, 'start', { projectId: 'atlas', provider: 'claude', permission: 'auto', title: 'Raport tygodniowy', initialMessage: input('Przygotuj raport tygodniowy.') })).thread.id;
  await app.until(`window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(live.question)}).needsYou)`, 'the question');
}

/** A thread of its own that waits with the command of its turn `n`: 2 has more fields than the command, 3 is a very long one. */
async function openApproval(app, n) {
  const input = (text) => ({ text, attachments: [] });
  const waits = (yes) => app.until(`window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(live.approvals?.id)}).needsYou === ${yes})`, `the request of turn ${n}`);
  if (!live.approvals) {
    const { thread: { id } } = await chat(app, 'start', { projectId: 'atlas', provider: 'claude', model: 'opus', permission: 'ask', title: 'Podgląd i przeliczenie', initialMessage: input('Przygotuj podgląd sklepu.') });
    live.approvals = { id, turn: 1 };
    await waits(true);
  }
  while (live.approvals.turn < n) {
    await chat(app, 'interrupt', live.approvals.id);
    await waits(false);
    await chat(app, 'send', live.approvals.id, input('Dalej.'), 'queue');
    await waits(true);
    live.approvals.turn++;
  }
  await openThread(app, live.approvals.id);
}

/** A new chat with an agent from "+" on top of the list. */
async function newChat(app, agent = 'builtin-claude') {
  await toAgent(app);
  await app.click(tid('list-new'));
  await app.until(has(tid(`list-new-chat-${agent}`)), 'the agent under "+"');
  await app.click(tid(`list-new-chat-${agent}`));
}

export async function openThread(app, id, agent = 'builtin-claude') {
  await toAgent(app);
  // It has a row of its own while it needs the user or has news, else it stands behind "Wątki (n)" or is the main chat.
  const row = tid(`thread-item-${id}`);
  const agentRow = tid(`agent-item-${agent}`);
  await app.until(has(`${row}, ${agentRow}`), 'the agent in the list');
  // Of the ones that need the user only the first have a row until the rest is asked for.
  if (!(await app.evaluate(has(row))) && await app.evaluate(has(tid('needs-more')))) {
    await app.click(tid('needs-more'));
    await sleep(200);
  }
  if (!(await app.evaluate(has(row)))) {
    await app.click(agentRow);
    await sleep(300);
    const isMain = await app.evaluate(`${q('[data-testid="chat-view"]')}?.dataset.threadId === ${js(id)}`);
    if (!isMain && !(await app.evaluate(has(row))) && await app.evaluate(has(tid('thread-older-toggle')))) await app.click(tid('thread-older-toggle'));
  }
  if (await app.evaluate(has(row))) await app.click(row);
  await app.until(`${has(tidStart(`chat-row-${id}`))}`, 'the messages');
  await app.parkMouse();
  await sleep(700);
}

/** Opens or folds the steps of every finished turn of the shown thread; each of them is one row until then. */
export async function showSteps(app, isOpen = true) {
  const toggles = `${tid('chat-work-toggle')}[aria-expanded="${!isOpen}"]`;
  await app.evaluate(`(document.querySelectorAll(${js(toggles)}).forEach((el) => el.click()), true)`);
  await app.until(`!${has(toggles)}`, isOpen ? 'the open steps' : 'the folded steps');
  await sleep(200);
}
const foldSteps = (app) => showSteps(app, false);

/** Opens the last changed file among the open steps, and only the step that has it. */
export async function openDiff(app) {
  const isFound = await app.evaluate(`(async () => {
    const wait = () => new Promise((done) => setTimeout(done, 100));
    for (const step of [...document.querySelectorAll(${js(tidStart('chat-step-toggle-'))})].reverse()) {
      const isOpen = step.getAttribute('aria-expanded') === 'true';
      if (!isOpen) step.click();
      await wait();
      const file = ${q(tid('chat-diff-toggle-0'))};
      if (file) {
        if (file.getAttribute('aria-expanded') !== 'true') file.click();
        file.scrollIntoView({ block: 'center' });
        return true;
      }
      if (!isOpen) step.click();
    }
    return false;
  })()`);
  if (!isFound) throw new Error('no step changed a file');
  await app.until(has(tid('git-diff-line')), 'the diff');
}

export const scrollTo = (app, top) => app.evaluate(`(${q(tid('chat-list'))}.scrollTop = ${top}, true)`);
const closeMenu = (app) => app.key('Escape');

async function settingsSection(app, section) {
  await app.click(tid('titlebar-settings'));
  await app.until(has(tid(`settings-section-${section}`)), 'the settings page');
  await app.click(tid(`settings-section-${section}`));
  await app.parkMouse();
}

/** A list of a section of the settings, on the page of its row. */
async function openSettingsPage(app, row, section = 'advanced') {
  await settingsSection(app, section);
  const button = `[data-settings-row="${section}.${row}"] button`;
  await app.until(has(button), `the row ${row}`);
  await app.click(button);
  await app.parkMouse();
}

export async function openPage(app, id, ready) {
  await toAgent(app);
  const tile = tid(`rail-tile-${id}`);
  if (!(await app.evaluate(has(tile)))) {
    await app.click(tid('rail-more'));
    await app.until(has(tid(`rail-more-${id}`)), 'the "..." menu');
    // A click on the row or the tile of the page in front would close it; the "..." tile closes the menu.
    const isCurrent = await app.evaluate(`${q(tid(`rail-more-${id}`))}.getAttribute('aria-current') === 'true'`);
    await app.click(tid(isCurrent ? 'rail-more' : `rail-more-${id}`));
  } else if (!(await app.evaluate(`${q(tile)}.getAttribute('aria-pressed') === 'true'`))) await app.click(tile);
  await app.until(has(ready), `the page ${id}`);
  await app.parkMouse();
  await sleep(800);
}

/** The page of the agents and skills at one of its halves. */
async function openReady(app, half) {
  await openPage(app, 'skills', tid('skills-page'));
  await app.click(tid(`ready-tab-${half}`));
  await app.parkMouse();
  await sleep(400);
}

/** Answers a call of the chat with `answer` until `restoreChat`: the paths in the pictures are not those of this computer. */
const fakeChat = (app, method, answer) => app.evaluate(`((window.__tourChat ??= {}).${method} ??= window.mc.chat.${method}, window.mc.chat.${method} = async () => (${js(answer)}), true)`);
const restoreChat = (app) => app.evaluate('(Object.assign(window.mc.chat, window.__tourChat), delete window.__tourChat, true)');

/** The question about a folder, asked for the first message of a thread. */
async function askTrust(app, folder) {
  await fakeChat(app, 'start', { ok: false, code: 'folderUntrusted', folder });
  await newChat(app);
  await app.setValue(tid('chat-composer'), 'Sprawdź, dlaczego testy nie przechodzą.');
  await app.click(tid('chat-send'));
  await app.until(has(tid('folder-trust-path')), 'the question about the folder');
  await app.parkMouse();
  await sleep(400);
}
async function endTrust(app) {
  if (await app.evaluate(has(tid('first-send-later')))) await app.click(tid('first-send-later'));
  await restoreChat(app);
  await sleep(300);
  await app.setValue(tid('chat-composer'), '');
}

const emit = (app, event, payload) => bridgeCall(app.evaluate, 'emit', { event, args: [payload], label: 'main' });

const SKILL_DIFF = `--- a/SKILL.md
+++ b/SKILL.md
@@ -3,4 +3,5 @@
 description: Przygotowuje wydanie: wersja, opis zmian i znacznik.
 ---
 
-1. Przeczytaj historię od ostatniego znacznika.
+1. Przeczytaj historię od ostatniego znacznika i pomiń zmiany, które dotyczą tylko testów, bo użytkownik ich nie zobaczy.
+2. Zapytaj o numer wersji.
`;
const RETURNS_SCRIPT = `import { open } from './lib/db.mjs';

const db = open();
const rows = await db.query('select id, client, amount from returns where checked = false order by created_at desc limit 50');
console.log(JSON.stringify({ kind: 'table', columns: ['Numer', 'Klient', 'Kwota'], rows: rows.map((r) => [r.id, r.client, r.amount]) }));
`;

const dashboardScreen = (name, open, close) => ({ ...screen(name, open, close), name, feature: 'dashboard' });
const screen = (name, open, close) => ({ name: `agent-${name}`, mode: 'agent', feature: 'agentMode', prepare: prepareAgentDemo, open, ...(close ? { close } : {}) });

/** What an agent asks for with the unimux tools, as the core sends it. */
const confirmScreen = (name, question) => screen(name, async (app) => {
  await toAgent(app);
  await emit(app, 'mcp:confirm', { id: 'tour-confirm', cell: 'readme-claude-coordinator', cellName: 'Claude Code', cellColor: '#d97757', ...question });
  await app.until(has(tid('dialog-mcp-app-allow')), 'the question');
  await sleep(300);
}, (app) => emit(app, 'mcp:confirm', { id: 'tour-confirm', done: true }));

const consentScreen = (name, question) => dashboardScreen(name, async (app) => {
  await toAgent(app);
  await emit(app, 'dashboard:consent', { id: 'tour-consent', subject: 'card:zwroty', reason: 'new', ownerLabel: 'Claude Code', cardId: 'zwroty', cardTitle: 'Zwroty do sprawdzenia', everySeconds: 1800, interpreter: 'C:/Program Files/nodejs/node.exe', projectRoot: 'C:/Projekty/atlas', uncoveredFolders: [], ...question });
  await app.until(`${has(tid('consent-allow'))} && !${q(tid('consent-allow'))}.disabled`, 'the question about the script');
  await sleep(300);
}, (app) => emit(app, 'dashboard:consent', { id: 'tour-consent', done: true }));
const scriptFile = (path, text) => ({ path, text, bytes: Buffer.byteLength(text), truncated: false, binary: false });

/** @type {import('./tour.d.mts').ScreenDef[]} */
export const AGENT_SCREENS = [
  screen('start', async (app) => {
    // A project without threads.
    await app.evaluate(`(window.__mc.actions.switchProject('api'), true)`);
    await toAgent(app);
    await app.parkMouse();
    await sleep(500);
  }, (app) => app.evaluate(`(window.__mc.actions.switchProject('atlas'), true)`)),
  screen('list', async (app) => {
    await toAgent(app);
    await app.until(has(tid('agent-item-builtin-gemini')), 'the row of Gemini');
    await app.click(tid('agent-item-builtin-gemini'));
    await app.until(`${has(tidStart(`chat-row-${thread(7)}`))}`, 'the thread of Gemini');
    await app.parkMouse();
    await sleep(500);
  }),
  screen('draft', async (app) => {
    await newChat(app);
    await app.parkMouse();
    await sleep(500);
  }),
  screen('chat-top', async (app) => { await startLive(app); await openThread(app, CART); await scrollTo(app, 0); await sleep(400); }),
  screen('chat', async (app) => { await startLive(app); await openThread(app, CART); await scrollTo(app, 1e6); await sleep(400); }), // `chat-top` left it at its top
  screen('chat-diff', async (app) => {
    await startLive(app);
    await openThread(app, CART);
    await showSteps(app);
    await openDiff(app);
    await sleep(500);
  }, foldSteps),
  screen('question', async (app) => { await startLive(app); await openThread(app, live.question); }),
  screen('streaming', async (app) => { await startLive(app); await openThread(app, live.report); }),
  screen('cards', async (app) => { await openThread(app, PAYMENTS, 'builtin-codex'); await showSteps(app); await scrollTo(app, 0); await sleep(400); }, foldSteps),
  screen('failed', async (app) => { await openThread(app, PAYMENTS, 'builtin-codex'); }),
  screen('menu-permission', async (app) => { await openThread(app, CART); await app.click(tid('chat-header-menu')); await app.click(tid('chat-permission')); await sleep(200); }, closeMenu),
  screen('menu-model', async (app) => {
    // Models come from the session, so a live one is in front.
    await startLive(app);
    await openThread(app, live.question);
    await app.until(has(tid('chat-model')), 'the model picker');
    await app.click(tid('chat-model'));
    await app.until(has(tid('model-picker')), 'the list of models');
    await sleep(200);
  }, closeMenu),
  screen('menu-header', async (app) => { await openThread(app, CART); await app.click(tid('chat-header-menu')); await sleep(200); }, closeMenu),
  screen('details', async (app) => { await openThread(app, CART); await openRight(app, 'agent'); await sleep(400); }, closeRight),
  screen('needs-you', async (app) => {
    await startLive(app);
    // What a hook of a CLI cell reports: one agent asks, one is done, one waits for its limit.
    const at = Date.now();
    await bridgeCall(app.evaluate, 'emit', { event: 'detach:wait', args: ['readme-claude-coordinator', { kind: 'question', since: at - 6 * MIN }] });
    await bridgeCall(app.evaluate, 'emit', { event: 'detach:wait', args: ['readme-codex-review', { kind: 'done', since: at - 25 * MIN }] });
    await bridgeCall(app.evaluate, 'emit', { event: 'detach:wait', args: ['readme-claude-frontend', { kind: 'limit', error: 'usage-limit', since: at - 30 * MIN }] });
    await toAgent(app);
    await app.until(`${has(tid('needs-group'))} && ${has(tid('need-cell-readme-claude-coordinator'))}`, 'who needs the user');
    await app.parkMouse();
    await sleep(500);
  }),
  screen('new-agent', async (app) => {
    await toAgent(app);
    await app.click(tid('list-new-agent'));
    await app.until(has(tid('agent-new-ready-organizer')), 'the page of a new agent');
    await app.click(tid('agent-new-ready-organizer'));
    await app.parkMouse();
    await sleep(600);
  }, (app) => app.click(tid('agent-item-unimux-recenzent'))),
  screen('editor', async (app) => {
    await toAgent(app);
    await app.evaluate(`(() => {
      const el = ${q(tid('agent-item-unimux-recenzent'))}, r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10 }));
      return true;
    })()`);
    await app.until(has(tid('agent-menu-open')), 'the menu of the agent');
    await app.click(tid('agent-menu-open'));
    await app.until(has(tid('agent-panel-advanced')), 'the agent in the right panel');
    await app.click(tid('agent-panel-advanced'));
    await app.click(tid('agent-panel-editor'));
    await app.until(has(tid('agent-editor')), 'the agent editor');
    await sleep(1000);
  }, async (app) => { if (await app.evaluate(has(tid('agent-editor-cancel')))) await app.click(tid('agent-editor-cancel')); }),
  screen('ready-agents', (app) => openReady(app, 'agents')),
  screen('skills', (app) => openReady(app, 'skills')),
  screen('mcp-servers', (app) => openPage(app, 'mcpServers', tid('mcp-servers-page'))),
  screen('settings', async (app) => { await toAgent(app); await settingsSection(app, 'chat'); await sleep(500); }),
  // The change an agent asks for, as the core sends it.
  screen('confirm-diff', async (app) => {
    await toAgent(app);
    await emit(app, 'mcp:confirm', { id: 'tour-confirm', cell: 'readme-claude-coordinator', cellName: 'Claude Code', cellColor: '#d97757', actionKey: 'zmienić umiejętność {target}, której używają też inni agenci', target: 'wydanie', diff: SKILL_DIFF });
    await app.until(`${has(tid('mcp-app-diff'))} && ${has(tid('git-diff-line'))}`, 'the diff in the question');
    await sleep(300);
  }, (app) => emit(app, 'mcp:confirm', { id: 'tour-confirm', done: true })),
  confirmScreen('confirm-full', {
    actionKey: 'zmienić harmonogram {target}, w którym profil {profile} ma pełny dostęp i po którym rusza przepływ pracy z pełnym dostępem agenta ({workflows})', target: 'Nowe zwroty',
    params: { profile: 'Claude bez pytania', workflows: 'Sprawdzenie zwrotów po raporcie, Wydanie sklepu' },
    prompt: 'Sprawdź nowe zwroty i odpisz klientom.', input: { action: 'update', routineId: 'rutyna-zwroty', enabled: true, schedule: { kind: 'interval', minutes: 30 } },
  }),
  screen('approval-fields', (app) => openApproval(app, 2)),
  screen('approval-long', (app) => openApproval(app, 3)),
  screen('trust', (app) => askTrust(app, { path: 'C:/Projekty/sklep-www', files: ['.mcp.json'] }), endTrust),
  screen('trust-long', (app) => askTrust(app, {
    path: 'C:/Projekty/klienci/pracownia-ceramiki-i-szkla-artystycznego/sklep-internetowy/aplikacje/panel-administracyjny',
    files: ['.claude/settings.json', '.claude/settings.local.json', '.claude/settings.zespol.json', '.mcp.json', '.codex/', '.cursor/', '.gemini/', '.pi/', 'opencode.json',
      'C:/Projekty/klienci/pracownia-ceramiki-i-szkla-artystycznego/.claude/settings.json', 'C:/Projekty/klienci/pracownia-ceramiki-i-szkla-artystycznego/.mcp.json'],
  }), endTrust),
  screen('refused', async (app) => {
    await newChat(app, 'project-atlas-tester');
    await app.setValue(tid('chat-composer'), 'Uruchom testy koszyka.');
    await app.click(tid('chat-send'));
    await sleep(1500);
  }, (app) => app.setValue(tid('chat-composer'), '')),
  screen('settings-trusted', async (app) => {
    await fakeChat(app, 'trustedFolders', ['C:/Projekty/atlas', 'C:/Projekty/klienci/pracownia-ceramiki-i-szkla-artystycznego/sklep-internetowy/aplikacje/panel-administracyjny', 'D:/Praca/raporty']);
    await toAgent(app);
    await openSettingsPage(app, 'trustedFolders');
    await app.until(has(tid('trusted-folder')), 'the trusted folders');
    await sleep(500);
  }, restoreChat),
  screen('settings-consents', async (app) => {
    const place = { projectId: 'atlas', root: 'C:/Projekty/atlas', at: 1 };
    await fakeChat(app, 'consents', [
      { ...place, id: 'c1', kind: 'commands', rule: 'npm run', folder: '.' },
      { ...place, id: 'c2', kind: 'command', command: 'docker compose -f docker/compose.dev.yml up --build --wait sklep baza kolejka && node scripts/przelicz-koszyki.mjs --od 2026-01-01', shell: 'posix', folder: 'serwer' },
      { ...place, id: 'c3', kind: 'edits' },
      { ...place, id: 'c4', kind: 'tool', provider: 'claude', tool: 'mcp__baza__query', name: 'baza: query' },
    ]);
    await toAgent(app);
    await openSettingsPage(app, 'consents', 'chat');
    await app.until(has(tid('consent')), 'the remembered consents');
    await sleep(500);
  }, restoreChat),
  consentScreen('consent-folder', { argv: ['node', 'scripts/returns.mjs', '--szablony', 'szablony/zwroty'], files: [scriptFile('scripts/returns.mjs', RETURNS_SCRIPT)], uncoveredFolders: ['szablony/zwroty'] }),
  consentScreen('consent-command', { argv: ['node', '--version'], files: [] }),
  consentScreen('consent', {
    reason: 'changed', argv: ['node', 'scripts/returns.mjs', '--od', 'ostatni tydzień'],
    files: [scriptFile('scripts/returns.mjs', RETURNS_SCRIPT), scriptFile('scripts/lib/db.mjs', 'export const open = () => new URL(process.env.SHOP_DB);\n')],
  }),
  dashboardScreen('dashboard', async (app) => {
    await openPage(app, 'dashboard', tid('dashboard-tab-cards'));
    await app.click(tid('dashboard-tab-cards'));
    await sleep(500);
  }),
  dashboardScreen('dashboard-html', async (app) => {
    await openPage(app, 'dashboard', tid(`dashboard-tab-${PAGE}`));
    await app.click(tid(`dashboard-tab-${PAGE}`));
    await app.until(`${has(tid('dashboard-page-run'))} || ${has(tid('dashboard-page-stop'))}`, 'the page');
    if (await app.evaluate(has(tid('dashboard-page-run')))) await app.click(tid('dashboard-page-run'));
    await app.until(`${q(tid('dashboard-page-frame'))}?.getAttribute('sandbox') === 'allow-scripts'`, 'the running page');
    await app.parkMouse();
    await sleep(800);
  }),
  ...orchestrationScreens({ screen, openPage, settingsSection, openSettingsPage, toAgent, sleep, q, has, tid, tidStart }),
];

/** Agent mode in front again, nothing over it. */
export async function resetAgentView(app) {
  // Escape in a request of an agent would answer it.
  await app.evaluate('(document.activeElement?.blur(), true)');
  for (let i = 0; i < 3; i++) await app.key('Escape');
  await app.evaluate(`${STORE}.setUi({ palette: false, modal: null, dialog: null }), true`);
  await app.evaluate(`(${q(`${tid('settings-screen')}:not([hidden]) ${tid('settings-close')}`)}?.click(), true)`);
  await app.parkMouse();
}
