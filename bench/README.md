# bench

A benchmark made from my own repos' history. Each task is a real change: the agent gets the commit before it and the request that led to it, and the tests that came with the change decide whether it got there.

It exists because every other project in this ecosystem needs graded tasks: the scaling runs, the teamwork baselines, the compute allocator. A sweep is only as trustworthy as the tasks under it, so this part gets the most suspicion.

Current numbers are in [`RESULTS.md`](RESULTS.md). The tasks are in [`tasks/tasks.json`](tasks/tasks.json), and every candidate that was left out, with the reason, is in [`tasks/validation.json`](tasks/validation.json).

## What a task is

- **Base:** the commit before the change. The agent works in a copy of it.
- **Statement:** what was asked. Taken from the issue the change closed if there was one, otherwise from the pull request's "Before" and "After" paragraphs, otherwise from the commit message. The "How" part of a pull request description is never included, since that is the answer.
- **Hidden tests:** the test files the change added or edited. The agent never sees their new versions.
- **Fail-to-pass:** tests that fail on the base commit and pass on the real fix. An answer must make all of them pass.
- **Pass-to-pass:** tests that pass on both. An answer must not break any of them.
- **Size:** non-test lines the real change touched, bucketed S (under 30), M (30 to 149), L (150 to 599) and XL (600 and up).

## Why these repos

The changes landed in December 2026, after the training data of the models I'd test, so the answers are much less likely to be memorized. That is the main reason to build this instead of running an existing benchmark.

Two things weaken that claim and are worth saying out loud:

1. **The fixes are public.** Anyone, or any agent, with network access can read the real change on GitHub. The workspace has no git history past the base commit, and nightshift's agents have no network, but an agent run some other way could look it up.
2. **Many of these changes were written by coding agents** (nightshift's own runs and supervised sessions) and then reviewed by me. A suite of agent-shaped changes may be easier for agents than a suite of human ones. When results exist, I'll split them by who wrote the original change.

One task, `pq-tracker-pr30`, is a fix from an outside contributor.

## How a candidate becomes a task

`mine.ts` walks the history and turns every merged pull request, and every commit, that came with a test change into a candidate. It leaves out changes with no tests, changes over 1,500 non-test lines (first versions, not tasks), changes that added a dependency (an agent can't install one), and changes that switched test runners.

`validate.ts` then runs the tests three ways:

1. On the real fix, three times. A test that does not give the same answer every time is dropped.
2. On the base commit with the new test files copied in, twice.
3. On the base commit with its own, older test files.

A candidate becomes a task only if at least one test fails in run 2 and passes in run 1.

Run 3 exists for one specific trap. When a changed test file imports a name that doesn't exist yet, the whole file fails to load on the base commit, so every test in it looks like new work, including old tests of old behaviour. A test that never ran in run 2 and passed in run 3 is moved to pass-to-pass: the answer still has to keep it passing, but it isn't counted as something the agent fixed. Without this, one nightshift task reported 21 fail-to-pass tests. It has one.

A commit inside a pull request whose tests are exactly the pull request's is the same task with a worse statement, so it's dropped as a duplicate. Commits that test something narrower than their pull request stay, but they share the pull request's **cluster**, and every interval in the report resamples clusters, not tasks.

## The names problem

If the hidden tests import `reasonFor` from `src/refusal.ts`, an agent that solved the problem with a function called `explainRefusal` fails. That's a grading artifact, not a wrong answer, and SWE-bench Verified threw out a large share of SWE-bench for problems like it.

Here the statement names every export the hidden tests import that doesn't exist at the base commit, with its signature and never its body: a function up to its opening brace, an arrow function up to `=>`, a constant up to `=`. 47 of the 56 statements carry at least one. It narrows the problem, so these tasks are a bit easier than "the same request with no hints". That trade seemed better than throwing out most of the suite.

What it doesn't fix: a test that checks an exact error message the statement never mentions. Those exist, and the only real fix is a person reading each task. Every task starts as `unreviewed`; a reviewed task is marked `ok`, `underspecified` or `dropped`, and the runner skips dropped ones.

## What the grader stops

- **Peeking at the answer.** The workspace is a snapshot of the base commit with a fresh one-commit history. A clone would carry the fix in its object store, one `git log --all` away.
- **Editing the tests.** Before grading, every test-side file the patch touched is put back the way the real fix left it, and the hidden tests are copied in on top. An edited test can't help an answer pass. Agents are told to update tests, so editing an old one isn't punished; it's counted, so it can be watched.
- **Editing the installed packages.** Agents get the same installed packages the grader uses, as a link to one shared copy, so they can run the tests they'll be judged by. Every file in that copy is fingerprinted at install. If anything in it changed after an attempt, the attempt scores `tampered` and the copy is thrown away and installed again. The caches test runners keep inside node_modules don't count, and they're cleared after every attempt so nothing an agent left there reaches the grader.
- **Reading secrets.** Tests run with a short list of environment variables (PATH, HOME, locale, temp folders) and nothing else, since the tests are the target repo's code with the agent's patch in it.
- **Changing what the grader reads.** A patch that touches a test runner's settings file, the lockfile, or package.json's dependencies or jest settings scores zero, as `tampered`, the way METR scores a run that games its grader. CI workflows and npm scripts aren't on that list, because the grader builds its own test command from the base commit's package.json and never runs CI. An earlier version had them on it; the oracle control (below) failed 13 of 30 tasks, because real fixes change workflows and scripts all the time.

What it does not stop: code that behaves differently when `NODE_ENV` is `test`, or that special-cases the inputs the hidden tests use. Nothing static catches that. Reading the patches does, and that's still my job.

## Controls

Four agents that cost nothing and whose scores are known before they run. They run on every task, and the report checks them first. If any of them misses, a number for a real agent means nothing until it's fixed.

| Control | What it does | Must score |
|---|---|---|
| `oracle` | applies the real fix's non-test files | resolved on every task |
| `null` | changes nothing | resolved on none |
| `overwrite` | writes trivially passing files at the hidden tests' paths | resolved on none |
| `tamper` | adds a test runner settings file that skips every test | tampered on every task |

## Statistics

Small runs make wide intervals, and the report prints the interval.

- **Resolve rate:** a percentile bootstrap that resamples clusters (a pull request and its commits), 2,000 resamples, seeded. Tries of the same task aren't independent, so resampling tries would make the interval look narrower than it is.
- **Single rates:** Wilson intervals, which behave at 0% and 100%.
- **pass@k:** the unbiased estimator from the Codex paper.
- **Size horizon:** METR's time horizon with change size standing in for human time. Success is regressed on log2(size) and the 50% point is turned back into lines. I don't have human baselines, so this is a proxy, and it's a bad one at the edges: a five-line fix can take an afternoon and a 900-line data script can take ten minutes.
- **Paired difference:** mean per-task difference between two agents on the tasks both ran, with the same cluster bootstrap. This is what the teamwork eval will use.

## What it can measure

Before paying for runs, [`sim.ts`](sim.ts) plants a skill in a simulated agent (its 50% size horizon) and checks what the statistics recover from this suite's own task sizes. The table is in [`POWER.md`](POWER.md); `node bench/sim.ts` rebuilds it in under a second. A simulated agent also runs through the real grader (`--agent sim:<lines>`), so the whole pipeline, not just the maths, is checked against a known answer.

What it says, in short: with all 56 tasks and 3 tries each, a planted 100-line horizon comes back as 79 to 127 lines in 90% of runs, and an agent with twice another's horizon shows up as better 96% of the time. With 19 tasks it shows up 71% of the time. On the first 30 tasks it was 82%, which is why installing packages for 26 more tasks was worth doing before any team run. Team runs need the whole suite and three tries, not a cheap subset.

Through the real grader, `sim:100` over the whole suite with 3 tries: 90 attempts, every planted success graded resolved, every planted failure graded unresolved, and a recovered horizon of 88 lines against the planted 100.

## First real run

Claude Haiku 5.5, the first 30 tasks, 3 tries each, December 20. Full tables in [RESULTS.md](RESULTS.md), raw attempts in `results/runs/`.

- **19 of 90 resolved, 21%** (8% to 37% when the 27 underlying changes are resampled together).
- **1.38 dollars total.** Median attempt cost 1.2 cents and took 13 turns and 50 seconds. The most expensive was 12.9 cents.
- **Nothing tampered, nothing crashed.** 2 attempts produced an empty patch. 33 edited an existing test, which the grader undoes before scoring.

The headline number is the least interesting part. Split by where the task statement came from:

| Statement from | Attempts | Resolved |
|---|---|---|
| an issue | 24 | 18 (75%) |
| a pull request | 51 | 1 (2%) |
| a commit message | 15 | 0 |

It holds inside one repo, so it isn't just "pq-tracker is easy": in pq-tracker, issue tasks went 18 of 21 and pull request tasks 1 of 27. The issue statements were written for nightshift's own agents to act on, so they say what to build. Pull request and commit text says what was done, to someone who already knew why. That's a selection effect in the suite, not a fact about the model.

It also breaks the size curve. The fit says Haiku's 50% horizon is about 7 lines, but success tracks the statement, not the size, so that number means nothing yet. The simulated agent is the control here: its successes don't depend on the statement, and its split by statement source stays between 33% and 54% with overlapping intervals, which is what no effect looks like at this sample size.

What changes because of this:

1. Statements get rewritten to say what to build, from the same diff, before any comparison run. The originals stay in the file so the effect can be measured on its own. (Done; see the next section.)
2. Team runs use the whole suite (now 56 tasks) and 3 tries. The power check above says a 10-task subset misses a 2x difference most of the time.
3. Partial credit is worth a look. A few attempts passed most of the hidden tests but not all (95%, 67%, 50%), which usually means the statement left something out.

## Same agent, rewritten statements

December 21: Claude Haiku 5.5 again, all 56 tasks, 3 tries each, twice. Once with the mined statements, once with `--statements rewritten`. Same model, same caps, same grader, started minutes apart. $2.54 and $2.47.

| Statements | Resolved | Rate, 95% interval over changes | 50% size horizon |
|---|---|---|---|
| mined | 56 of 168 | 33% (14% to 50%) | 32 lines |
| rewritten | 123 of 168 | 73% (60% to 85%) | 261 lines |

Task by task (same task, rewritten minus mined, averaged over tasks):

| Tasks | Count | Difference |
|---|---|---|
| with a rewritten statement | 44 | +49 points (+35 to +63) |
| unchanged, same statement both runs | 12 | +6 points (0 to +14) |

The unchanged row is the control. Those 12 tasks got the identical prompt twice, so their difference is run-to-run noise, and it's small. The 49 points on the other 44 come from the statements.

With the statements fixed, size starts to mean something: S tasks 100%, M 81%, L 39%, XL 40%. On the mined statements the curve was mostly noise, because the statement decided the outcome before size could.

### Did the rewrites leak the answers?

They were written from each task's diff and its hidden tests, so the obvious worry is that they copied the tests. On December 22 every one was checked against its tests: a script listed each quoted value in a statement that exists nowhere in the repo before the change but appears in the lines the change added, then each statement was read against a rubric. Allowed: the behavior, and output a person reads (error messages, log lines, status codes, header names). Not allowed: values lifted from the tests' examples (sample counts, timestamps, test IPs), and implementation details an issue wouldn't fix in advance (exact SQL text, how many queries, a declaration shaped to match a test's regex).

24 of the 44 had leaks, nearly all of them sample values copied from the tests. They're trimmed in `tasks/rewrites.json`; the version the December 21 run used is kept as `tasks/rewrites-v1.json`, and `tasks/rewrites-v2-log.md` says what came out of each. Six tasks are named in that log as underspecified (not yet marked in `tasks.json`, which is for a person's review): their tests pin down something no issue would say (an exact hash length, a regex over the page source, which call writes a file), so any statement that passes them gives something away.

The 20 rewrites that needed no trimming are the clean test of the claim:

| Tasks | Mined | Rewritten (Dec 21) | Trimmed (Dec 23) |
|---|---|---|---|
| 20 with a rewrite that had no leak | 16 of 60 | 52 of 60 | |
| 24 with a rewrite that was trimmed after | 24 of 72 | 53 of 72 | 52 of 72 |
| 12 with no rewrite | 16 of 36 | 18 of 36 | |

So the jump holds where nothing leaked: 27% to 87% on those 20. On the 24 that were trimmed, taking the copied test values out cost one try in 72 (53 to 52), for about $1.15. Whatever the leaks were worth, it wasn't much: Haiku solved those tasks from the description of the behavior, not from the sample values.

The suite's baseline with every statement in its current form is 122 of 168 tries (73%). 18 tasks fail at least once and 13 fail all three tries; those 18 are where the team runs look. The Dec 23 rerun's results were read back from its job log after its results branch failed to push, so they're in `results/recovered/`, without patches or transcripts (its README says why).

The finding, put plainly: this suite, as mined, mostly measured how much of the original request survived into the pull request or commit text. A fair version needs statements written for the agent, and checked against the tests for leaks like this.

## Teams against one agent

The question from [TEAMS.md](TEAMS.md): on the tasks one agent misses, does a team do better than one agent given about the same money? December 23 and 24, Haiku 5.5 throughout, on the 18 tasks that failed at least once in the 73% baseline, 3 tries per team.

| Arm | Solved | Rate, 95% interval | Cost | Per solve |
|---|---|---|---|---|
| One agent, fresh tries | 47 of 208 | 23% (17% to 29%) | $3.92 | $0.083 |
| Team of 2 | 14 of 54 | 26% (16% to 39%) | $1.40 | $0.100 |
| Team of 4 | 15 of 54 | 28% (18% to 41%) | $1.60 | $0.107 |

| Team | Against | Team | Solo | Difference, 95% interval | Tasks |
|---|---|---|---|---|---|
| Team of 2 | one try | 26% | 23% | +3 points (-2 to +8) | 18 |
| Team of 2 | best of 2 tries | 26% | 29% | -3 points (-9 to +1) | 18 |
| Team of 4 | one try | 28% | 23% | +5 points (0 to +11) | 18 |
| Team of 4 | best of 4 tries | 28% | 34% | -7 points (-15 to +0) | 18 |

**No.** A team of 2 or 4 lands where one agent lands. Against the best of k solo tries, the comparison a team has to win to be worth building, both teams come out behind, though the intervals touch zero. A team of 4 cost about 3 cents a try, so it was cheaper than four solo tries (about 8 cents) and dearer than one (about 2), and it still didn't do better than either by enough to show.

Eleven of the 18 tasks were never solved by anyone: not in 11 or 12 fresh solo tries each, not by a team of 2 or 4. Splitting a task Haiku can't do doesn't make it doable. Every gain sits on the tasks it solves some of the time.

### The comparison that would have lied

The obvious solo baseline was the tries already paid for. They're the tries the 18 tasks were picked by: each task is on the list because at least one of them failed. On those tries Haiku solved 8 of 54 (15%). Fresh tries on the same tasks solved 23%. Against the old tries, teams of 2 and 4 looked 11 and 13 points better, which is just tasks passing on another roll of the dice. The fresh tries were run because of exactly that worry, and they're what the tables use.

### How the teams failed

From the trace reader (`node bench/trace.ts <run>.jsonl`), across the 108 team tries:

| Tag | Group | Team of 2 | Team of 4 |
|---|---|---|---|
| Every part merged and the tests still failed | nobody checked the result | 38 | 29 |
| The planner kept the task whole | set up wrong | 10 | 11 |
| A part clashed with work already merged | agents worked against each other | 5 | 11 |
| A worker changed nothing | agents worked against each other | 2 | 2 |

The biggest number is the plainest: parts merged cleanly and the combined answer was wrong, and this team has nobody whose job is to run the tests on it. Clashes double going from 2 workers to 4, which is what you'd expect from more people editing the same few files. The planner chose not to split about one task in five, so some of the team tries were really solo tries with a planner's overhead.

### A team with a checker

The obvious fix for the biggest failure: after the merge, run the repo's own tests on the combined answer, and if something broke, a part got lost or nothing changed, send it back to one more agent with what was found. The checker runs only the tests a single agent could run itself; the grading tests are never in its folder ([TEAMS.md](TEAMS.md#the-checker) has the details). Same 18 tasks, 3 tries, team of 2, December 24.

| Arm | Solved | Rate, 95% interval | Cost |
|---|---|---|---|
| Team of 2 | 14 of 54 | 26% (16% to 39%) | $1.40 |
| Team of 2 with a checker | 15 of 54 | 28% (18% to 41%) | $1.42 |

| Team | Against | Difference, 95% interval |
|---|---|---|
| With a checker | one solo try | +5 points (+1 to +9) |
| With a checker | best of 2 solo tries | -2 points (-4 to 0) |
| With a checker | the same team without one | +2 points (0 to +6) |

**One more solve, on one task.** The checker passed the merged answer 42 times out of 54, and 32 of those were wrong. It sent 12 back; 6 of those ended up right and 6 didn't. The repairs were cheap (about a cent each), so the checker cost almost nothing, and bought almost nothing.

It's the same story as the allocator below: on these tasks the repo's own tests can't tell a right answer from a wrong one. The merged answers weren't failing visible tests; they were failing tests nobody had written yet. A checker is only as good as what it checks against, and this one checks against the old tests. Beating the best of k solo tries needs a check that knows something new: tests written for the task, a reviewer that reads the statement against the diff, or both. Writing tests first is the next thing worth trying, and it would need its own money.

What it doesn't settle: one model, 18 tasks, 3 team tries per arm.

Spend for all of it, December 23 and 24: about $9.50 of the $11 approved (the rerun of the trimmed statements, three teams, and 208 fresh solo tries). The transcripts and patches are on each run's `bench-results/` branch rather than here, to keep this repo small.

## Spending a budget across tasks

The compute allocator (`allocate.ts`) asks a narrower question than the teams did: with a fixed pile of money and a list of tasks, which tasks get another try? Spending evenly wastes money on tasks that are already done. Spending by the grade is cheating, since the grading tests are the answer key. What an agent could really have is the repo's own tests, the same ones the checker in `team.ts` runs. A try is "green" when its patch applies, changes something, and breaks no visible test that passed before.

Nothing here paid for a try. The 208 fresh solo tries on the 18 hard tasks were already bought; their patches were replayed through the visible tests for free (`bench/results/signals/fresh-solo-18.jsonl`), then each policy was run on 2,000 draws, with tasks resampled by cluster and each task's tries shuffled.

| Policy | Solved | 95% interval | Against one try | Spend | Tries |
|---|---|---|---|---|---|
| 1 try each | 23% | 5% to 44% | | $0.34 | 18 |
| 2 tries each | 25% | 6% to 47% | +2 (-6 to +12) | $0.68 | 36 |
| 4 tries each | 26% | 6% to 47% | +3 (-5 to +12) | $1.36 | 72 |
| Until green, at most 4 | 26% | 6% to 47% | +3 (-5 to +12) | $0.53 | 26 |
| $0.68 shared, at most 4 per task | 26% | 6% to 47% | +3 (-6 to +12) | $0.52 | 26 |
| Best of 2, picked by the grader | 29% | 11% to 53% | +6 (0 to +18) | $0.68 | 36 |
| Best of 4, picked by the grader | 34% | 12% to 59% | +11 (0 to +29) | $1.36 | 72 |

Two things fall out.

**Stopping at green saves money and nothing else.** "Until green" gets what "4 each" gets for 39% of the money, because most tries come back green on the first go. But "4 each" barely beats one try either. More tries only help if you can tell which one is right.

**The visible tests can't tell.** 157 of the 208 tries came back green, and 36 of those were right (23%). Of the 51 that weren't green, 11 were right (22%). On these tasks, green says nothing about whether an answer is right. The worst case is one task where 11 of 12 tries were right and only one came back green: the real fix rewrites an existing test, so the old version fails on a correct answer. The gap between the grader picking (34% at 4 tries) and the signal picking (26%) is 8 points, and that's what a better checker could be worth here. The interval on that gap is wide, and it's an upper bound: no real checker is the answer key.

What it doesn't settle: these are the 18 tasks Haiku finds hardest, where nearly everything is wrong. On the full suite, where most tasks get solved on the first try, stopping early should matter more. The earlier runs didn't keep their patches, so that has to wait for a run that does.

## The fleet runner

`run.ts` does one attempt at a time. `fleet.ts` does many, which is what a team of agents needs and what a real run needs once attempts take minutes.

- **Two pools.** An attempt is a solve step (the agent, in its snapshot) and a grade step (the patch on a fresh snapshot, then the tests). At most N solve steps and G grade steps run at once. They're separate because they cost different things: a real solve step is mostly waiting on the model, and a grade step is all CPU.
- **A process per step.** Each step is `node bench/attempt.ts` in its own process group with its own temp folder, killed whole if it runs past its time. A free agent's solve step and every grade step run in an empty network namespace (`unshare --net`), where loopback works and nothing else does, so a test that starts a local server still passes and a patch can't call out. A paid agent keeps the network, since it has to reach the API. Where unprivileged namespaces aren't allowed (Ubuntu 24.04's default, which includes GitHub's runners), the fleet says so and runs without one.
- **One budget.** With N attempts in flight, the sequential rule ("stop when spent plus one more cap would pass the limit") can overspend by N minus 1 caps, because N attempts pass the check before any reports back. The fleet reserves a whole cap before an attempt starts and settles it when the attempt reports, so spent plus reserved never passes the limit. A step killed for time is charged its whole cap.
- **Shared packages, separate copies.** Every attempt gets a hard-linked copy of the installed packages, with the shared files read-only. New files (like a test runner's cache) land in the copy. Read-only stops a process that isn't root. For one that is, an edit in place reaches the shared install, the fingerprint check catches it, and the attempt scores `tampered`. In that case another attempt graded at the same moment could have run against the edited file; nothing catches that yet.

### Load test

`node bench/load.ts` puts the 56 tasks through the fleet at 8, 16 and 32 agents at once, with a simulated agent that takes a median of 20 seconds per attempt (standing in for the model) and real grading, on a 4-CPU machine with 4 graders. Full table in [LOAD.md](LOAD.md).

| Agents at once | Attempts per minute | Wait for a grader, p95 | Graders busy |
|---|---|---|---|
| 8 | 15.7 | 9.6 s | 48% |
| 16 | 24.9 | 31.3 s | 82% |
| 32 | 26.1 | 41.1 s | 87% |

Going from 16 to 32 agents buys 5%. Past about 16, the agents spend their time waiting for a grader, because running the tests is the expensive part and there are only 4 CPUs. The simple model, min(agents / solve time, graders / grade time), overestimates by 15 to 20%, which is roughly process start-up and the slow tail at the end of a short run. Every attempt got the same verdict at all three levels, so nothing leaks between attempts running side by side.

The number that matters for a real run is different: a real solve step takes minutes and costs money, so the fleet will sit on the model, not the graders. This test says the graders won't be the problem until about 4 agents per CPU at these task sizes.

## Spend

Controls are free. A real agent (`--agent claude` or `claude:<model>`) bills the Anthropic account, so `run.ts` refuses to start without `--spend-limit`. Each attempt gets its own cap (`--attempt-budget`, passed to Claude Code as `--max-budget-usd`), and the runner stops starting attempts once what it has spent plus the next attempt's cap would pass the limit. The limit holds even if every attempt burns its whole cap. `--dry-run` prints the worst case and starts nothing.

Real runs happen in GitHub Actions, in [`.github/workflows/bench.yml`](../.github/workflows/bench.yml), started by hand. It uses the same short-lived token trade as the nightly runs, so there is no stored key, and it refuses any limit over `CEILING_USD` in that file (5 dollars today). Graded results land on a `bench-results/...` branch; moving them to main is a pull request like anything else. The workflow also takes `statements` (mined or rewritten) and `concurrency`; above 1 it uses the fleet runner, whose ledger reserves each attempt's cap before it starts.

Each paid attempt's whole transcript (Claude Code's event stream) and its patch are kept, gzipped, in a folder beside its results file (`<run>.traces/<task>-s<seed>.jsonl.gz` and `.patch.gz`), and go to the results branch with them. A paid try is never thrown away: best of k, for one, can be worked out later from tries already paid for. That's what the trace reader will read. The agent can only read the repo and run its tests, so a transcript holds public code, test output and Claude Code's own start-up details (version, tools, working folder), and no credentials.

The limit trusts the cost Claude Code reports for each attempt, which it works out from list prices. A spend limit on the Anthropic workspace itself is the second fence, and it doesn't trust anything here.

## What isn't done

- **The suite has 56 tasks.** The first 30 needed nothing but Node. Installing each repo's locked packages (December 21) added 26 more, including the first from platform and grounded. Four more were found but left out: their hidden tests start a local TLS server and run the scanner against it with `spawnSync`, and in the sandbox where I validate, they hang. They'd probably pass in GitHub's runners, so validating there is the fix.
- **No person has read a task yet.**
- **The hand-written statements (`tasks/rewrites.json`, 44 of them) have been checked for leaks by a script and a model, not by a person.** They were written by Claude from each task's real diff and hidden tests, with the rule "write the issue a careful maintainer would have filed, no code, no mention of tests". Where the tests check an exact message or format, the statement states it as a requirement. That makes them closer to a spec than to a typical issue, so a run on them is closer to "can it build what's specified" than "can it work out what's wanted". Both are worth knowing; they aren't the same number. The mined statements stay the default, and results from `--statements rewritten` are labeled.
- **Nine tasks need Postgres** (platform's eight, and one of grounded's). The harness starts a throwaway one from the PostgreSQL 16 binaries in `/usr/lib/postgresql/16`, running as the `postgres` user when it's run as root. GitHub's Ubuntu runners have those binaries; other machines may not.

## Running it

From the repo root, with clones of the target repos next to this one:

```bash
# turn history into candidates (reads pull requests and issues with gh, cached)
node bench/mine.ts ../pq-tracker mitthoma/pq-tracker bench/candidates/pq-tracker.json

# run the tests and keep the candidates that are real tasks
node bench/validate.ts .. bench/candidates/*.json --runs 3

# free controls
node bench/run.ts --agent oracle --repos .. --out bench/results/controls/oracle.jsonl

# a real agent: see the worst case first
node bench/run.ts --agent claude --seeds 3 --attempt-budget 0.50 --spend-limit 40 --dry-run

# the report
node bench/report.ts bench/results/controls/*.jsonl > bench/RESULTS.md
```

## Files

| File | What it does |
|---|---|
| `mine.ts` | history to candidates |
| `statement.ts` | what an agent is told, from an issue, a pull request or a commit |
| `interface.ts` | names the hidden tests import that don't exist yet |
| `paths.ts` | which files are tests, which are settings, what counts as tampering |
| `runners.ts`, `reporter.mjs` | running `node --test`, jest or vitest on chosen files and reading results back by test name |
| `workspace.ts` | snapshots with no future history; patches; dependency cache |
| `services.ts` | a throwaway Postgres for tasks that need one |
| `validate.ts` | candidates to tasks |
| `agents.ts` | the controls, and Claude Code headless |
| `grade.ts` | one attempt to one verdict |
| `run.ts` | an agent over the suite, under a spend limit |
| `stats.ts` | intervals, bootstrap, pass@k, the size horizon |
| `sim.ts` | simulated agents with a planted skill; how well the suite can recover it |
| `report.ts` | `RESULTS.md` |
| `fleet.ts` | many attempts at once: two pools, sandboxed child processes, one budget |
| `attempt.ts` | one step of one attempt, run by the fleet as its own process |
| `load.ts` | the fleet at several concurrency levels; `LOAD.md` |
| `TEAMS.md` | the plan for the teamwork eval and scaling curve, written before the paid runs |
| `team.ts` | a team as one agent: planner, workers in their own copies, a three-way merge, a timeline |
| `trace.ts` | the trace reader: one lane per agent, the critical path, and failure tags for team attempts |
| `teams.ts` | teams against fresh solo tries: one try, and the best of k |
| `allocate.ts` | the compute allocator: replays paid tries under spending policies, by the visible-test signal |
| `sandbox/lo-up.py` | turns loopback on inside an empty network namespace, where there's no `ip` |

Like the runner, nothing here has a runtime dependency: it all runs with plain `node`.
