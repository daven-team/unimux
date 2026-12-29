// The pictures of the faces (resources/faces, scripts/gen-faces.mjs) under `faces/<what is in them>/` beside the pages of the
// desktop, where the window finds them too (`/desk/faces/...`): one copy for all. And how the engine of the living face is built.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { FACE_PICTURES } from './src/shared/facePictures.gen';

const dir = resolve(__dirname, 'resources/faces');

export const facePictures = (): Plugin => ({
  name: 'mc-face-pictures',
  generateBundle() {
    // The licence of what drew them has to come with them.
    this.emitFile({ type: 'asset', fileName: 'faces/NOTICE.txt', source: readFileSync(resolve(__dirname, 'NOTICE')) });
    for (const file of readdirSync(dir)) {
      if (file.endsWith('.webp')) this.emitFile({ type: 'asset', fileName: `faces/${FACE_PICTURES}/${file}`, source: readFileSync(resolve(dir, file)) });
    }
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const file = /^\/desk\/faces\/\w+\/([\w-]+\.webp)$/.exec(request.url ?? '')?.[1];
      if (!file) { next(); return; }
      try {
        const picture = readFileSync(resolve(dir, file));
        response.setHeader('Content-Type', 'image/webp');
        response.end(picture);
      } catch { next(); }
    });
  },
});

/** The engine draws at the pace of `agent/facePace.ts` instead of at every frame of the screen. */
export const facePace = (): Plugin => ({
  name: 'mc-face-pace',
  enforce: 'pre',
  // Bundled in advance, the dev server would not ask for its files.
  config: () => ({ optimizeDeps: { exclude: ['@meowsora/bloub-core'] } }),
  resolveId(source, importer) {
    return source === './scheduler.js' && /bloub-core[\\/]dist[\\/]player[\\/]/.test(importer ?? '') ? resolve(__dirname, 'src/renderer/src/agent/facePace.ts') : null;
  },
});
