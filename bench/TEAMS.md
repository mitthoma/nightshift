# Teams: the plan

Next up for this suite: does a team of agents beat one agent given the same money, and how does that change as the team grows? This is the plan, written before the paid runs, so it can be held to. The team runner itself is built (`team.ts`, below); nothing paid has run through it.

## What the runs so far already say

Haiku 5.5, rewritten statements, 3 tries per task:

| | Share of tasks solved, 95% interval |
|---|---|
| pass@1 | 73% (60% to 85%) |
| pass@2 | 77% (64% to 88%) |
| pass@3 | 79% (65% to 90%) |

Two more tries buy 6 points, and that's with a perfect judge picking the winner. Haiku either gets a task or doesn't; the misses are the same tasks every time, mostly the L and XL ones. So "run more copies and pick one" has a ceiling near 79% here, and anything a team adds has to come from doing something one agent can't, not from rolling the dice more often. It also says where to look: 12 tasks failed all three tries, and 18 failed at least once.

## The comparison

Every arm gets the same budget per task, in dollars, as k single attempts.

1. **One agent, k times the budget.** One attempt with k times the cap and turns. The baseline that's easy to forget: maybe the agent just needed longer.
2. **Best of k.** k independent attempts, one kept. Picked without peeking at the hidden tests: the patch whose own tests pass, smallest first. pass@k above is the ceiling for this arm.
3. **Team of k.** One planner writes a plan into the workspace; k - 1 workers each take a part in their own copy; a merger combines the patches and runs the tests. Coordination happens through files in the workspace, which also makes it traceable.
4. **Ablations of 3.** No planner (workers split the work themselves from the statement), and no merger (patches applied in order, first conflict loses).

k = 1, 2, 4, 8 is the scaling curve. The fleet runner already runs the attempts side by side under one budget; a team is one attempt made of several solve steps.

## What gets measured

- Resolve rate per arm, with the paired difference against arm 1, task by task. The 12 unchanged-statement tasks keep serving as the noise check.
- Where teams fail, from transcripts: lost context between planner and workers, workers overwriting each other, merges that break tests, plans that are wrong. Those become the failure tags the trace reader will show (MAST's categories, renamed into plain words).
- Cost and wall time per solved task. A team that's 5 points better at 4 times the price is a finding, not a win.

## Cost, before asking for it

At December 21 prices (about 1.5 cents per Haiku try):

- Arms 1 to 3 on all 56 tasks, 3 tries, k = 2 and 4: 3 arms x (2 + 4) x 168 tries' worth, about $45. Too much for now.
- The useful cheap version: only the 18 tasks that failed at least once with the rewritten statements, k = 2 and 4, 3 tries. Best of k comes almost free from single tries already paid for, now that every paid try keeps its patch. Arms 1 and 3 are about $10 together. If teams don't help on the tasks Haiku misses, they won't help on the ones it already solves.

## The team runner

`team.ts` makes a team look like any other agent to the harness, so the fleet, the budget ledger and the grader don't change.

- A planner splits the task into at most k parts and answers with JSON. The Claude planner gets read-only tools and 20% of the attempt's budget; a plan it can't read becomes one part, the whole task.
- Each worker gets its own copy of the snapshot (files copied, installed packages hard-linked) and a statement that puts its part first and the whole task after. The rest of the budget is split evenly between workers, and they run at once.
- The parts are merged into the attempt's snapshot in order with a three-way apply. A part that clashes is left out whole and reported, so a bad merge shows up as a failure with a cause, not as a mystery.
- Every step goes into a timeline (role, part, start, end, cost, outcome), and each worker's transcript is kept, tagged with its part. That's what the trace reader will draw.

Names: `team:<k>:claude[:model]` is the real thing. `team:<k>:planted:<chance>` is a control: a planner that reads the real fix's file list (so it peeks, and is never a result) and workers that do their part with a planted chance. With chance 1 a team must resolve whatever the oracle does; with 0, nothing. Both are tested through the real grader, along with two workers clashing on one file.

## Reading a team attempt

`trace.ts` reads a results file and draws each team attempt as text: one lane per agent on a shared clock, with the critical path (the steps that set how long it took) in `#` and the rest in `=`. Under it go failure tags, sorted into the three groups of the MAST taxonomy (Cemri et al., 2025) in plain words: the task was set up wrong, the agents worked against each other, or nobody checked the combined result. Across a file it counts the tags.

```
node bench/trace.ts bench/results/runs/<run>.jsonl
```

The tags come from the timeline and the grade, not the transcripts, so they say what happened and not why. A planted team on three real tasks, for the record of what it looks like:

```
pq-tracker-pr12 seed 0: resolved, $0.00, 1 of 2 workers used, parallel efficiency 100%
planner |=                                                 |
p0      |                  ###########################     |
merge   |                                            ######|
         0                                             0.1s
  [specification] The planner kept the task whole with 2 workers available.
```

## The paid run, in order

The bench workflow takes `agent: team:K` now. The cheap version above, under a hard $11 for all of it, in this order so a run cut short still leaves pairs to compare:

1. The 24 trimmed statements again, one agent, 3 tries (about $1.10). This makes the baseline clean, and sets which tasks count as misses.
2. Teams of 2 and one agent with twice the budget, on the misses, 3 tries.
3. Teams of 4 and one agent with four times the budget, on the misses, 3 tries.

Each run has its own spend limit, and the limits add up to no more than $11.

## What happened

Run December 23 and 24; the full write-up is in the README, under "Teams against one agent". Short version: teams of 2 and 4 did no better than one agent, and a little worse than the best of k solo tries. Arm 1 (one agent with k times the budget) was dropped before it ran: on these 18 tasks no try had ever come near its budget (3.2 cents of 15 at most) or its turn limit (36 of 60), so more of either would have bought nothing. Arm 2 became fresh solo tries rather than tries already paid for, because the paid ones are the tries the tasks were picked by and would have flattered the teams by about 10 points. The ablations are on hold. A team of 2 with a checker (below) ran on December 24: 15 of 54 against 14 without, for about the same money, because the repo's own tests pass most wrong answers.

## The checker

`team:K+check` is the same team with one more step after the merge. A checker runs the repo's own tests (every test file in the folder, outside end-to-end folders) on the merged answer, the way the grader runs tests. It never sees the grading tests: those aren't in the folder, and a single agent with a shell could run exactly what the checker runs. A test that already failed at the base commit doesn't count against the team.

If the merged answer broke a test that passed before, made a new test that fails, lost a part to a clash, or changed nothing at all, one more agent gets the merged answer, what the check found, the left-out parts' diffs and whatever is left of the attempt's budget. Then the check runs once more, for the record only. The check is free; the repair is the only new cost.

One catch, on purpose: when the real fix rewrites an existing test, the old version of that test fails on a correct answer, and the checker reports it. A single agent running the tests meets the same false alarm, so the arms stay even, but a repairer can talk itself into undoing good work. The trace reader tags it when a repair happens and the attempt still fails.

Free run on the 18 tasks with simulated workers (`team:2+check:planted:0.5`): every check ran, in 0.2 to 22 seconds, and repairs happened where they should. The paid run is in the README, under "A team with a checker".

## Free first

- Simulated teams through the real grader, to check the paired difference can see a 10-point gain on 18 tasks with 3 tries before paying for it. If it can't, the cheap version needs more tries, not more tasks.
- The team runner itself (planner, workers, merger) tested against the fixture repo with scripted agents, the same way the controls test the grader. Done.
- The rerun of the 24 trimmed statements (about $1.10) comes before any of this, so the baseline is clean.
