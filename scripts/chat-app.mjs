// The app with Agent mode on and the fake provider CLIs, for the scripts that drive `window.mc.chat` in the real app
// (verify-chat-backend.mjs, perf-chat.mjs): the check build on a scratch data dir and home with one empty project, and
// everything the page's `chat` port brings kept in `window.__chatBatches` as `{ at, seq, threads }` (`at` in ms of the page).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProvidersDir } from './fake-providers.mjs';
import { connectPage, freePort, launchApp, waitFor } from './tauri-app.mjs';

const js = JSON.stringify;
export const PROJECT_ID = 'chat';

/** Makes the folders and the saved state in `scratch`; `agentMode`: the settings that differ from the defaults. */
export function seedChatApp(scratch, { agentMode = {} } = {}) {
  const dataDir = join(scratch, 'data');
  const project = join(scratch, 'project');
  for (const dir of [dataDir, project]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: PROJECT_ID,
    projects: [{ id: PROJECT_ID, name: 'Chat check', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
      cells: [{ id: 'chat-cell', name: 'Shell', profileId: 'shell' }],
    }] }],
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
    snippets: [], presets: [],
    settings: { language: 'en', fontSize: 13, shell: process.platform === 'win32' ? 'cmd' : 'zsh', lastProfileId: 'shell', backgroundLoad: 'off', agentMode },
  }));
  return { scratch, dataDir, project };
}

/** Runs before the page's own scripts: the port arrives once per page load. */
const KEEP_BATCHES = `(() => {
  window.__chatBatches = [];
  window.addEventListener('message', (e) => {
    const port = e.source === window && e.data === 'mc:chat-port' && e.ports[0];
    if (!port) return;
    port.addEventListener('message', (m) => window.__chatBatches.push({ at: performance.now(), ...m.data }));
    port.start();
    window.__chatPort = true;
  });
})()`;

/** Starts the app on `seed` and waits until its page can chat; `onChild` gets the process before anything can fail. */
export async function startChatApp(seed, { env = {}, onChild = () => {} } = {}) {
  const fakes = await fakeProvidersDir();
  const port = await freePort();
  const child = launchApp({
    dataDir: seed.dataDir, scratch: seed.scratch, port,
    extraEnv: { MC_FEATURES: 'agentMode=on', MC_FAKE_PROVIDERS: fakes, ...env },
  });
  onChild(child);
  const page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: KEEP_BATCHES });
  await page.send('Page.reload');
  await waitFor(page, 'window.__chatPort === true && window.__mc?.useStore?.getState?.().ready === true', 60000, 'the chat port of the page');
  return { child, page, chat: chatOf(page) };
}

/** `window.mc.chat` from here. `call` throws the error of an answer that is not `ok`. */
function chatOf(page) {
  const call = async (method, ...args) => {
    const answer = await page.evaluate(`window.mc.chat.${method}(...${js(args)})`);
    if (answer?.ok === false) throw new Error(`chat.${method}: ${js(answer)}`);
    return answer;
  };
  return {
    call,
    /** A new thread of `provider`, shown in this window: only the shown thread streams its text. */
    async thread(provider, { visible = true } = {}) {
      const { thread } = await call('start', { projectId: PROJECT_ID, provider, permission: 'ask' });
      if (visible) await call('visible', thread.id);
      return thread.id;
    },
    send: (thread, text, mode = 'queue') => call('send', thread, { text, attachments: [] }, mode),
    /** Where the batches are now: events are looked for from here on. */
    mark: () => page.evaluate('window.__chatBatches.length'),
    /** The events of `thread` since `mark`, once `ready(events)` (a function that runs in the page) is true. */
    async until(thread, mark, ready, label, timeoutMs = 30000) {
      const events = `window.__chatBatches.slice(${mark}).flatMap((b) => b.threads).filter((t) => t.threadId === ${js(thread)}).flatMap((t) => t.events)`;
      return waitFor(page, `(() => { const events = ${events}; return (${ready})(events) ? events : null; })()`, timeoutMs, label);
    },
  };
}
