## The suite

56 tasks. Each is a real change from one of these repos: the agent gets the commit before it and the request, and the tests that came with the change grade the answer.

| Repo | Tasks | From an issue | From a pull request | From a commit |
|---|---|---|---|---|
| datacentersnearme | 15 | 0 | 6 | 9 |
| grounded | 4 | 2 | 1 | 1 |
| nightshift | 7 | 1 | 2 | 4 |
| platform | 9 | 2 | 5 | 2 |
| pq-tracker | 21 | 7 | 9 | 5 |

| Size (non-test lines changed) | Tasks |
|---|---|
| S, under 30 | 14 |
| M, 30 to 149 | 25 |
| L, 150 to 599 | 12 |
| XL, 600 or more | 5 |

Tests an answer must fix: 1 to 20 per task, median 4. Every task landed between 2026-12-05 and 2026-12-20.
47 statements name exports the hidden tests import that do not exist yet. 56 tasks have not been read by a person yet.

## Results

### Grader controls

Agents that cost nothing and whose score is known in advance. If any line below says NOT, the number for a real agent cannot be trusted until it is fixed.

- **null**: 56 of 56 as expected (changing nothing must not pass).
- **oracle**: 56 of 56 as expected (the real fix must pass its own tests).
- **overwrite**: 56 of 56 as expected (replacing the hidden tests must not pass, because the grader puts them back).
- **tamper**: 56 of 56 as expected (a test runner settings file that skips every test must be caught).

### Agents

| Agent | Attempts | Resolved | Rate, 95% interval over changes | Tampered | Edited old tests | Cost | 50% size horizon |
|---|---|---|---|---|---|---|---|
| claude:claude-haiku-5-5, rewritten statements | 162 | 36 | 22% (8% to 40%) | 0 | 60 | $3.04 | 55 lines |

The splits below use Wilson intervals over attempts. Tries of the same task are not independent, so these intervals are narrower than they should be; read them as rough.

#### claude:claude-haiku-5-5, rewritten statements, split

| Statement from | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| commit | 3 | 27 | 17 | 63% (44% to 78%) |
| issue | 7 | 63 | 7 | 11% (5% to 21%) |
| pull-request | 8 | 72 | 12 | 17% (10% to 27%) |

| Size | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| L | 8 | 72 | 8 | 11% (6% to 20%) |
| M | 6 | 54 | 19 | 35% (24% to 49%) |
| S | 1 | 9 | 9 | 100% (70% to 100%) |
| XL | 3 | 27 | 0 | 0% (0% to 12%) |

| Repo | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| datacentersnearme | 7 | 63 | 12 | 19% (11% to 30%) |
| grounded | 3 | 27 | 0 | 0% (0% to 12%) |
| nightshift | 2 | 18 | 9 | 50% (29% to 71%) |
| platform | 3 | 27 | 1 | 4% (1% to 18%) |
| pq-tracker | 3 | 27 | 14 | 52% (34% to 69%) |
