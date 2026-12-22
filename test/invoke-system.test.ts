// WebView2 runs every initialization script in subframes too, and Tauri counts the page scheme as a local origin: the only
// thing between an HTML page of the Dashboard and the commands of the window is the invoke key. Here Tauri's own first script
// runs, then ours, as in a window and as in a frame.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const SCRIPT = readFileSync('src-tauri/crates/unimux-app/src/invoke_system.js', 'utf8');
const KEY = 'k3y-of-this-run';

/** The first script of Tauri's `prepare_pending_webview` (tauri 2.13.0, src/manager/webview.rs). */
const TAURI_FIRST = `
  Object.defineProperty(window, 'isTauri', { value: true });
  if (!window.__TAURI_INTERNALS__) Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { plugins: {} } });`;

function documentOf(kind: 'window' | 'frame', fetchImpl: (...a: any[]) => Promise<unknown> = () => new Promise(() => undefined)) {
  const relayed = vi.fn();
  const fetched = vi.fn(fetchImpl);
  const window: any = { ipc: { postMessage: relayed } };
  window.top = kind === 'window' ? window : {};
  const run = (script: string) => new Function('window', 'fetch', 'Headers', 'console', script)(window, fetched, Headers, { warn: () => undefined });
  run(TAURI_FIRST);
  // What `tauri::Builder::invoke_system` does with the script.
  run(SCRIPT.replaceAll('__INVOKE_KEY__', JSON.stringify(KEY)));
  return { window, run, relayed, fetched, internals: window.__TAURI_INTERNALS__ };
}
const later = (internals: any) => {
  internals.convertFileSrc = (cmd: string, protocol: string) => `http://${protocol}.localhost/${encodeURIComponent(cmd)}`;
  internals.runCallback = vi.fn();
};
const message = (payload: unknown = { a: 1 }) => ({ cmd: 'mc_invoke', callback: 1, error: 2, payload, options: { headers: { 'X-Own': 'yes' } } });

describe('the invoke system in a frame', () => {
  it('leaves nothing that knows the key or could send a command', () => {
    const { window, internals, relayed, fetched } = documentOf('frame');
    expect(Object.getOwnPropertyNames(internals)).toEqual(['plugins']);
    expect(Object.getOwnPropertyNames(internals.plugins)).toEqual([]);
    expect(JSON.stringify(window)).not.toContain(KEY);
    expect(relayed).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });
  it('stops the scripts of Tauri that would add the rest', () => {
    const { run, internals } = documentOf('frame');
    for (const name of ['metadata', 'convertFileSrc', 'invoke', 'ipc', 'postMessage']) {
      expect(() => run(`Object.defineProperty(window.__TAURI_INTERNALS__, '${name}', { value: () => 1 })`), name).toThrow(TypeError);
      expect(name in internals, name).toBe(false);
    }
  });
});

describe('the invoke system in a window', () => {
  it('sends a command like the one of Tauri', async () => {
    const { internals, fetched } = documentOf('window', async () => new Response('{"ok":1}', { headers: { 'Tauri-Response': 'ok', 'Content-Type': 'application/json' } }));
    later(internals);
    internals.postMessage(message({ map: new Map([['a', 1]]), bytes: new Uint8Array([1, 2]), own: { __TAURI_TO_IPC_KEY__: () => 'x' } }));
    const [url, { method, body, headers }] = fetched.mock.calls[0];
    expect([url, method, body]).toEqual(['http://ipc.localhost/mc_invoke', 'POST', '{"map":{"a":1},"bytes":[1,2],"own":"x"}']);
    expect(Object.fromEntries(headers)).toEqual({ 'content-type': 'application/json', 'tauri-callback': '1', 'tauri-error': '2', 'tauri-invoke-key': KEY, 'x-own': 'yes' });
    await vi.waitFor(() => expect(internals.runCallback).toHaveBeenCalledWith(1, { ok: 1 }));
  });
  it('sends bytes as they are, and hands errors to the error callback', async () => {
    const { internals, fetched } = documentOf('window', async () => new Response('no', { headers: { 'Tauri-Response': 'error', 'Content-Type': 'text/plain' } }));
    later(internals);
    const bytes = new Uint8Array([1, 2]);
    internals.postMessage(message(bytes));
    expect(fetched.mock.calls[0][1].body).toBe(bytes);
    expect(fetched.mock.calls[0][1].headers.get('Content-Type')).toBe('application/octet-stream');
    await vi.waitFor(() => expect(internals.runCallback).toHaveBeenCalledWith(2, 'no'));
  });
  it('falls back to the message channel once the protocol failed', async () => {
    const { internals, fetched, relayed } = documentOf('window', async () => { throw new TypeError('blocked'); });
    later(internals);
    internals.postMessage(message());
    await vi.waitFor(() => expect(relayed).toHaveBeenCalledTimes(1));
    expect(JSON.parse(relayed.mock.calls[0][0])).toEqual({
      cmd: 'mc_invoke', callback: 1, error: 2, payload: { a: 1 }, options: { headers: { 'X-Own': 'yes' }, customProtocolIpcBlocked: true }, __TAURI_INVOKE_KEY__: KEY,
    });
    internals.postMessage(message());
    expect(relayed).toHaveBeenCalledTimes(2);
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});

describe('the scripts of the app windows', () => {
  const rust = (file: string) => readFileSync(`src-tauri/crates/unimux-app/src/${file}`, 'utf8');
  it('replaces the invoke system of the app', () => {
    expect(rust('main.rs')).toContain('.invoke_system(windows::INVOKE_SYSTEM)');
    expect(SCRIPT.match(/__INVOKE_KEY__/g)).toHaveLength(1);
  });
  it('is compared with the one of Tauri at every update of it', () => {
    // A new version: compare scripts/ipc-protocol.js and process-ipc-message-fn.js of tauri with invoke_system.js, and check
    // that no other script of prepare_pending_webview (src/manager/webview.rs) carries the invoke key. Then change this line.
    expect(readFileSync('src-tauri/Cargo.toml', 'utf8')).toContain('tauri = { version = "=2.13.0"');
  });
});
