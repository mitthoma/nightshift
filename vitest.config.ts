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
      exclude: ['runner/**/*.test.ts', 'runner/test/**', 'runner/types.ts', 'bench/**/*.test.ts', 'bench/test/**', 'bench/types.ts', 'bench/attempt.ts'],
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
        // The benchmark's own floor, two points under what its suite reached (82.36 / 82.62 / 89.96 / 70.33).
        // Most of what is left is the command-line entry points (run, fleet, load), which e2e/bench.spec.ts
        // runs as real processes. bench/attempt.ts is left out above: it only ever runs as the fleet's
        // child process, so fleet.test.ts and the e2e tests cover it where coverage can't see.
        'bench/**/*.ts': {
          lines: 80,
          statements: 80,
          functions: 87,
          branches: 68,
        },
      },
    },
  },
});
