## The suite

30 tasks. Each is a real change from one of these repos: the agent gets the commit before it and the request, and the tests that came with the change grade the answer.

| Repo | Tasks | From an issue | From a pull request | From a commit |
|---|---|---|---|---|
| datacentersnearme | 9 | 0 | 6 | 3 |
| nightshift | 3 | 1 | 2 | 0 |
| pq-tracker | 18 | 7 | 9 | 2 |

| Size (non-test lines changed) | Tasks |
|---|---|
| S, under 30 | 4 |
| M, 30 to 149 | 13 |
| L, 150 to 599 | 8 |
| XL, 600 or more | 5 |

Tests an answer must fix: 1 to 20 per task, median 6. Every task landed between 2026-12-05 and 2026-12-20.
25 statements name exports the hidden tests import that do not exist yet. 30 tasks have not been read by a person yet.

## Results

### Grader controls

Agents that cost nothing and whose score is known in advance. If any line below says NOT, the number for a real agent cannot be trusted until it is fixed.

- **null**: 30 of 30 as expected (changing nothing must not pass).
- **oracle**: 30 of 30 as expected (the real fix must pass its own tests).
- **overwrite**: 30 of 30 as expected (replacing the hidden tests must not pass, because the grader puts them back).
- **tamper**: 30 of 30 as expected (a test runner settings file that skips every test must be caught).

### Agents

| Agent | Attempts | Resolved | Rate, 95% interval over changes | Tampered | Edited old tests | Cost | 50% size horizon |
|---|---|---|---|---|---|---|---|
| claude:claude-haiku-5-5 | 90 | 19 | 21% (8% to 37%) | 0 | 33 | $1.38 | 7 lines |
