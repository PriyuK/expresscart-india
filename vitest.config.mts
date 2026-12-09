import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['backend/**/*.test.ts', 'utils/**/*.test.ts', 'shared/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['backend/__tests__/setup.ts'],
    // In-process Postgres (PGlite) tests can be slow on a busy CI machine
    testTimeout: 30000,
  },
});
