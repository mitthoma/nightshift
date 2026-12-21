## What the suite can and can't measure

Simulated agents with a skill planted by hand, run through the same statistics as a real run, over the suite's 56 task sizes. Nothing here costs anything.

### Recovering a planted 50% size horizon

| Planted | Tries per task | Recovered (median) | Middle 90% of runs | Runs with no fit |
|---|---|---|---|---|
| 30 lines | 1 | 30 | 17 to 44 | 0 of 200 |
| 30 lines | 3 | 30 | 22 to 39 | 0 of 200 |
| 100 lines | 1 | 101 | 68 to 157 | 0 of 200 |
| 100 lines | 3 | 99 | 79 to 127 | 0 of 200 |
| 300 lines | 1 | 285 | 174 to 573 | 0 of 200 |
| 300 lines | 3 | 290 | 220 to 439 | 0 of 200 |

### Telling two agents apart

Agent B has twice agent A's 50% horizon (100 lines against 50). Power is the share of simulated experiments whose 95% interval for the gap sits above zero.

| Tasks | Tries per task | Power | Pointed the wrong way |
|---|---|---|---|
| 19 | 1 | 33% | 0% |
| 19 | 3 | 71% | 1% |
| 19 | 5 | 89% | 0% |
| 56 | 1 | 49% | 0% |
| 56 | 3 | 96% | 0% |
| 56 | 5 | 100% | 0% |
