// window.mc of the small chat on the desktop: the same methods as mc.ts over the same transport, but only the `chat` port. The
// guard in Rust refuses it everything beside its own list (unimux-ipc/src/guard.rs), so nothing here has to. Built on its own
// as a classic script like mc.ts (vite.bridge.ts).
import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { createMcApi } from './mcApi';
import { createWebView2FilePaths, type WebView2Host } from './filePaths';
import { createTauriTransport, type BootInfo } from './transport';

const boot: BootInfo = (window as { __MC_BOOT__?: BootInfo }).__MC_BOOT__ ?? { platform: 'win32', windowsBuild: 0, label: 'desk-chat' };
const current = getCurrentWebviewWindow();
const webview = (window as { chrome?: { webview?: WebView2Host } }).chrome?.webview;
const newSession = () => crypto.randomUUID();

const transport = createTauriTransport(boot, {
  invoke: (command, args, options) => invoke(command, args, options),
  listen: (event, cb) => current.listen(event, (e) => cb(e.payload)),
  log: (message) => console.warn(`[mc] ${message}`),
  storage: null,
  newSession,
  pathsForFiles: webview?.postMessageWithAdditionalObjects ? createWebView2FilePaths(webview, newSession) : undefined,
});
window.mc = createMcApi(transport);
window.addEventListener('pagehide', (e) => { if (!e.persisted) transport.dispose(); });

/** The page listens for the port once its modules ran, so it is given then (`mc:chat-port`, as in the main window). */
async function attachChatPort(): Promise<void> {
  const pair = new MessageChannel();
  const channel = new Channel<unknown>();
  channel.onmessage = (message) => pair.port2.postMessage(message instanceof ArrayBuffer ? new Uint8Array(message) : message);
  await invoke('mc_port_attach', { kind: 'chat', channel, attach: newSession() });
  pair.port2.start();
  if (document.readyState !== 'complete') await new Promise((loaded) => window.addEventListener('load', loaded, { once: true }));
  window.postMessage('mc:chat-port', '*', [pair.port1]);
}
attachChatPort().catch((error: unknown) => console.warn(`[mc] chat port: ${JSON.stringify(error)}`));
