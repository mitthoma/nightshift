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
| sim:100 | 90 | 38 | 42% (29% to 57%) | 0 | 0 | $0.00 | 88 lines |
| claude:claude-haiku-5-5 | 90 | 19 | 21% (8% to 37%) | 0 | 33 | $1.38 | 7 lines |
| claude:claude-haiku-5-5 | 168 | 56 | 33% (14% to 50%) | 0 | 80 | $2.54 | 32 lines |
| claude:claude-haiku-5-5, rewritten statements | 168 | 123 | 73% (60% to 85%) | 0 | 81 | $2.47 | 261 lines |

The splits below use Wilson intervals over attempts. Tries of the same task are not independent, so these intervals are narrower than they should be; read them as rough.

#### sim:100, split

| Statement from | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| commit | 5 | 15 | 5 | 33% (15% to 58%) |
| issue | 8 | 24 | 13 | 54% (35% to 72%) |
| pull-request | 17 | 51 | 20 | 39% (27% to 53%) |

| Size | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| L | 8 | 24 | 9 | 38% (21% to 57%) |
| M | 13 | 39 | 18 | 46% (32% to 61%) |
| S | 4 | 12 | 11 | 92% (65% to 99%) |
| XL | 5 | 15 | 0 | 0% (0% to 20%) |

| Repo | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| datacentersnearme | 9 | 27 | 5 | 19% (8% to 37%) |
| nightshift | 3 | 9 | 6 | 67% (35% to 88%) |
| pq-tracker | 18 | 54 | 27 | 50% (37% to 63%) |

#### claude:claude-haiku-5-5, split

| Statement from | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| commit | 5 | 15 | 0 | 0% (0% to 20%) |
| issue | 8 | 24 | 18 | 75% (55% to 88%) |
| pull-request | 17 | 51 | 1 | 2% (0% to 10%) |

| Size | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| L | 8 | 24 | 5 | 21% (9% to 40%) |
| M | 13 | 39 | 13 | 33% (21% to 49%) |
| S | 4 | 12 | 1 | 8% (1% to 35%) |
| XL | 5 | 15 | 0 | 0% (0% to 20%) |

| Repo | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| datacentersnearme | 9 | 27 | 0 | 0% (0% to 12%) |
| nightshift | 3 | 9 | 0 | 0% (0% to 30%) |
| pq-tracker | 18 | 54 | 19 | 35% (24% to 49%) |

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

#### claude:claude-haiku-5-5, rewritten statements, split

| Statement from | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| commit | 21 | 63 | 59 | 94% (85% to 98%) |
| issue | 12 | 36 | 18 | 50% (34% to 66%) |
| pull-request | 23 | 69 | 46 | 67% (55% to 77%) |

| Size | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| L | 12 | 36 | 14 | 39% (25% to 55%) |
| M | 25 | 75 | 61 | 81% (71% to 89%) |
| S | 14 | 42 | 42 | 100% (92% to 100%) |
| XL | 5 | 15 | 6 | 40% (20% to 64%) |

| Repo | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| datacentersnearme | 15 | 45 | 28 | 62% (48% to 75%) |
| grounded | 4 | 12 | 3 | 25% (9% to 53%) |
| nightshift | 7 | 21 | 18 | 86% (65% to 95%) |
| platform | 9 | 27 | 18 | 67% (48% to 81%) |
| pq-tracker | 21 | 63 | 56 | 89% (79% to 95%) |

### claude:claude-haiku-5-5: rewritten statements against mined, 30 tasks in common

Per-task resolve rate with the rewritten statements minus with the mined ones, averaged over tasks, with a 95% bootstrap interval over tasks.

| Tasks | Count | Difference |
|---|---|---|
| Rewritten | 22 | +68 points (+50 to +85) |
| Unchanged (same statement both times) | 8 | +0 points (+0 to +0) |
| All | 30 | +50 points (+33 to +67) |

### claude:claude-haiku-5-5: rewritten statements against mined, 56 tasks in common

Per-task resolve rate with the rewritten statements minus with the mined ones, averaged over tasks, with a 95% bootstrap interval over tasks.

| Tasks | Count | Difference |
|---|---|---|
| Rewritten | 44 | +49 points (+35 to +63) |
| Unchanged (same statement both times) | 12 | +6 points (+0 to +14) |
| All | 56 | +40 points (+27 to +52) |

