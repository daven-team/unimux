// The pages of the desktop (1.3.0), built on their own after the main window's (`npm run build:ui`): no chunk is shared with it,
// so what the main window loads at its start does not change, and the dock and the island stay a few kilobytes.
// Each page brings its own policy (its <meta>), stricter than the app's.
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { tauriBridge } from './vite.bridge';
import { splitMessages } from './vite.messages';

const root = resolve(__dirname, 'src/renderer');

export default defineConfig({
  root,
  base: './',
  plugins: [react(), splitMessages(), tauriBridge({ bridge: 'deskChat.ts', entry: 'desk/chat.tsx', page: 'desk-chat.html', keepsPolicy: true })],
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
