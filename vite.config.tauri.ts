// The renderer build of the Tauri app (1.2.0):
// the same React UI from src/renderer, with
// - window.mc over Tauri (src/renderer/src/bridge/mc.ts) loaded BEFORE the app (vite.bridge.ts);
// - the meta CSP removed (Tauri applies `app.security.csp` from tauri.conf.json and adds its IPC sources);
// - the update splash page (resources/update-splash) copied in for the update windows, with the font of the app;
// - output in out/tauri-renderer (frontendDist), dev server on 5174 (devUrl).
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { inlineLimit, tauriBridge } from './vite.bridge';
import { facePace, facePictures } from './vite.faces';
import { splitMessages } from './vite.messages';
import { newsNotes } from './vite.news';

const outDir = resolve(__dirname, 'out/tauri-renderer');

function updateSplash(): Plugin {
  return {
    name: 'mc-update-splash',
    apply: 'build',
    closeBundle() {
      const page = resolve(outDir, 'update-splash');
      cpSync(resolve(__dirname, 'resources/update-splash'), page, { recursive: true });
      for (const part of ['fonts.css', 'fonts']) cpSync(resolve(__dirname, 'src/renderer/src/theme', part), resolve(page, part), { recursive: true });
    },
  };
}

/** The dev server has the small chat and the picture of the screen where the build puts them (`desk/`): the guard in Rust knows the pages by that path. */
function deskPage(): Plugin {
  return {
    name: 'mc-desk-page',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        request.url = request.url?.replace(/^\/desk\/(?=(?:desk-chat|screen)\.html)/, '/');
        next();
      });
    },
  };
}

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [
    react(),
    splitMessages(),
    newsNotes(),
    tauriBridge({ bridge: 'mc.ts', entry: 'main.tsx', page: 'index.html' }),
    // In a build vite.config.desk.ts makes the pages of the desktop.
    { ...tauriBridge({ bridge: 'deskChat.ts', entry: 'desk/chat.tsx', page: 'desk-chat.html', keepsPolicy: true }), apply: 'serve' },
    { ...tauriBridge({ bridge: 'screen.ts', entry: 'screen/screen.tsx', page: 'screen.html', keepsPolicy: true }), apply: 'serve' },
    deskPage(),
    { ...facePictures(), apply: 'serve' },
    facePace(),
    updateSplash(),
  ],
  clearScreen: false,
  server: { port: 5174, strictPort: true, host: '127.0.0.1' },
  envPrefix: ['VITE_'],
  build: {
    outDir,
    emptyOutDir: true,
    minify: process.env.MC_NOMINIFY ? false : 'oxc',
    cssMinify: true,
    assetsInlineLimit: inlineLimit,
    // WebView2 (Chromium 156) and WKWebView of macOS 12+.
    target: ['chrome120', 'safari15'],
  },
});
