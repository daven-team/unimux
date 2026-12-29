// The interface of another build in a running check app: with MC_UI_DIR=<a folder made by `npm run build:ui`> every script that
// drives the check build shows the pages of that folder instead of the embedded ones, so a change of the renderer can be seen
// in the real app without a new Rust build. Only for looking and for quick checks: the policy of the pages is not applied to them.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const done = new Set();

/** The file of `dir` a page of the app asks for with `url`, or null when it is not one of the interface. */
export function uiFile(dir, url) {
  const { hostname, pathname } = new URL(url);
  if (hostname === 'desk.localhost') dir = join(dir, 'desk');
  else if (!/^(tauri\.)?localhost$/.test(hostname)) return null;
  const file = normalize(join(resolve(dir), decodeURIComponent(pathname === '/' ? '/index.html' : pathname)));
  return file.startsWith(resolve(dir) + sep) && existsSync(file) && statSync(file).isFile() ? file : null;
}

/** The pages over the screen get their picture once: loaded again they would stay empty. They are always the ones of the build. */
export const canLoadAgain = (url) => !/\/screen\.html$/.test(new URL(url).pathname);

/** Gives the page behind `debuggerUrl` the interface of MC_UI_DIR (once for each page) and loads it again. Nothing without it. */
export async function freshUi(debuggerUrl, dir = process.env.MC_UI_DIR) {
  if (!dir || done.has(debuggerUrl)) return;
  done.add(debuggerUrl);
  const socket = new WebSocket(debuggerUrl);
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; });
  let id = 0;
  const waiting = new Map();
  const send = (method, params = {}) => new Promise((ok) => { waiting.set(++id, ok); socket.send(JSON.stringify({ id, method, params })); });
  let loaded;
  const isLoaded = new Promise((ok) => { loaded = ok; });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { waiting.get(message.id)?.(message.result); waiting.delete(message.id); return; }
    if (message.method === 'Page.loadEventFired') loaded();
    if (message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    const file = request.method === 'GET' ? uiFile(dir, request.url) : null;
    if (!file) { void send('Fetch.continueRequest', { requestId }); return; }
    void send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: TYPES[extname(file)] ?? 'application/octet-stream' }, { name: 'Cache-Control', value: 'no-store' }], body: readFileSync(file).toString('base64') });
  };
  await send('Page.enable');
  // A reload before the first page is there would load about:blank.
  const address = async () => (await send('Runtime.evaluate', { expression: 'location.href' })).result.value;
  let url = await address();
  for (let i = 0; i < 100 && url === 'about:blank'; i++) { await new Promise((r) => setTimeout(r, 100)); url = await address(); }
  if (!canLoadAgain(url)) { socket.close(); return; }
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://tauri.localhost/*' }, { urlPattern: '*://desk.localhost/*' }, { urlPattern: 'tauri://localhost/*' }] });
  await send('Page.reload', { ignoreCache: true });
  await isLoaded;
}
