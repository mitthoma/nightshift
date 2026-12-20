import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // The AWS SDK comes with the Lambda runtime and is not installed here.
    // Tests mock it; this only lets the import resolve.
    alias: { '@aws-sdk/client-secrets-manager': fileURLToPath(new URL('./test/aws-sdk-stub.mjs', import.meta.url)) },
  },
  test: {
    include: ['test/**/*.test.ts', 'lambda/**/*.test.mjs'],
    environment: 'node',
    // Synthesizing a CDK stack takes a few seconds.
    testTimeout: 60_000,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      include: ['stacks.ts', 'lambda/**/*.mjs'],
      exclude: ['lambda/**/*.test.mjs'],
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      thresholds: {
        lines: 0,
        statements: 0,
        functions: 0,
        branches: 0,
      },
    },
  },
});
