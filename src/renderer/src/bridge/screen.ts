// window.mc of the picture of the screen: the same methods as mc.ts over the same transport, without a port and without files.
// The guard in Rust refuses the page everything beside its own list (unimux-ipc/src/guard.rs). Built on its own as a classic
// script like mc.ts (vite.bridge.ts).
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { createMcApi } from './mcApi';
import { createTauriTransport, type BootInfo } from './transport';

const boot: BootInfo = (window as { __MC_BOOT__?: BootInfo }).__MC_BOOT__ ?? { platform: 'win32', windowsBuild: 0, label: 'screen-0' };
const current = getCurrentWebviewWindow();

const transport = createTauriTransport(boot, {
  invoke: (command, args, options) => invoke(command, args, options),
  listen: (event, cb) => current.listen(event, (e) => cb(e.payload)),
  log: (message) => console.warn(`[mc] ${message}`),
  storage: null,
  newSession: () => crypto.randomUUID(),
});
window.mc = createMcApi(transport);
window.addEventListener('pagehide', (e) => { if (!e.persisted) transport.dispose(); });
