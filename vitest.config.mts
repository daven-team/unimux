import { defineConfig } from 'vitest/config';

export default defineConfig({
  // On CI a failed test runs again up to twice (busy shared runners miss timing bounds now and then); a real failure fails
  // every try. Locally a failure is reported at once.
  test: { include: ['test/**/*.test.ts'], environment: 'node', testTimeout: 20000, hookTimeout: 30000, retry: process.env.CI ? 2 : 0 },
});
