# Recovered results

The Dec 23 rerun of the 24 trimmed statements (Actions run 51451539935) graded all 72 tries, then failed to push its results branch: main had a workflow change merged while it ran, and GitHub won't let the run's token push a branch carrying the older workflow file. The results file went with the runner.

What's here was read back from the job's log, which prints one line per try. So it has the task, the seed, the verdict, the share of fail-to-pass tests that passed, how many pass-to-pass tests broke, and the cost rounded to the cent. It does not have the patches, the transcripts, or which tests broke. That's why it lives here and not in `runs/`, where the report reads exact files.

The workflow now starts the results branch from main as it is when the run ends, and also keeps the results as an artifact of the run.
