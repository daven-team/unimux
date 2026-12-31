// Phase `alerts` of scripts/verify-chat.mjs (1.3.0, plan 06 AG-7.5): the notifications of a chat thread while the app shows
// CLI mode: one for its finished turn, one for its approval request, none for a finished turn with that notification off.
//
// `checkAlerts(page)` needs the check build on a scratch data dir with one project, MC_FAKE_PROVIDERS and
// UNIMUX_FAKE_SCENARIO=slow-stream (the first turn must last until the app is back in CLI mode).
import { mainControl } from '../real-app.mjs';
import { sleep, waitFor } from '../tauri-app.mjs';
import { tid, tidStart } from '../testids.mjs';

const js = JSON.stringify;
const TITLE = 'Alerts of a chat thread';
/** Notifications wait a second for others. */
const BURST_MS = 1500;

export async function checkAlerts(page) {
  const main = await mainControl({ evaluate: page.evaluate });
  const element = (id) => `document.querySelector(${js(tid(id))})`;
  const click = async (id) => {
    await waitFor(page, `!!${element(id)} && !${element(id)}.disabled`, 30000, id);
    await page.evaluate(`(${element(id)}.click(), true)`);
  };
  const chat = async (method, ...args) => {
    const answer = await page.evaluate(`window.mc.chat.${method}(...${js(args)})`);
    if (answer?.ok === false) throw new Error(`chat.${method}: ${js(answer)}`);
    return answer;
  };
  const changeAlerts = (change) => page.evaluate(`(window.__mc.useStore.getState().update((s) => {
    const alerts = (${change})(s.settings.alerts);
    return { ...s, settings: { ...s.settings, alerts } };
  }), true)`);
  /** The one notification since the last look, or none when `body` is null. Its title says who and where. */
  const expectNotice = async (what, body) => {
    await sleep(BURST_MS);
    const notices = (await main.recorded('notify')).map(({ args }) => args[0]);
    const isRight = body === null ? notices.length === 0 : notices.length === 1 && notices[0].cellId === '' && /^.+ · .+$/.test(notices[0].title) && notices[0].body.startsWith(body);
    if (!isRight) throw new Error(`${what}: the notifications are ${js(notices)}`);
  };

  const before = await page.evaluate('window.__mc.useStore.getState().s.settings.alerts');
  // Only the notifications are checked; the machine that runs this stays silent.
  await changeAlerts(`(alerts) => ({
    ...alerts, enabled: true, quietHours: { ...alerts.quietHours, enabled: false },
    events: Object.fromEntries(Object.keys(alerts.events).map((event) => [event, { notify: true, sound: { kind: 'off' } }])),
  })`);
  await main.record(['notify']);
  await main.recorded('notify');

  await click('mode-switch-agent');
  // Right after the start nobody knows yet whether there are agents.
  await waitFor(page, `!!document.querySelector(${js(`${tidStart('agent-item-')}, ${tid('no-agents-yet')}`)})`, 30000, 'the agents in the list, or that there are none');
  await click('list-new');
  await click('list-new-chat-builtin-claude');
  await waitFor(page, `!!${element('chat-composer')}`, 15000, 'the composer');
  await page.evaluate(`(() => {
    const field = ${element('chat-composer')};
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${js(TITLE)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await click('chat-send');
  const id = await waitFor(page, `window.mc.chat.list().then((all) => all.find((t) => t.title === ${js(TITLE)} && t.status === 'working')?.id)`, 30000, 'the first turn');
  await click('mode-switch-cli');
  await waitFor(page, `${element('mode-switch-cli')}?.getAttribute('aria-checked') === 'true'`, 5000, 'CLI mode');

  /** `ready(events)` runs in the page on the newest events of the thread. */
  const until = (ready, label) => waitFor(page, `window.mc.chat.read(${js(id)}).then(({ page }) => (${ready})(page.events.map((e) => e.event)))`, 60000, label);
  const turnsEnded = (count) => until(`(events) => events.filter((e) => e.type === 'turnEnded').length === ${count}`, `the end of turn ${count}`);
  const send = (text) => chat('send', id, { text, attachments: [] }, 'queue');

  await turnsEnded(1);
  await expectNotice('a finished turn in CLI mode', 'The report goes on');

  await send('/scenario approval');
  const request = await until(`(events) => events.find((e) => e.type === 'approval')?.request`, 'the approval request');
  await expectNotice('an approval request in CLI mode', '');

  await changeAlerts('(alerts) => ({ ...alerts, events: { ...alerts.events, done: { ...alerts.events.done, notify: false } } })');
  // The open request holds the queue: it is answered first.
  await chat('respond', request.requestId, { optionId: request.options.find((o) => o.kind === 'allowOnce').id });
  await turnsEnded(2);
  await send('/scenario stream-text');
  await turnsEnded(3);
  await expectNotice('finished turns with their notification off', null);
  await changeAlerts(`() => (${js(before)})`);
}
