import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// The renderer's per-language chunks exist only in the renderer build. Tests keep the full shared tables, so the imports of
// `virtual:mc-messages/<lang>` (vite.messages.ts) only have to resolve: renderer modules that go through src/renderer/src/i18n.ts
// (charts, for one) can then be mounted in jsdom. The release notes of this version (vite.news.ts) are empty.
const CHUNKS: Record<string, string> = {
  'virtual:mc-messages/': 'export const column = -1;\nexport default {};\n',
  'virtual:mc-news/': "export default { version: '', notes: '' };\n",
};
const chunkOf = (id: string): string | undefined => Object.keys(CHUNKS).find((prefix) => id.startsWith(prefix));
const testMessageChunks: Plugin = {
  name: 'mc-test-message-chunks',
  resolveId: (id) => (chunkOf(id) ? `\0${id}` : null),
  load: (id) => (id.startsWith('\0') ? CHUNKS[chunkOf(id.slice(1)) ?? ''] ?? null : null),
};

export default defineConfig({
  plugins: [testMessageChunks],
  // On CI a failed test runs again up to twice (busy shared runners miss timing bounds now and then); a real failure fails
  // every try. Locally a failure is reported at once.
  test: { include: ['test/**/*.test.ts'], environment: 'node', testTimeout: 20000, hookTimeout: 30000, retry: process.env.CI ? 2 : 0 },
});
