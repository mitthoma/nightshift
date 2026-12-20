import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['runner/**/*.test.ts', 'bench/**/*.test.ts'],
    setupFiles: ['runner/test/setup.ts'],
    environment: 'node',
    // Several tests change the working directory, so each file gets its own process.
    pool: 'forks',
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      include: ['runner/**/*.ts', 'bench/**/*.ts'],
      exclude: ['runner/**/*.test.ts', 'runner/test/**', 'runner/types.ts', 'bench/**/*.test.ts', 'bench/test/**', 'bench/types.ts'],
      reporter: ['text', 'html', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage',
      // Two points under what the suite reached when these were set (97.3 / 96.8 / 97.2 / 94.6). The lines left are the
      // `if (import.meta.main)` entry points, which the end-to-end tests run as real processes.
      thresholds: {
        'runner/**/*.ts': {
          lines: 95,
          statements: 94,
          functions: 95,
          branches: 92,
        },
        // The benchmark's own floor, two points under what its suite reached (86.98 / 86.7 / 91.87 / 75.72).
        // Most of what is left is the command-line entry points, which e2e/bench.spec.ts runs as real processes.
        'bench/**/*.ts': {
          lines: 84,
          statements: 84,
          functions: 89,
          branches: 73,
        },
      },
    },
  },
});
