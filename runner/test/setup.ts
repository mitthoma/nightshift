// Runs before every unit test. GitHub Actions sets these variables on the
// machine that runs the tests, and the runner scripts read them, so each test
// starts with them cleared and sets only what it needs.
import { beforeEach, vi } from 'vitest';

const CLEARED = [
  'GITHUB_OUTPUT',
  'GITHUB_STEP_SUMMARY',
  'GITHUB_API_URL',
  'GH_TOKEN',
  'LOG_URL',
  'MONTHLY_CAP_USD',
  'ISSUE',
  'CI_WORKFLOW',
  'PROTECTED_PATHS',
  'MODEL',
  'TRIGGER',
];

beforeEach(() => {
  for (const name of CLEARED) vi.stubEnv(name, '');
});
