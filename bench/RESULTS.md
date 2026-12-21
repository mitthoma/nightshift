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
| claude:claude-haiku-5-5, rewritten statements | 168 | 123 | 73% (60% to 85%) | 0 | 81 | $2.47 | 261 lines |

The splits below use Wilson intervals over attempts. Tries of the same task are not independent, so these intervals are narrower than they should be; read them as rough.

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
