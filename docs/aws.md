# nightshift on AWS

Two pieces, each optional and each deployable by itself. Both are defined in [`infra/`](../infra) and neither has been deployed yet. This page is the plan and the steps.

| Piece | What it fixes | What it adds |
|---|---|---|
| **Starter** | GitHub's scheduler starts the daily jobs many hours late. The December 12 scan was due at 09:23 UTC and started at 01:15 UTC the next day, and no scan landed on December 9 at all | A schedule in AWS that presses "Run workflow" at the minute asked for, and an alarm when it fails |
| **Runner** | The agent job runs on a GitHub-hosted machine that nobody here controls | The agent job runs on a machine in this account that exists for one job and is then thrown away |

GitHub Actions still does everything else. The three jobs, their permissions, the patch hand-off and the pull request are unchanged. AWS holds no credential that can write to a repository.

## What it does not fix yet

**Outbound network is still open.** The security notes list this as a known gap: code the agent writes can reach the internet when the checks run it. Moving the job to AWS does not close that by itself. It makes closing it possible, because the machine now sits on a network that can be restricted. That is a separate change with a real choice in it:

| Option | What it does | Cost and catch |
|---|---|---|
| Block outbound on the GitHub-hosted machine with a hardening action | Allowlist of hosts, enforced inside the job | Free on public repos. No AWS needed. Depends on a third-party action. |
| Private network here with a DNS allowlist | Only listed names resolve | A few dollars a month for a small NAT machine. A hard-coded IP address gets around it. |
| Private network here with AWS Network Firewall | Allowlist enforced on every connection | The right tool, and hundreds of dollars a month running full time. |

## The starter

`infra/schedules.json` lists what starts and when, in US Central time (the `timeZone` in that file). For each entry, EventBridge Scheduler calls one small function (`infra/lambda/dispatch.mjs`) that asks GitHub to start that workflow on `main`.

The function refuses any repository not owned by `mitthoma`, and any name that is not a plain repository, workflow file or branch name. Its only AWS permission is reading one secret.

### Deploy it

You need an AWS account, the AWS CLI signed in, and Node 22.18 or newer.

1. **Create the token on GitHub.** Settings, Developer settings, Fine-grained tokens. Repository access: only the repositories in `schedules.json`. Permissions: Actions, read and write. Nothing else. Pick an expiry you will remember.
2. **Deploy with the schedules off.**
   ```bash
   cd infra
   npm ci
   npx cdk bootstrap        # once per account and region
   npx cdk deploy NightshiftStarter -c alertEmail=you@example.com
   ```
   Confirm the subscription email AWS sends.
3. **Paste the token into Secrets Manager.** AWS console, Secrets Manager, `nightshift/github-dispatch-token`, "Retrieve secret value", "Edit", plaintext, paste, save. The token goes nowhere else.
4. **Try it once by hand.** Lambda console, the Starter function, Test, with this event:
   ```json
   { "repo": "mitthoma/pq-tracker", "workflow": "scan.yml" }
   ```
   A scan should appear under Actions in pq-tracker within a few seconds.
5. **Turn the schedules on.**
   ```bash
   npx cdk deploy NightshiftStarter -c alertEmail=you@example.com -c schedules=on
   ```
6. **Remove the `schedule:` lines from the workflows it now starts**, or each job runs twice: once on time from here and once whenever GitHub gets to it.

### What it costs

At two starts a day this sits inside the always-free allowances for Lambda and EventBridge Scheduler. Secrets Manager charges for the one secret each month, and CloudWatch for the one alarm. Check the current prices before deploying: [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/), [Lambda](https://aws.amazon.com/lambda/pricing/), [EventBridge](https://aws.amazon.com/eventbridge/pricing/).

## The runner

For each repository in `targets.json`, one CodeBuild project named `nightshift-<repo>`. GitHub tells it when a workflow job is queued, it starts a fresh machine, the machine runs that one job, and it is gone. This uses [CodeBuild's support for GitHub Actions runners](https://docs.aws.amazon.com/codebuild/latest/userguide/action-runner.html).

### Deploy it

1. **Connect CodeBuild to GitHub once.** AWS console, CodeBuild, Settings, Connect to GitHub, and approve access to the target repositories. The deploy fails without this, because AWS cannot add the webhook.
2. **Deploy.**
   ```bash
   npx cdk deploy NightshiftRunner
   ```
3. **Point one repository at it.** In that repository's `nightshift.yml`, add one line under `with:`:
   ```yaml
   agent_runner: codebuild-nightshift-pq-tracker-${{ github.run_id }}-${{ github.run_attempt }}
   ```
   The name after `codebuild-` must match the project name exactly. If it does not, the agent job waits in the queue until it times out.
4. **Start one run by hand** and watch the agent job. To go back, delete the line.

### What it costs

CodeBuild bills by the minute a machine runs, with a monthly free allowance for the smallest size. GitHub-hosted machines are free for public repositories, so this is a cost that buys control, not speed. [CodeBuild pricing](https://aws.amazon.com/codebuild/pricing/).

## Not verified

Everything in `infra/` is tested without AWS: the function against a fake GitHub, and the templates by checking what they contain. Nothing has been deployed. Two things in particular are untested until someone does:

- Whether CodeBuild picks up a job that sits inside a reusable workflow called from another repository. AWS's page does not say. The webhook is on the calling repository, which is where GitHub queues the job, so it should. Step 4 of the runner is the test.
- Whether the short-lived model token exchange works from a CodeBuild machine. It uses GitHub's own identity service, so the machine should not matter.

## Taking it down

```bash
npx cdk destroy NightshiftStarter NightshiftRunner
```

Then delete the GitHub token.
