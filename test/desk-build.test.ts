import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { build, createServer, resolveConfig } from 'vite';
import { FACE_COLORS, FACE_IDS, faceBody } from '../src/shared/agentFaces';
import { FACE_PICTURES } from '../src/shared/facePictures.gen';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { inlineLimit } from '../vite.bridge';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
/** A text only the engine of the living face has. */
const OF_THE_ENGINE = 'Unable to allocate a shader program';
const policy = (html: string) => /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];

describe('the built pages of the desktop', () => {
  let out: string;
  const page = (name: string) => readFileSync(join(out, `${name}.html`), 'utf8');
  /** Every script and style of a page: what its HTML names and what those import. */
  const loaded = (html: string) => {
    const files = new Set<string>();
    const visit = (text: string) => {
      for (const [, name] of text.matchAll(/["'(]\.\/(?:assets\/)?([\w-]+\.(?:js|css))["')]/g)) {
        const path = readdirSync(join(out, 'assets')).includes(name) ? join(out, 'assets', name) : join(out, name);
        if (files.has(path)) continue;
        files.add(path);
        visit(readFileSync(path, 'utf8'));
      }
    };
    visit(html);
    return [...files].map((path) => readFileSync(path));
  };

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'desk-pages-'));
    await build({ configFile: join(root, 'vite.config.desk.ts'), logLevel: 'silent', build: { outDir: out } });
  }, 60000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it('every page keeps its own policy, and it lets nothing in from outside', () => {
    for (const name of ['desk-dock', 'desk-island', 'desk-chat', 'screen']) {
      const rules = policy(page(name));
      expect(rules, name).toBe(policy(read(`src/renderer/${name}.html`)));
      expect(rules).toMatch(/^default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self';/);
      expect(rules).toContain("frame-src 'none'");
      expect(rules).not.toContain('unsafe');
      expect(page(name)).not.toMatch(/<script(?![^>]*\ssrc=)|<style|\sstyle=/);
    }
    for (const name of ['desk-dock', 'desk-island']) expect(policy(page(name))).toContain("connect-src 'none'");
    for (const name of ['desk-chat', 'screen']) expect(policy(page(name))).toContain('connect-src ipc: http://ipc.localhost;');
    expect(policy(page('screen'))).not.toContain('unimux-media');
  });

  it('the dock and the island have no bridge and stay under 48 KB each, the small chat gets its bridge first', () => {
    for (const name of ['desk-dock', 'desk-island']) {
      const files = loaded(page(name));
      expect(files.length, name).toBeGreaterThan(2);
      // A third of it are the eyes of the faces (shared/faceEyes.gen.ts), which came for 400 pictures less.
      expect(files.reduce((sum, file) => sum + file.length, 0), name).toBeLessThanOrEqual(48 * 1024);
      expect(files.join('\n')).not.toMatch(/__TAURI|createRoot/);
    }
    expect([...page('desk-chat').matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1])).toEqual(['./mc-bridge.js', expect.stringMatching(/^\.\/assets\/desk-chat-/)]);
    expect(readdirSync(out)).toContain('mc-bridge.js');
  });

  it('the picture of the screen has a bridge of its own', () => {
    expect([...page('screen').matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1])).toEqual(['./screen-bridge.js', expect.stringMatching(/^\.\/assets\/screen-/)]);
    const [own, other] = ['screen-bridge.js', 'mc-bridge.js'].map((file) => readFileSync(join(out, file), 'utf8'));
    expect(own).toContain('screen:image');
    expect(own).not.toBe(other);
  });

  it('the small chat loads neither the side question nor the conversation', () => {
    const source = ['desk/chat.tsx', 'desk/SmallChatView.tsx', 'desk/smallChatHost.ts', 'agent/Composer.tsx', 'agent/composer/plusMenu.ts', 'agent/voice/start.ts'].map((file) => read(`src/renderer/src/${file}`)).join('\n');
    expect(source).not.toMatch(/from '[^']*(?:aside\/|voice\/talk|\/talk'|projectFacts|mainHost)/);
  });

  it('a worklet stays a file of its own, however small', () => {
    expect(inlineLimit('/src/agent/voice/micWorklet.js')).toBe(false);
    expect(inlineLimit('/src/a.svg')).toBeUndefined();
  });

  it('every page brings the font of the app and asks for it at once', () => {
    for (const name of ['desk-dock', 'desk-island', 'desk-chat', 'screen']) {
      const fonts = [...page(name).matchAll(/<link rel="preload" href="\.\/(assets\/inter-latin(?:-ext)?-[\w-]+\.woff2)" as="font" type="font\/woff2" crossorigin/g)].map((m) => m[1]);
      expect(fonts, name).toHaveLength(2);
      const styles = loaded(page(name)).join('\n');
      for (const font of fonts) {
        expect(readFileSync(join(out, font)).subarray(0, 4).toString()).toBe('wOF2');
        expect(styles, name).toContain(font.slice('assets/'.length));
      }
    }
  });

  it('the dock finds a picture of every provider that has a mark for both themes, in its own colours', () => {
    const pictures = readdirSync(out).filter((file) => /^provider-.*\.svg$/.test(file));
    expect(pictures.sort()).toEqual(BUILTIN_PROVIDER_IDS.flatMap((id) => [`provider-${id}.svg`, `provider-${id}-light.svg`]).sort());
    for (const file of pictures) {
      const svg = readFileSync(join(out, file), 'utf8');
      expect(svg, file).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg, file).toMatch(/fill="#[0-9a-f]{3,6}"/i);
      expect(svg, file).not.toMatch(/var\(|style=/);
    }
    // A mark of one colour is light on dark and dark on light.
    const fill = (file: string) => /fill="([^"]+)"/.exec(readFileSync(join(out, file), 'utf8'))![1];
    expect(['provider-codex.svg', 'provider-codex-light.svg', 'provider-claude.svg', 'provider-claude-light.svg'].map(fill)).toEqual(['#f2f2f2', '#1a1a1a', '#d97757', '#d97757']);
  });

  it('has the body of every face once, and not the engine of the fur that moves', () => {
    const files = readdirSync(join(out, 'faces', FACE_PICTURES));
    expect(files).toHaveLength(FACE_IDS.length * FACE_COLORS.length);
    expect(files).toContain(basename(faceBody({ face: 'cat', color: FACE_COLORS[1] })));
    expect(read('node_modules/@meowsora/bloub-core/dist/webgl/program.js')).toContain(OF_THE_ENGINE);
    for (const file of readdirSync(join(out, 'assets'))) expect(readFileSync(join(out, 'assets', file), 'utf8'), file).not.toContain(OF_THE_ENGINE);
  });

  it('the main window is built without them, before them, and keeps its files', async () => {
    const main = await resolveConfig({ configFile: join(root, 'vite.config.tauri.ts'), logLevel: 'silent' }, 'build');
    const desk = await resolveConfig({ configFile: join(root, 'vite.config.desk.ts'), logLevel: 'silent' }, 'build');
    expect(main.build.rolldownOptions.input).toBeUndefined();
    expect(main.plugins.filter(({ name }) => name === 'mc-tauri-bridge')).toHaveLength(1);
    expect(desk.build.emptyOutDir).toBe(false);
    expect(desk.build.outDir).toBe(join(main.build.outDir, 'desk'));
    expect((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts['build:ui']).toMatch(/vite\.config\.tauri\.ts && npm run build:desk$/);
    const source = join(root, 'src/renderer/src');
    for (const file of readdirSync(source, { recursive: true, encoding: 'utf8' })) {
      if (/^desk[\\/]/.test(file) || !/\.tsx?$/.test(file)) continue;
      expect(readFileSync(join(source, file), 'utf8'), file).not.toMatch(/from '(?:\.\.?\/)+desk\//);
    }
  });
});

it('the dev server serves the small chat and the picture of the screen without the policy that would stop their styles and their refresh', async () => {
  const server = await createServer({ configFile: join(root, 'vite.config.tauri.ts'), logLevel: 'silent', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    for (const [name, bridge] of [['desk-chat', 'deskChat'], ['screen', 'screen']]) {
      const html = await server.transformIndexHtml(`/${name}.html`, read(`src/renderer/${name}.html`));
      expect(html).toContain('/@vite/client');
      expect(html).toContain(`/src/bridge/${bridge}.ts`);
      expect(policy(html)).toBeUndefined();
    }
  } finally {
    await server.close();
  }
}, 60000);

describe('the windows of the desktop', () => {
  const app = 'src-tauri/crates/unimux-app';

  it('only the small chat has a capability, and only what its page needs', () => {
    const files = readdirSync(join(root, app, 'capabilities')).map((file) => JSON.parse(read(`${app}/capabilities/${file}`)) as { windows: string[]; permissions: string[] });
    const naming = files.filter(({ windows }) => windows.some((name) => name.startsWith('desk-') || name === '*'));
    expect(naming.map(({ windows }) => windows)).toEqual([['desk-chat']]);
    expect(naming[0].permissions).toEqual([
      'core:event:allow-listen', 'core:event:allow-unlisten',
      'allow-mc-invoke', 'allow-mc-send', 'allow-mc-invoke-raw', 'allow-mc-port-attach', 'allow-mc-port-post',
    ]);
    // The picture of the screen: calls, no events and no port.
    const screen = files.filter(({ windows }) => windows.some((name) => name.startsWith('screen')));
    expect(screen.map(({ windows, permissions }) => [windows, permissions])).toEqual([[['screen-*'], ['allow-mc-invoke', 'allow-mc-send', 'allow-mc-invoke-raw']]]);
  });

  it('the small chat is built with its own guards, the dock and the island never as a Tauri page', () => {
    const chat = read(`${app}/src/desk/chat_window.rs`);
    for (const guard of ['.on_navigation(stays)', 'NewWindowResponse::Deny', '.visible(false)', '.skip_taskbar(true)', '.disable_drag_drop_handler()', 'file_drop::install(&window', 'lifecycle::watch_renderer(&window']) expect(chat).toContain(guard);
    const panels = read(`${app}/src/desk/window.rs`);
    for (const guard of ['add_NavigationStarting', 'add_NewWindowRequested', 'add_PermissionRequested', 'webview_settings(&core)', 'WS_EX_NOACTIVATE']) expect(panels).toContain(guard);
    expect(panels).not.toMatch(/WebviewWindowBuilder|AddScriptToExecuteOnDocumentCreated|AddHostObjectToScript/);
  });
});
