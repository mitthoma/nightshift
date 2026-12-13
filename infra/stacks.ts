// The AWS side of nightshift, in two independent stacks.
//
//   NightshiftStarter  starts workflows at the minute asked for.
//   NightshiftRunner   machines in this account that run the agent job.
//
// GitHub Actions still decides what a run may do. Nothing here can write to a
// repository: the starter holds a token that can only start workflows, and
// the runner machines get whatever the workflow's own job permissions give.

import { Duration, RemovalPolicy, Stack, TimeZone } from 'aws-cdk-lib';
import type { StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as targets from 'aws-cdk-lib/aws-scheduler-targets';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';

export interface ScheduleEntry {
  name: string;
  what: string;
  repo: string;
  workflow: string;
  hour: string;
  minute: string;
  inputs?: Record<string, string>;
}

export interface StarterProps extends StackProps {
  owner: string;
  timeZone: string;
  schedules: ScheduleEntry[];
  /** Off until the token has a real value, so the first deploy cannot fail every night. */
  schedulesOn: boolean;
  alertEmail?: string;
}

export class StarterStack extends Stack {
  constructor(scope: Construct, id: string, props: StarterProps) {
    super(scope, id, props);

    // Created with a placeholder. The real value is pasted in by hand in the
    // AWS console and never passes through this code or a deploy log.
    const token = new secrets.Secret(this, 'GithubToken', {
      secretName: 'nightshift/github-dispatch-token',
      description: 'Fine-grained GitHub token. Actions: read and write, on the scheduled repositories only.',
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const logGroup = new logs.LogGroup(this, 'StarterLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const starter = new lambda.Function(this, 'Starter', {
      description: 'Starts one GitHub Actions workflow.',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'dispatch.handler',
      code: lambda.Code.fromAsset(new URL('./lambda', import.meta.url).pathname, { exclude: ['*.test.mjs'] }),
      timeout: Duration.seconds(15),
      memorySize: 128,
      logGroup,
      environment: { TOKEN_SECRET_ARN: token.secretArn, ALLOWED_OWNER: props.owner },
    });
    token.grantRead(starter);

    for (const entry of props.schedules) {
      new scheduler.Schedule(this, `Schedule-${entry.name}`, {
        scheduleName: `nightshift-${entry.name}`,
        description: entry.what,
        enabled: props.schedulesOn,
        schedule: scheduler.ScheduleExpression.cron({ minute: entry.minute, hour: entry.hour, timeZone: TimeZone.of(props.timeZone) }),
        target: new targets.LambdaInvoke(starter, {
          input: scheduler.ScheduleTargetInput.fromObject({ repo: entry.repo, workflow: entry.workflow, inputs: entry.inputs ?? {} }),
          retryAttempts: 2,
          maxEventAge: Duration.minutes(30),
        }),
      });
    }

    // A night that did not start should not be found out a week later.
    const topic = new sns.Topic(this, 'Alerts', { displayName: 'nightshift starter' });
    if (props.alertEmail) topic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));
    new cloudwatch.Alarm(this, 'StartFailed', {
      alarmDescription: 'A scheduled start failed. The workflow did not run.',
      metric: starter.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new actions.SnsAction(topic));
  }
}

export interface RunnerProps extends StackProps {
  /** owner/name of each repository whose agent job may run here. */
  targets: string[];
}

/** The CodeBuild project name for a repository. The workflow's runs-on label must match it. */
export function runnerName(repo: string): string {
  return `nightshift-${repo.split('/')[1]}`;
}

export class RunnerStack extends Stack {
  constructor(scope: Construct, id: string, props: RunnerProps) {
    super(scope, id, props);

    for (const repo of props.targets) {
      const [owner, name] = repo.split('/');
      // One machine per job, started when GitHub queues the job and thrown away after.
      // The job runs in the repository that calls nightshift, so that is where the webhook goes.
      new codebuild.Project(this, `Runner-${name}`, {
        projectName: runnerName(repo),
        description: `Runs the nightshift agent job for ${repo}.`,
        source: codebuild.Source.gitHub({
          owner,
          repo: name,
          webhook: true,
          webhookFilters: [codebuild.FilterGroup.inEventOf(codebuild.EventAction.WORKFLOW_JOB_QUEUED)],
        }),
        environment: { buildImage: codebuild.LinuxBuildImage.STANDARD_7_0, computeType: codebuild.ComputeType.SMALL },
        timeout: Duration.minutes(60),
        queuedTimeout: Duration.minutes(10),
        concurrentBuildLimit: 1,
        logging: {
          cloudWatch: {
            logGroup: new logs.LogGroup(this, `RunnerLogs-${name}`, { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
          },
        },
      });
    }
  }
}
