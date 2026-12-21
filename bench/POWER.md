## What the suite can and can't measure

Simulated agents with a skill planted by hand, run through the same statistics as a real run, over the suite's 30 task sizes. Nothing here costs anything.

### Recovering a planted 50% size horizon

| Planted | Tries per task | Recovered (median) | Middle 90% of runs | Runs with no fit |
|---|---|---|---|---|
| 30 lines | 1 | 30 | 7 to 54 | 0 of 200 |
| 30 lines | 3 | 30 | 16 to 44 | 0 of 200 |
| 100 lines | 1 | 104 | 59 to 172 | 0 of 200 |
| 100 lines | 3 | 100 | 75 to 135 | 0 of 200 |
| 300 lines | 1 | 279 | 155 to 588 | 0 of 200 |
| 300 lines | 3 | 289 | 200 to 437 | 0 of 200 |

### Telling two agents apart

Agent B has twice agent A's 50% horizon (100 lines against 50). Power is the share of simulated experiments whose 95% interval for the gap sits above zero.

| Tasks | Tries per task | Power | Pointed the wrong way |
|---|---|---|---|
| 10 | 1 | 14% | 0% |
| 10 | 3 | 38% | 0% |
| 10 | 5 | 50% | 0% |
| 30 | 1 | 29% | 0% |
| 30 | 3 | 82% | 0% |
| 30 | 5 | 95% | 0% |
