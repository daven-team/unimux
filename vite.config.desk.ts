// The pages of the desktop (1.3.0), built on their own after the main window's (`npm run build:ui`): no chunk is shared with it,
// so what the main window loads at its start does not change, and the dock and the island stay a few kilobytes.
// Each page brings its own policy (its <meta>), stricter than the app's.
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { CLAUDE_MARK, CODEX_MARK, PROVIDER_MARKS } from './src/renderer/src/components/providerMarks';
import { providerColor } from './src/renderer/src/theme/tokens';
import { tauriBridge } from './vite.bridge';
import { facePictures } from './vite.faces';
import { splitMessages } from './vite.messages';

const root = resolve(__dirname, 'src/renderer');

/** The marks of the providers as pictures (`provider-claude.svg`): the dock loads only those of the agents on it. */
const providerPictures = (): Plugin => ({
  name: 'mc-provider-pictures',
  generateBundle() {
    const marks: [string, string, readonly string[]][] = [['claude', CLAUDE_MARK.fill, [CLAUDE_MARK.d]], ['codex', CODEX_MARK.fill, [CODEX_MARK.d]]];
    for (const [id, paths] of Object.entries(PROVIDER_MARKS)) marks.push([id, providerColor(id), paths]);
    for (const [id, fill, paths] of marks) {
      const lines = paths.map((d) => `<path fill-rule="evenodd" d="${d}"/>`).join('');
      this.emitFile({ type: 'asset', fileName: `provider-${id}.svg`, source: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${fill}">${lines}</svg>` });
    }
  },
});

export default defineConfig({
  root,
  base: './',
  plugins: [react(), splitMessages(), providerPictures(), facePictures(), tauriBridge({ bridge: 'deskChat.ts', entry: 'desk/chat.tsx', page: 'desk-chat.html', keepsPolicy: true })],
  // The small chat shows the pictures alone, like the dock beside it: the engine of the living face stays out of its files.
  resolve: { alias: [{ find: /^.*\/shared\/faceEngine$/, replacement: resolve(root, 'src/desk/noFaceEngine.ts') }] },
  clearScreen: false,
  envPrefix: ['VITE_'],
  build: {
    outDir: resolve(__dirname, 'out/tauri-renderer/desk'),
    // The first of the two builds emptied the folder above.
    emptyOutDir: false,
    minify: process.env.MC_NOMINIFY ? false : 'oxc',
    cssMinify: true,
    // Its helper would be an inline script.
    modulePreload: { polyfill: false },
    target: ['chrome120', 'safari15'],
    rolldownOptions: { input: ['desk-dock', 'desk-island', 'desk-chat'].map((page) => resolve(root, `${page}.html`)) },
  },
});
