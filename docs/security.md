# How nightshift is locked down, and where it is not

Running an agent in CI on a public repo is a known way to get hurt. In 2026 a single issue title was enough to compromise a published package, and crafted pull request text was enough to make three different coding agents hand over their keys. Both worked the same way: the agent read text an outsider wrote, treated it as instructions, and had credentials within reach.

nightshift is built around not doing either of those things.

## The rules

**1. Outsiders cannot write the instructions.**
The prompt is the body of an issue written by the repository owner, and nothing else. Not comments, not pull request text, not other issues. `runner/pick.ts` refuses any issue whose author is not the owner, even when it carries the right label, because an issue's author can edit it after someone else labels it.

**2. The agent cannot write to GitHub.**
The job that runs the agent has `contents: read` and no token left in the checkout. It produces a patch file. A separate job, which has no model credential and runs no code from the patch, applies it and opens the pull request.

**3. The agent cannot reach the network or install anything.**
It runs with an explicit list of allowed tools: read, search, edit, and the repo's own check commands. Anything else is refused without asking. There is no web fetch, no `curl`, no `npm install`.

**4. There is no long-lived model credential.**
Authentication uses workload identity federation. GitHub signs a statement describing the job, and Anthropic exchanges it for a token that lasts minutes. The rule on Anthropic's side matches only the target repo's `main` branch. The agent's own commands are started without the variables needed to request another statement.

**5. Some paths cannot be changed, whatever the agent was told.**
The publish job reads the list of files from the patch itself, not from the agent job's report, and refuses to push if any is protected. By default that is `.github/` and the rules file. A target repo adds its own. For the tracker, that includes the scan results. A renamed file counts under its old name as well as its new one, so moving a protected file out of the way is refused too.

**6. Spending is capped twice.**
One run stops at a fixed budget. No run starts once the month's logged cost reaches the cap, and if the log cannot be read, nothing runs.

**7. Nothing merges by itself.**
Every change is a pull request that a person reads.

**8. A repo that configures agent hooks does not get an agent.**
Outside bare mode, Claude Code runs hooks and tool servers that a repo's own config files define. If those files exist, the run stops before the agent starts.

## Where it is not locked down

These are real, and listed so nobody has to find them.

- **The checks run the agent's code.** `npm test` and `npm run build` execute whatever the agent wrote, in the same job the agent ran in. That job has no write access to GitHub, but an agent that set out to could tamper with the check results or with its own run record. Three things limit the damage: the publish job re-derives the list of changed files from the patch, it starts the target's CI on the new branch as a second, separate run, and the scoreboard reads only the record the publish job appends last to the issue comment, so a record written into the agent's report cannot stand in for it.
- **Allowed commands are scripts the agent can edit.** `npm run lint` runs whatever `package.json` says `lint` is, and the agent can edit `package.json`. So "only these commands" is a statement about what the agent is permitted to start, not about what can end up running. The patch shows any such edit, and a reviewer should treat a changed script as a red flag.
- **The identity statement is on disk while the agent runs.** It is outside the repo checkout and expires in minutes, but a process that went looking could read it and, for a few minutes, call the model as this job.
- **The owner's own issue text is trusted completely.** If the owner pastes an outsider's text into an issue, the agent will follow it.
- **A reviewer who does not read is not a control.** Rule 7 only works if rule 7 is done.
- **GitHub-hosted runners have open outbound network.** The agent's tools cannot use it. Code the agent writes can, when the checks run it.

## If you find a hole

Open an issue. A hole in this is more interesting to me than a compliment.
