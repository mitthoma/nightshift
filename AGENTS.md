# Working in this repo

- `runner/` holds the scripts the workflows run. `run.yml` clones this repo and runs `node runner/<script>.ts` with no install step, so runner code imports Node built-ins and nothing else.
- Unit tests use vitest. They sit next to the code as `runner/<module>.test.ts`, with shared helpers in `runner/test/`. Run them with `npm test`.
- End-to-end tests use Playwright and live in `e2e/`. They start the real scripts as separate processes against the fake GitHub in `e2e/support/fake-github.ts`. Run them with `npm run test:e2e`.
- `bench/` is the benchmark (see `bench/README.md`). Like `runner/`, it imports Node built-ins only. Its tests are `bench/*.test.ts` (vitest) and `e2e/bench.spec.ts`. `bench/tasks/` and `bench/results/` are written by its scripts; do not edit them by hand.
- `infra/` is its own package with its own vitest suite: `cd infra && npm test`.
- Every change comes with tests. A bug fix comes with a test that fails without the fix.
- `npm run typecheck` and both test suites must pass before a pull request is ready.
- Mock the network at the boundary: `fetch` in unit tests, the fake GitHub server in end-to-end tests. No test may reach GitHub or Anthropic.
- `log/runs.json` and the scoreboard between the README markers are written by `collect.yml`. Do not edit them by hand.
