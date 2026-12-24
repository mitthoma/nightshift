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
| team:2+check:claude:claude-haiku-5-5, rewritten statements | 54 | 15 | 28% (9% to 48%) | 1 | 26 | $1.42 | 71 lines |

The splits below use Wilson intervals over attempts. Tries of the same task are not independent, so these intervals are narrower than they should be; read them as rough.

#### team:2+check:claude:claude-haiku-5-5, rewritten statements, split

| Statement from | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| commit | 3 | 9 | 6 | 67% (35% to 88%) |
| issue | 7 | 21 | 4 | 19% (8% to 40%) |
| pull-request | 8 | 24 | 5 | 21% (9% to 40%) |

| Size | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| L | 8 | 24 | 4 | 17% (7% to 36%) |
| M | 6 | 18 | 8 | 44% (25% to 66%) |
| S | 1 | 3 | 3 | 100% (44% to 100%) |
| XL | 3 | 9 | 0 | 0% (0% to 30%) |

| Repo | Tasks | Attempts | Resolved | Rate, 95% interval |
|---|---|---|---|---|
| datacentersnearme | 7 | 21 | 5 | 24% (11% to 45%) |
| grounded | 3 | 9 | 0 | 0% (0% to 30%) |
| nightshift | 2 | 6 | 3 | 50% (19% to 81%) |
| platform | 3 | 9 | 0 | 0% (0% to 30%) |
| pq-tracker | 3 | 9 | 7 | 78% (45% to 94%) |
