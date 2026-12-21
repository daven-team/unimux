import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// The renderer's per-language message chunks (`virtual:mc-messages/<lang>`) exist only in the renderer build
// (vite.messages.ts). Tests keep the full shared tables, so these imports only have to resolve: renderer modules that go
// through src/renderer/src/i18n.ts (charts, for one) can then be mounted in jsdom.
const VIRTUAL = 'virtual:mc-messages/';
const testMessageChunks: Plugin = {
  name: 'mc-test-message-chunks',
  resolveId: (id) => (id.startsWith(VIRTUAL) ? `\0${id}` : null),
  load: (id) => (id.startsWith(`\0${VIRTUAL}`) ? 'export const column = -1;\nexport default {};\n' : null),
};

export default defineConfig({
  plugins: [testMessageChunks],
  // On CI a failed test runs again up to twice (busy shared runners miss timing bounds now and then); a real failure fails
  // every try. Locally a failure is reported at once.
  test: { include: ['test/**/*.test.ts'], environment: 'node', testTimeout: 20000, hookTimeout: 30000, retry: process.env.CI ? 2 : 0 },
});
