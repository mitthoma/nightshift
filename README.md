# nightshift

Coding agents work a backlog. I review what they did and publish the numbers, including the bad ones.

## Scoreboard

<!-- scoreboard:start -->
| Runs | Merged as-is | Merged after fixes | Rejected | No pull request | Waiting for review | Total cost |
|---|---|---|---|---|---|---|
| 8 | 6 | 1 | 0 | 1 | 0 | $2.99 |

Merged as-is: 6 of 8 decided runs.

Cost per merged change: $0.43. That is the $2.99 spent on 8 decided runs, divided by the 7 that were merged.

Queued: nothing. No target has an open issue labeled `nightshift` that its owner wrote, so a nightly run has nothing to pick up.

| Date | Where | Task | Result | Lines | Cost | Started |
|---|---|---|---|---|---|---|
| 2026-12-13 | pq-tracker [#27](https://github.com/mitthoma/pq-tracker/pull/27) | Stop one shared word from passing the wrong organization in verify | merged as-is | +83 / -8 | $0.31 | schedule |
| 2026-12-12 | pq-tracker [#23](https://github.com/mitthoma/pq-tracker/issues/23) | Stop one shared word from passing the wrong organization in verify | no pull request | +0 / -0 | $0.34 | manual |
| 2026-12-07 | pq-tracker [#22](https://github.com/mitthoma/pq-tracker/pull/22) | Add a tool that gathers evidence an address belongs to its organization | merged as-is | +333 / -0 | $0.48 | schedule |
| 2026-12-06 | pq-tracker [#21](https://github.com/mitthoma/pq-tracker/pull/21) | Record why each site said no in the daily history | merged as-is | +115 / -13 | $0.34 | schedule |
| 2026-12-05 | pq-tracker [#14](https://github.com/mitthoma/pq-tracker/pull/14) | Add an endpoint that checks one hostname a visitor supplies | merged as-is | +329 / -0 | $0.43 | manual |
| 2026-12-05 | pq-tracker [#12](https://github.com/mitthoma/pq-tracker/pull/12) | Refuse private and reserved addresses before the scanner connects | merged after fixes | +234 / -0 | $0.30 | manual |
| 2026-12-05 | pq-tracker [#7](https://github.com/mitthoma/pq-tracker/pull/7) | Record when a site switches, so changes over time are kept | merged as-is | +214 / -6 | $0.41 | manual |
| 2026-12-05 | pq-tracker [#5](https://github.com/mitthoma/pq-tracker/pull/5) | Accept a pasted URL where a hostname is expected | merged as-is | +145 / -2 | $0.38 | manual |
<!-- scoreboard:end -->

The table is rebuilt by a scheduled job from what the target repos show in public. The raw records are in [`log/runs.json`](log/runs.json).

"Merged as-is" is the number I care about. It means I read the change and had nothing to fix. "Merged after fixes" means it was useful and I still had to step in.

"Cost per merged change" is everything spent on runs that have been decided, divided by the pull requests that were merged. A run that opened nothing still cost money, so it is charged to the ones that landed. A pull request still waiting for me is left out until I decide.

## Why

Most agent demos run for ninety seconds with someone watching. I want to know what happens when nobody is watching, over months, on code that is public and has to stay correct.

My working assumption is that things go wrong. This repo is the record of how, and of what it cost.

## How a run works

A run is one agent, one issue, one pull request. It is three jobs, and each one gets only what it needs.

| Job | What it does | Can read the repo | Can reach the model | Can write to GitHub |
|---|---|---|---|---|
| **pick** | Chooses an issue, or decides nothing may run | yes | no | no |
| **agent** | Runs the agent, then the checks, then measures the change | yes | yes | **no** |
| **publish** | Applies the change, opens the pull request, records the run | yes | **no** | yes |

The job that runs the agent cannot push. The job that can push never runs anything the agent wrote. It applies a patch, checks which paths the patch touches, and opens a pull request. A person merges, or doesn't.

## Who can give an agent instructions

An agent's instructions are the text of an issue. So the whole question is who can write an issue it will obey.

- The issue must be **written by the repository owner**. A label on someone else's issue is not enough, because an author can edit their issue after it has been labeled.
- The issue must carry the `nightshift` label. Only people with write access can add it.
- The label is removed after one attempt. A person has to put it back for an agent to try again, so a task that keeps failing cannot loop.
- Comments, pull request text and anything else on the page are never read.

## What an agent can and cannot do

| | |
|---|---|
| Read and edit files in the repo | yes |
| Run the repo's own checks | yes, and only those commands |
| Run any other command | no |
| Install a package | no |
| Fetch a web page | no |
| Commit, push or merge | no |
| Touch `.github/`, its own rules file, or paths the repo protects | The change is thrown away |
| Spend past the per-run budget | The run stops |
| Run once the month's cap is reached | Nothing starts |

Two of those are things the agent is told. The rest do not depend on it listening: refused tool calls are refused by the sandbox, protected paths are checked by the publish job against the patch itself, and the caps are enforced before and during the run.

## No stored API key

The agent job proves who it is with a short signed statement from GitHub, and Anthropic trades that for a token that lasts minutes. The rule on Anthropic's side only accepts statements from the target repo's `main` branch. There is no long-lived key in the repo's secrets to leak.

## The debt ledger

Every run is measured the same way, and the numbers go on the pull request and into the log:

- lines added and removed, and how many of the added lines are tests
- new dependencies
- repeated code blocks, before and after
- type and lint escape hatches added (`as any`, `@ts-ignore`, `eslint-disable`)
- TODOs added
- size of the largest file touched

None of these says a change is good or bad. They are there so the trend is visible after a few dozen runs, which is when "it works" and "it is still clean" start to come apart.

## What this does not protect against

Read [`docs/security.md`](docs/security.md). Short version: the checks run code the agent wrote, in the same job the agent ran in, so an agent that set out to lie about its own test results could. That is why the publish job starts the target's CI again on the new branch, and why a person reads every change.

## Use it on a repo

The target repo needs three things:

1. A rules file for agents (`AGENTS.md`).
2. A workflow that calls this one. See [`pq-tracker`'s](https://github.com/mitthoma/pq-tracker/blob/main/.github/workflows/nightshift.yml).
3. Issues written by the owner, labeled `nightshift`.

Then add the repo to [`targets.json`](targets.json) so its runs are logged here and the scoreboard says what it has queued.

The defaults assume `npm run lint`, `npm test`, `npm run build` and `npm run typecheck` all exist. A repo with fewer scripts sets `checks` and `allowed_tools` to match. The agent job has no database, so a repo whose tests need one has to start it in the `install` command, which runs before the agent.

A night with nothing to do is not an error. The run's summary says why nothing ran: no labeled issue, a labeled issue the owner did not write, or the month's cap.

## The benchmark

[`bench/`](bench/) turns the target repos' own history into graded tasks: the commit before a real change, the request that led to it, and the tests that came with it as the grader. 56 tasks so far, from all five target repos. Four free control agents check the grader before any paid agent's number is trusted, and a paid run won't start without a spend limit. [`bench/README.md`](bench/README.md) says how it works and where it's weak; [`bench/RESULTS.md`](bench/RESULTS.md) has the numbers.

## Development

Node 24 (see `.nvmrc`). The runner scripts have no runtime dependencies: the workflows run them with plain `node`, which runs the TypeScript as is. Everything in `package.json` is for tests and type checks.

```bash
npm ci                  # install the dev dependencies
npm run typecheck       # tsc, writes nothing
npm test                # unit tests (vitest)
npm run test:watch      # unit tests, rerun on save
npm run test:coverage   # unit tests with a coverage report in coverage/
npm run test:e2e        # end-to-end tests (playwright)
npm run bench:controls  # the benchmark's four free controls, against clones in ..

cd infra
npm ci
npm test                # stack and Lambda tests (vitest)
npm run typecheck
npm run synth           # builds the CloudFormation templates; needs no AWS account
```

[`docs/architecture.md`](docs/architecture.md) maps the scripts, the jobs and the guards. There is no build step and nothing to serve. The end-to-end tests start each script in `runner/` as its own process, the way the workflows do, against a fake GitHub API that the test serves on a local port. Neither suite talks to GitHub or Anthropic.

Every pull request runs four checks from [`ci.yml`](.github/workflows/ci.yml): Typecheck, Unit tests, E2E and AWS templates.

## Status

The first runs have happened, all on [pq-tracker](https://github.com/mitthoma/pq-tracker) so far. The scoreboard at the top is the record. It is rebuilt from what the target repo shows in public, not written by hand, so a rejected run shows up there the same as a merged one.

The nightly schedule is on. It only picks up issues the maintainer wrote and labeled. The "Queued" line under the scoreboard shows whether any target has one waiting. Still on GitHub's hosted runners. The AWS side is written and tested but not deployed: a schedule that starts runs on time, and machines in my own account for the agent job. [`docs/aws.md`](docs/aws.md) has the plan, the steps, and what it does not fix.

Mitchell Thomas
