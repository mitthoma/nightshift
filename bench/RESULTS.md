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
| claude:claude-haiku-5-5 | 168 | 56 | 33% (14% to 50%) | 0 | 80 | $2.54 | 32 lines |

The splits below use Wilson intervals over attempts. Tries of the same task are not independent, so these intervals are narrower than they should be; read them as rough.

#### claude:claude-haiku-5-5, split

| Statement from | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| commit | 21 | 63 | 38 | 60% (48% to 71%) |
| issue | 12 | 36 | 16 | 44% (30% to 60%) |
| pull-request | 23 | 69 | 2 | 3% (1% to 10%) |

| Size | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| L | 12 | 36 | 5 | 14% (6% to 29%) |
| M | 25 | 75 | 29 | 39% (28% to 50%) |
| S | 14 | 42 | 22 | 52% (38% to 67%) |
| XL | 5 | 15 | 0 | 0% (0% to 20%) |

| Repo | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| datacentersnearme | 15 | 45 | 17 | 38% (25% to 52%) |
| grounded | 4 | 12 | 3 | 25% (9% to 53%) |
| nightshift | 7 | 21 | 12 | 57% (37% to 76%) |
| platform | 9 | 27 | 5 | 19% (8% to 37%) |
| pq-tracker | 21 | 63 | 19 | 30% (20% to 42%) |
