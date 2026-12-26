// window.mc of a page of the Tauri build: a script of its own that runs in <head> before the app, like 1.1.4's Electron preload.
// The bundler may evaluate hoisted shared chunks before any entry code, and several modules read window.mc at load time, so it
// is bundled apart as a classic script (`mc-bridge.js`). The dev server serves unbundled modules: there it is a module script
// in front of the entry.
import { resolve } from 'node:path';
import { rolldown } from 'rolldown';
import type { Plugin } from 'vite';

const BRIDGE_FILE = 'mc-bridge.js';
const META_POLICY = /\s*<meta http-equiv="Content-Security-Policy"[^>]*>/;

interface Bridge {
  /** The entry in src/renderer/src/bridge. */
  bridge: string;
  /** The entry script of the page, as it stands in its HTML. */
  entry: string;
  /** The page that gets it, by the name of its file. */
  page: string;
  /**
   * The page brings its own policy, which stays in a build. The dev server adds inline scripts and styles and a socket, which
   * it would stop. Otherwise Tauri's `app.security.csp` counts alone.
   */
  keepsPolicy?: true;
}

export function tauriBridge({ bridge, entry, page, keepsPolicy }: Bridge): Plugin {
  let command: 'build' | 'serve' = 'build';
  let base = '/';
  const script = `<script type="module" src="/src/${entry}"></script>`;
  return {
    name: 'mc-tauri-bridge',
    configResolved(config) { ({ command, base } = config); },
    transformIndexHtml: {
      order: 'pre',
      handler(html, { path }) {
        if (!path.endsWith(page)) return html;
        if (!html.includes(script)) throw new Error(`vite.bridge.ts: the entry script of ${path} was not found`);
        const own = command === 'build' ? `<script src="${base}${BRIDGE_FILE}"></script>` : `<script type="module" src="/src/bridge/${bridge}"></script>`;
        return (keepsPolicy && command === 'build' ? html : html.replace(META_POLICY, '')).replace('</head>', `    ${own}\n  </head>`);
      },
    },
    async generateBundle() {
      const bundle = await rolldown({ input: resolve(__dirname, 'src/renderer/src/bridge', bridge), platform: 'browser', logLevel: 'silent' });
      const { output } = await bundle.generate({ format: 'iife', minify: !process.env.MC_NOMINIFY });
      await bundle.close();
      this.emitFile({ type: 'asset', fileName: BRIDGE_FILE, source: output[0].code });
    },
  };
}
