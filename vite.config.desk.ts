// The pages of the desktop (1.3.0), built on their own after the main window's (`npm run build:ui`): no chunk is shared with it,
// so what the main window loads at its start does not change, and the dock and the island stay a few kilobytes.
// Each page brings its own policy (its <meta>), stricter than the app's.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { CLAUDE_MARK, CODEX_MARK, PROVIDER_MARKS } from './src/renderer/src/components/providerMarks';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, parseTokens, resolveToken } from './scripts/tokens-lib.mjs';
import { markVar } from './src/renderer/src/theme/tokens';
import { inlineLimit, tauriBridge } from './vite.bridge';
import { facePictures } from './vite.faces';
import { splitMessages } from './vite.messages';

const root = resolve(__dirname, 'src/renderer');

/**
 * The marks of the providers as pictures for both themes (`provider-codex.svg`, `provider-codex-light.svg`): the dock loads only those
 * of the agents on it, and an `<img>` knows no colour of its page.
 */
const providerPictures = (): Plugin => ({
  name: 'mc-provider-pictures',
  generateBundle() {
    const css = readFileSync(TOKENS_CSS, 'utf8');
    const marks: [string, readonly string[]][] = [['claude', [CLAUDE_MARK.d]], ['codex', [CODEX_MARK.d]], ...Object.entries(PROVIDER_MARKS)];
    for (const [theme, name] of [['dark', ''], ['light', '-light']]) {
      const tokens: Record<string, string> = parseTokens(css, theme);
      for (const [id, paths] of marks) {
        const fill: string = id === 'claude' ? CLAUDE_MARK.fill : resolveToken(tokens, /--[\w-]+/.exec(markVar(id))![0]);
        const lines = paths.map((d) => `<path fill-rule="evenodd" d="${d}"/>`).join('');
        this.emitFile({ type: 'asset', fileName: `provider-${id}${name}.svg`, source: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${fill}">${lines}</svg>` });
      }
    }
  },
});

export default defineConfig({
  root,
  base: './',
  plugins: [
    react(), splitMessages(), providerPictures(), facePictures(),
    tauriBridge({ bridge: 'deskChat.ts', entry: 'desk/chat.tsx', page: 'desk-chat.html', keepsPolicy: true }),
    tauriBridge({ bridge: 'screen.ts', entry: 'screen/screen.tsx', page: 'screen.html', keepsPolicy: true, file: 'screen-bridge.js' }),
  ],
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
    assetsInlineLimit: inlineLimit,
    // Its helper would be an inline script.
    modulePreload: { polyfill: false },
    target: ['chrome120', 'safari15'],
    rolldownOptions: { input: ['desk-dock', 'desk-island', 'desk-chat', 'screen'].map((page) => resolve(root, `${page}.html`)) },
  },
});
