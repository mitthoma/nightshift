import { expect, test } from 'vitest';
import fs from 'node:fs';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { RunnerStack, StarterStack, runnerName } from '../stacks.ts';

const { timeZone, schedules } = JSON.parse(fs.readFileSync(new URL('../schedules.json', import.meta.url), 'utf8'));
const { targets } = JSON.parse(fs.readFileSync(new URL('../../targets.json', import.meta.url), 'utf8'));

function starter(schedulesOn: boolean, alertEmail?: string) {
  const stack = new StarterStack(new App(), 'S', { owner: 'mitthoma', timeZone, schedules, schedulesOn, alertEmail });
  return Template.fromStack(stack);
}

test('one schedule per entry, in US Central time, off until switched on', () => {
  const t = starter(false);
  t.resourceCountIs('AWS::Scheduler::Schedule', schedules.length);
  t.allResourcesProperties('AWS::Scheduler::Schedule', { State: 'DISABLED', ScheduleExpressionTimezone: 'America/Chicago' });
  t.hasResourceProperties('AWS::Scheduler::Schedule', { Name: 'nightshift-pq-tracker-nightshift', ScheduleExpression: 'cron(17 1 * * ? *)' });
  t.hasResourceProperties('AWS::Scheduler::Schedule', { Name: 'nightshift-pq-tracker-scan', ScheduleExpression: 'cron(23 3 * * ? *)' });
});

test('switched on, every schedule is enabled', () => {
  starter(true).allResourcesProperties('AWS::Scheduler::Schedule', { State: 'ENABLED' });
});

test('each schedule tells the function which repository and workflow to start', () => {
  const found = starter(true).findResources('AWS::Scheduler::Schedule');
  const inputs = Object.values(found).map((r: any) => JSON.parse(r.Properties.Target.Input));
  expect(inputs.sort((a, b) => a.workflow.localeCompare(b.workflow))).toStrictEqual([
    { repo: 'mitthoma/pq-tracker', workflow: 'nightshift.yml', inputs: {} },
    { repo: 'mitthoma/pq-tracker', workflow: 'scan.yml', inputs: {} },
  ]);
});

test('every scheduled repository is one nightshift is allowed to work on', () => {
  for (const s of schedules) expect(targets, `${s.repo} is not in targets.json`).toContain(s.repo);
});

test('the function can read the one token and has no other access', () => {
  const t = starter(true);
  t.resourceCountIs('AWS::SecretsManager::Secret', 1);
  t.resourceCountIs('AWS::Lambda::Function', 1);
  const policies = Object.values(t.findResources('AWS::IAM::Policy'));
  const lambdaRole = Object.keys(t.findResources('AWS::IAM::Role', { Properties: { AssumeRolePolicyDocument: { Statement: [{ Principal: { Service: 'lambda.amazonaws.com' } }] } } }))[0];
  const forLambda = policies.filter((p: any) => p.Properties.Roles.some((r: any) => r.Ref === lambdaRole));
  const allowed = forLambda.flatMap((p: any) => p.Properties.PolicyDocument.Statement.flatMap((s: any) => s.Action));
  expect(allowed.sort()).toStrictEqual(['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue']);
});

test('the token value is not in the template', () => {
  const text = JSON.stringify(starter(true).toJSON());
  expect(text).not.toMatch(/ghp_|github_pat_/);
  starter(true).hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: { ALLOWED_OWNER: 'mitthoma', TOKEN_SECRET_ARN: Match.anyValue() } } });
});

test('a failed start raises an alarm, and the email is optional', () => {
  starter(true).resourceCountIs('AWS::CloudWatch::Alarm', 1);
  starter(true).resourceCountIs('AWS::SNS::Subscription', 0);
  starter(true, 'me@example.com').hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'me@example.com' });
});

test('one runner per target, started only by a queued workflow job', () => {
  const t = Template.fromStack(new RunnerStack(new App(), 'R', { targets }));
  t.resourceCountIs('AWS::CodeBuild::Project', targets.length);
  t.hasResourceProperties('AWS::CodeBuild::Project', {
    Name: 'nightshift-pq-tracker',
    Source: { Type: 'GITHUB', Location: 'https://github.com/mitthoma/pq-tracker.git' },
    Triggers: { Webhook: true, FilterGroups: [[{ Type: 'EVENT', Pattern: 'WORKFLOW_JOB_QUEUED' }]] },
    ConcurrentBuildLimit: 1,
    TimeoutInMinutes: 60,
  });
  expect(runnerName('mitthoma/pq-tracker')).toBe('nightshift-pq-tracker');
});

test('the function is small, on Node 22, and does not wait long', () => {
  starter(true).hasResourceProperties('AWS::Lambda::Function', {
    Handler: 'dispatch.handler',
    Runtime: 'nodejs22.x',
    Architectures: ['arm64'],
    Timeout: 15,
    MemorySize: 128,
  });
});

test('a schedule is retried twice and dropped after half an hour, so a late start cannot pile up', () => {
  starter(true).allResourcesProperties('AWS::Scheduler::Schedule', {
    Target: Match.objectLike({ RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 1800 } }),
  });
});

test('each schedule carries its description from schedules.json', () => {
  const t = starter(true);
  for (const s of schedules) t.hasResourceProperties('AWS::Scheduler::Schedule', { Name: `nightshift-${s.name}`, Description: s.what });
});

test('the alarm fires on the first failed start and stays quiet when nothing ran', () => {
  starter(true).hasResourceProperties('AWS::CloudWatch::Alarm', {
    Threshold: 1,
    EvaluationPeriods: 1,
    ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    TreatMissingData: 'notBreaching',
  });
});

test('logs are kept for a month, then deleted', () => {
  starter(true).allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
  const runner = Template.fromStack(new RunnerStack(new App(), 'R', { targets }));
  runner.resourceCountIs('AWS::Logs::LogGroup', targets.length);
  runner.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
});

test('runner machines are the small standard image, one name per target', () => {
  const runner = Template.fromStack(new RunnerStack(new App(), 'R', { targets }));
  runner.allResourcesProperties('AWS::CodeBuild::Project', {
    Environment: Match.objectLike({ ComputeType: 'BUILD_GENERAL1_SMALL', Image: 'aws/codebuild/standard:7.0' }),
  });
  const names = Object.values(runner.findResources('AWS::CodeBuild::Project')).map((r: any) => r.Properties.Name).sort();
  expect(names).toStrictEqual(targets.map(runnerName).sort());
  expect(new Set(names).size).toBe(targets.length);
});

test('a runner with no targets is an empty stack', () => {
  Template.fromStack(new RunnerStack(new App(), 'R', { targets: [] })).resourceCountIs('AWS::CodeBuild::Project', 0);
});
