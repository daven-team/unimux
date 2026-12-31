// The orchestration screens of the tour (scripts/screens/tour.mjs), on the Agent mode demo (agent-demo.mjs): routines with their
// runs, workflows with one that waits for an approval, and a conductor channel at work. The texts are Polish, like the demo's.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const js = JSON.stringify;

export const CHANNEL = 'kanal-sklep';
export const ROUTINE = 'rutyna-raport';
export const WORKFLOW = 'przeplyw-wydanie';
export const APPROVAL_RUN = 'uruchomienie-2';
const REVIEWER = 'unimux:recenzent';
const WRITER = 'unimux:dokumentalista';
const CLAUDE = 'builtin:claude';

/** The state settings and files of the routines, workflows and channels; `threadId` is a saved thread of the demo. */
export function writeOrchestration(dataDir, state, threadId) {
  const now = Date.now();
  state.settings.routinesEnabled = true;
  const automation = join(dataDir, 'automation');
  mkdirSync(join(automation, 'runs'), { recursive: true });

  const routine = (id, name, schedule, more = {}) => ({
    id, name, enabled: true, target: { kind: 'agent', agentRef: CLAUDE, projectId: 'atlas' }, prompt: `${name}.`, schedule, timezone: 'local',
    missedPolicy: 'skip', limitPolicy: 'waitForReset', quiet: false, maxRunsPerDay: 24, createdAt: now - 20 * DAY, updatedAt: now - 9 * DAY, ...more,
  });
  const run = (n, ago, status, more = {}) => ({ id: `bieg-${n}`, routineId: ROUTINE, dueAt: now - ago, startedAt: now - ago, endedAt: now - ago + 4 * MIN, status, ...more });
  writeFileSync(join(automation, 'routines.json'), js({
    version: 1, enabledAt: now - 10 * DAY, starts: {},
    routines: [
      routine(ROUTINE, 'Poranny raport sprzedaży', { kind: 'weekdays', time: '08:30' }, { prompt: 'Przygotuj raport sprzedaży z wczoraj. Porównaj go z poprzednim tygodniem i wypisz trzy najważniejsze zmiany.' }),
      routine('rutyna-zaleznosci', 'Przegląd zależności', { kind: 'weekly', day: 1, time: '07:00' }, { target: { kind: 'agent', agentRef: REVIEWER, projectId: 'atlas' }, timezone: 'America/New_York' }),
      routine('rutyna-zwroty', 'Nowe zwroty', { kind: 'interval', minutes: 120, anchor: now - 9 * DAY }, { target: { kind: 'cell', projectId: 'atlas', profileId: state.profiles[0].id, cellMode: 'reuse' }, quiet: true }),
      routine('rutyna-kopia', 'Kopia ustawień sklepu', { kind: 'monthly', day: 1, time: '22:00' }, { enabled: false }),
    ],
    runs: [
      run(1, 4 * DAY, 'completed', { threadId }),
      run(2, 3 * DAY, 'skipped', { reason: 'missed' }),
      run(3, 2 * DAY, 'noUpdate', { threadId }),
      run(4, DAY, 'failed', { reason: 'Skrypt nie powiódł się.' }),
      run(5, 3 * HOUR, 'completed', { threadId }),
      { id: 'bieg-6', routineId: 'rutyna-zwroty', dueAt: now - 5 * MIN, startedAt: now - 5 * MIN, endedAt: now - 5 * MIN, status: 'sent' },
    ],
  }));

  const steps = [
    { kind: 'prompt', id: 'k-przeglad', title: 'Przegląd zmian', target: { kind: 'agent', agentRef: REVIEWER }, template: 'Przejrzyj zmiany od ostatniego wydania {{wersja}} i oceń ryzyko.', outputs: 'ryzyko: niskie|wysokie\npodsumowanie?: text' },
    { kind: 'branch', id: 'k-ryzyko', title: 'Czy ryzyko jest wysokie?', expr: 'ryzyko == "wysokie"', thenSteps: [
      { kind: 'approval', id: 'k-zgoda', title: 'Zgoda na wydanie', text: 'Ryzyko jest {{ryzyko}}: {{podsumowanie}} Wydać wersję {{wersja}}?' },
    ], elseSteps: [
      { kind: 'notify', id: 'k-bez-ryzyka', title: '', text: 'Wydanie {{wersja}} bez dodatkowej zgody.' },
    ] },
    { kind: 'prompt', id: 'k-opis', title: 'Opis zmian', target: { kind: 'agent', agentRef: WRITER }, template: 'Napisz opis zmian wersji {{wersja}}.', outputs: '' },
    { kind: 'notify', id: 'k-koniec', title: 'Powiadomienie', text: 'Wersja {{wersja}} jest gotowa.' },
  ];
  const workflow = (id, name, trigger, more = {}) => ({ id, name, projectId: 'atlas', version: 1, steps, trigger, inputs: [], updatedAt: now - 3 * DAY, ...more });
  const release = workflow(WORKFLOW, 'Wydanie sklepu', 'manual', { version: 3, inputs: ['wersja'] });
  writeFileSync(join(automation, 'workflows.json'), js({
    version: 1,
    workflows: [
      release,
      workflow('przeplyw-zwroty', 'Sprawdzenie zwrotów po raporcie', `routine:${ROUTINE}`, { steps: [steps[0], steps[3]] }),
    ],
    history: { [WORKFLOW]: [{ ...release, version: 2, updatedAt: now - 8 * DAY }, { ...release, version: 1, updatedAt: now - 12 * DAY }] },
  }));
  const done = (stepId, ago, more = {}) => ({ stepId, status: 'completed', startedAt: now - ago, endedAt: now - ago + MIN, notified: false, ...more });
  const summary = 'zmienia się sposób zapisu cen, a stare zamówienia trzeba przeliczyć.';
  const vars = { wersja: '2.4', ryzyko: 'wysokie', podsumowanie: summary };
  const review = (ago) => [done('k-przeglad', ago, { output: { ryzyko: 'wysokie', podsumowanie: summary } }), done('k-ryzyko', ago - MIN, { output: true })];
  const question = `Ryzyko jest wysokie: ${summary} Wydać wersję 2.4?`;
  const runs = [
    { runId: 'uruchomienie-1', status: 'stopped', cursor: [1, 0, 0], startedAt: now - 2 * DAY, endedAt: now - 2 * DAY + 10 * MIN,
      log: [...review(2 * DAY), { stepId: 'k-zgoda', status: 'rejected', startedAt: now - 2 * DAY + 2 * MIN, endedAt: now - 2 * DAY + 10 * MIN, notified: true, output: question, note: 'Najpierw kopia bazy.' }] },
    { runId: APPROVAL_RUN, status: 'waitingApproval', cursor: [1, 0, 0], currentStep: 'k-zgoda', startedAt: now - 14 * MIN,
      log: [...review(14 * MIN), { stepId: 'k-zgoda', status: 'running', startedAt: now - 12 * MIN, notified: true, output: question }] },
  ];
  for (const r of runs) {
    writeFileSync(join(automation, 'runs', `${r.runId}.json`), js({
      version: 1, workflowId: WORKFLOW, workflowVersion: 3, projectId: 'atlas', steps, vars, retryUsed: false, resent: false, threadIds: { [REVIEWER]: threadId }, ...r,
    }));
  }

  writeFileSync(join(dataDir, 'chat', 'channels.json'), js({ version: 1, channels: [
    { id: CHANNEL, name: 'Sklep 2.4', projectId: 'atlas', leadAgentRef: CLAUDE, memberAgentRefs: [REVIEWER, WRITER], maxParallel: 2, maxAutoAssignmentsPerRequest: 8 },
  ] }));
}

/** The screens, made with the steps of agent-demo.mjs. */
export function orchestrationScreens({ screen, openPage, settingsSection, openSettingsPage, toAgent, sleep, q, has, tid, tidStart }) {
  const openSchedule = (app) => openPage(app, 'workflows', tid(`routine-row-${ROUTINE}`));
  const openWorkflows = (app) => openPage(app, 'workflows', tid(`workflow-row-${WORKFLOW}`));
  const historyToggle = tid(`routine-open-${ROUTINE}`);
  const isHistoryOpen = `${q(historyToggle)}?.getAttribute('aria-expanded') === 'true'`;
  const editRoutine = async (app) => {
    await openSchedule(app);
    await app.click(tid(`routine-menu-${ROUTINE}`));
    await app.until(has(tid('routine-menu-edit')), 'the menu of the routine');
    await app.click(tid('routine-menu-edit'));
    await app.until(has(tid('dialog-routine')), 'the routine editor');
    await app.parkMouse();
    await sleep(500);
  };
  const cancel = (id) => async (app) => { if (await app.evaluate(has(tid(id)))) await app.click(tid(id)); };
  const openChannelView = async (app) => {
    await toAgent(app);
    await app.click(tid(`channel-item-${CHANNEL}`));
    await app.until(has(tid(`conductor-header-${CHANNEL}`)), 'the lead of the channel');
    if (!(await app.evaluate(has('[data-testid^="conductor-request-"]')))) {
      await app.setValue(tid('chat-composer'), '@wszyscy Przygotujcie wydanie 2.4: przegląd zmian i opis dla klientów.');
      await app.click(tid('chat-send'));
      await app.until(`${has(tid('conductor-member-unimux-recenzent'))} && ${has(tid('conductor-member-unimux-dokumentalista'))}`, 'the members at work');
      await sleep(4000);
    }
    await app.parkMouse();
    await sleep(500);
  };
  return [
    screen('schedule', async (app) => {
      await openSchedule(app);
      if (await app.evaluate(isHistoryOpen)) await app.click(historyToggle);
      await sleep(300);
    }),
    screen('schedule-history', async (app) => {
      await openSchedule(app);
      if (!(await app.evaluate(isHistoryOpen))) await app.click(historyToggle);
      await app.until(has(tidStart('routine-history-run-')), 'the runs');
      await app.parkMouse();
      await sleep(300);
    }),
    screen('schedule-editor', editRoutine, cancel('right-panel-close')),
    screen('schedule-editor-end', async (app) => {
      await editRoutine(app);
      if (!(await app.evaluate(has(tid('routine-quiet'))))) await app.click(tid('routine-more'));
      await app.until(has(tid('routine-quiet')), 'the rest of the form');
      await app.evaluate(`(${q(tid('routine-quiet'))}.scrollIntoView({ block: 'end' }), true)`);
      await sleep(300);
    }, cancel('right-panel-close')),
    screen('workflows', async (app) => { await openWorkflows(app); await sleep(300); }),
    screen('workflows-approval', async (app) => {
      await openWorkflows(app);
      // The run that waits is open by itself.
      const card = tidStart(`workflow-approval-${APPROVAL_RUN}`);
      await app.until(has(card), 'the approval');
      await app.evaluate(`(${q(card)}.scrollIntoView({ block: 'center' }), true)`);
      await app.parkMouse();
      await sleep(300);
    }),
    screen('workflows-editor', async (app) => {
      await openWorkflows(app);
      await app.click(tid(`workflow-menu-${WORKFLOW}`));
      await app.until(has(tid('workflow-menu-edit')), 'the menu of the workflow');
      await app.click(tid('workflow-menu-edit'));
      await app.until(has(tid('workflow-editor')), 'the workflow editor');
      await app.parkMouse();
      await sleep(500);
    }, cancel('workflow-cancel-edit')),
    screen('conductor', openChannelView),
    screen('conductor-menu', async (app) => {
      await toAgent(app);
      await app.evaluate(`(() => {
        const el = ${q(tid(`channel-item-${CHANNEL}`))}, r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10 }));
        return true;
      })()`);
      await app.until(has(tid('channel-menu-lead')), 'the menu of the channel');
      await app.click(tid('channel-menu-lead'));
      await app.until(has(tidStart('channel-lead-')), 'who can lead the channel');
      await sleep(400);
    }, async (app) => {
      // The menu of the leads, then the one of the group.
      for (let i = 0; i < 2; i++) await app.key('Escape');
    }),
    screen('settings-dashboard', async (app) => { await toAgent(app); await openSettingsPage(app, 'scripts'); await sleep(500); }),
    screen('settings-caps', async (app) => {
      await toAgent(app);
      // The limits have rows only for a user who had changed them.
      await app.evaluate(`(window.__mc.useStore.getState().update((st) => ({ ...st, settings: { ...st.settings, agentMode: { ...st.settings.agentMode, caps: { perProject: 4, maxDepth: 1, perMinute: 3, perDay: 40 } } } })), true)`);
      await settingsSection(app, 'advanced');
      await app.until(has('[data-settings-row="advanced.leftovers"] [aria-expanded]'), 'the other changed settings');
      await app.click('[data-settings-row="advanced.leftovers"] [aria-expanded]');
      await app.until(has('[data-settings-row="advanced.capsPerDay"]'), 'the limits');
      await app.evaluate(`(${q('[data-settings-row="advanced.capsPerDay"]')}.scrollIntoView({ block: 'end' }), true)`);
      await sleep(500);
    }),
    screen('stop-all', async (app) => {
      await toAgent(app);
      await app.evaluate('(window.__mc.useStore.getState().setUi({ palette: true }), true)');
      await app.until(has(tid('palette-item')), 'the palette');
      await app.insertText('zatrzymaj agentów');
      await app.until(`${q(tid('palette-item'))}?.textContent.includes('Zatrzymaj agentów')`, 'the row that stops them');
      await app.key('Enter');
      await app.until(has(tid('confirm-ok')), 'the question');
      await app.parkMouse();
      await sleep(400);
    }, cancel('confirm-cancel')),
  ];
}
