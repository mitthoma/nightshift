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
