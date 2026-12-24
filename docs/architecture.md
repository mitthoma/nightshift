# Architecture

What is where, how a run moves through it, and what stops a bad change from getting in. The README says why; [`security.md`](security.md) says where it is weak.

## The parts

| Part | What it is | Runs where |
|---|---|---|
| `.github/workflows/run.yml` | The reusable workflow a target repo calls. Three jobs: pick, agent, publish. | The target repo's Actions |
| `.github/workflows/collect.yml` | Rebuilds `log/runs.json` and the README scoreboard every six hours. | This repo's Actions |
| `runner/` | The scripts those workflows run with plain `node`. Node built-ins only, no install step. | Inside the jobs above |
| `infra/` | A separate package: CDK stacks for a scheduler that starts workflows on time, and CodeBuild runners for the agent job. Written and tested, not deployed. | AWS, when deployed |
| `targets.json` | The repos whose runs are logged. Also read by `infra/` for one runner per repo. | |
| `log/runs.json` | The public log. Written only by `collect.yml`. pick reads it back for the spend cap. | |

## The runner scripts

Each script is a pure part that can be tested on its own, and a `main()` at the bottom that reads environment variables and files, calls the pure part, and writes files. `main()` only runs when the file is started directly (`import.meta.main`).

| File | Job | Pure part | I/O in `main()` |
|---|---|---|---|
| `pick.ts` | pick | `refusal()` (who may give instructions), `idleSummary()`, `spentThisMonth()` | `monthSpend()` reads the log; GitHub issues; writes `task.json` and step outputs |
| `prompt.ts` | agent | `buildPrompt()` | reads `task.json`, writes the prompt |
| `checks.ts` | agent | none | runs each check command in a shell |
| `ledger.ts` | agent | `parseNumstat()`, `addedLines()`, `duplicateBlocks()` and the counters | `measure()` asks git about the staged change |
| `record.ts` | agent | `decideOutcome()`, `readAgentResult()` | reads everything the job left behind, writes `run.json` and `report.md` |
| `publish.ts` | publish | `fallbackRecord()` | `touchedPaths()` asks git; pushes a branch; opens the pull request; comments on the issue; removes the label |
| `collect.ts` | collect | `classify()`, `recordsFrom()`, `waiting()`, `replaceScoreboard()` | reads every target over the API, writes the log and README |

Shared modules, imported by the scripts and importing none of them:

- `lib.ts`: `env()`, `lines()`, `triggerOf()`, the GitHub client (`github()`, `githubAll()`), JSON and Actions file helpers, and the constants more than one script needs (`LABEL`, `COMMIT_NAME`, `COMMIT_EMAIL`, the record markers).
- `guard.ts`: `blocked()`, the protected-path rule. Used by record (to set the outcome) and by publish (to refuse the push).
- `render.ts`: everything a person reads. Pull request body, issue comment, scoreboard. Pure. Also `recordFromComment()`, the inverse of the comment.
- `types.ts`: `Issue`, `RunRecord`, `LoggedRun` and friends. Types only.

The direction is one way: scripts depend on `lib`, `guard`, `render` and `types`. `collect.ts` also uses `pick.ts`'s `refusal()`, so the queue count on the scoreboard uses the same rule as the picker.

## How a run moves

```
target repo calls run.yml
  pick     pick.ts      issue -> task.json            (issues: read)
  agent    prompt.ts    task.json -> prompt.md
           claude       prompt.md -> edits, agent.json  (model credential, no GitHub write)
           checks.ts    -> checks.json                  (model credential gone)
           git          -> change.patch, changed.txt
           ledger.ts    -> ledger.json
           record.ts    -> run.json, report.md
  publish  publish.ts   change.patch -> branch, pull request, issue comment
                        (GitHub write, no model credential, runs nothing from the patch)

every six hours, in this repo
  collect  collect.ts   issue comments + pull requests -> log/runs.json, README
```

Files move between jobs as artifacts (`task`, `run`). The run record is the contract between them: record.ts writes it, publish.ts posts it inside the issue comment, collect.ts reads it back from that comment and trusts it only when the comment's author is the Actions bot.

## Where the guards are

- **Who can instruct the agent:** `refusal()` in `pick.ts`. Owner-written, labeled, open issue with a real description. collect counts the queue with the same function.
- **Protected paths:** `blocked()` in `guard.ts`, applied twice. record.ts applies it to the agent job's file list to set the outcome; publish.ts applies it again to the paths git says the patch touches, renames counted on both sides, and refuses to push if any match.
- **Spend:** the agent's own per-run budget flag in `run.yml`, and `monthSpend()` in `pick.ts` before anything starts. An unreadable log stops the run.
- **Credentials:** split by job in `run.yml`. The agent job cannot write to GitHub; the publish job cannot reach the model.
- **Commit identity:** `COMMIT_NAME` and `COMMIT_EMAIL` in `lib.ts`. collect tells agent commits from human ones by the name.

Changing any of these changes what the target repos' nightly runs are allowed to do. `run.yml`'s inputs and outputs are the interface the targets call; treat them as public.

## The benchmark

`bench/` is a separate tool in the same repo: a task suite built from the target repos' history, a grader, and a runner that puts an agent through the suite under a spend limit. It shares nothing with `runner/` at run time and, like it, uses Node built-ins only. [`bench/README.md`](../bench/README.md) has the design and its weak spots.

```
target repo history
  mine.ts       commits and merged pull requests -> candidates/<repo>.json   (gh api, cached)
  validate.ts   run tests on the fix x3, on the base with new tests x2,
                on the base with its own tests x1 -> tasks/tasks.json
  run.ts        snapshot of base (no history) -> agent -> git diff
  grade.ts      base + patch, test files put back, tampering checked -> verdict
  report.ts     controls first, then intervals -> RESULTS.md

many attempts at once
  fleet.ts      N solve steps and G grade steps at a time, one budget with
                reservations; each step is attempt.ts in its own process,
                grading in an empty network namespace
  load.ts       the fleet at 8, 16, 32 at once -> LOAD.md
```

The guards that matter: the workspace has no commits after the base, the grader restores every test file before it runs anything, a patch that changes what the grader reads scores zero, and a paid agent refuses to start without `--spend-limit`.

## How it is tested

- **Unit (vitest):** `runner/<module>.test.ts` next to each module, plus `runner/runner.test.ts`, the original end-to-end-of-logic suite. Shared factories and a fake `fetch` live in `runner/test/helpers.ts`; `runner/test/setup.ts` clears the Actions variables before every test. Git work happens in throwaway repos in the temp folder. Coverage thresholds sit two points under what the suite reaches; the uncovered lines are the `import.meta.main` entry points.
- **End to end (Playwright):** `e2e/` starts each script as its own `node` process with only the environment a workflow step would give it, against `e2e/support/fake-github.ts`, a real HTTP server on a local port. `pipeline.spec.ts` chains the scripts the way `run.yml` does. No browser is involved; Playwright is the runner and the fixtures.
- **Benchmark (vitest and Playwright):** `bench/units.test.ts` covers the pure parts; `bench/pipeline.test.ts` builds a small git repo with real history (`bench/test/fixture.ts`), mines it, validates it, and grades all four controls against it with real `node --test` runs. `bench/deps.test.ts` covers lending installed packages, and `bench/fleet.test.ts` the ledger, the pools, the sandbox and a small fleet in real child processes. `e2e/bench.spec.ts` does the same through the command-line scripts.
- **Infra (vitest, separate package):** synthesizes both stacks and asserts on the templates, and tests the dispatch Lambda with a stubbed AWS SDK.

Neither suite talks to GitHub or Anthropic.

## How CI gates a change

`ci.yml` runs four jobs on every pull request and on pushes to main: Typecheck (runner and infra), Unit tests (with coverage), E2E, and AWS templates (infra tests plus `cdk synth`). The ruleset in `.github/rulesets/main.json` blocks force-pushes and deleting main, and nothing more: `collect.yml` commits its logs straight to main, and a personal repo's ruleset can't let the Actions integration bypass a pull-request rule. So the four checks are kept by habit, not enforced.
