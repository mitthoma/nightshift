import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['runner/**/*.test.ts'],
    setupFiles: ['runner/test/setup.ts'],
    environment: 'node',
    // Several tests change the working directory, so each file gets its own process.
    pool: 'forks',
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      include: ['runner/**/*.ts'],
      exclude: ['runner/**/*.test.ts', 'runner/test/**', 'runner/types.ts'],
      reporter: ['text', 'html', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
      // Two points under what the suite reached when these were set (97.3 / 96.8 / 97.2 / 94.6). The lines left are the
      // `if (import.meta.main)` entry points, which the end-to-end tests run as real processes.
      thresholds: {
        lines: 95,
        statements: 94,
        functions: 95,
        branches: 92,
      },
    },
  },
});
