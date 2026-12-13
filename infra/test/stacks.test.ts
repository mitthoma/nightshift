import test from 'node:test';
import assert from 'node:assert/strict';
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

test('one schedule per entry, in Nashville time, off until switched on', () => {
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
  assert.deepEqual(inputs.sort((a, b) => a.workflow.localeCompare(b.workflow)), [
    { repo: 'mitthoma/pq-tracker', workflow: 'nightshift.yml', inputs: {} },
    { repo: 'mitthoma/pq-tracker', workflow: 'scan.yml', inputs: {} },
  ]);
});

test('every scheduled repository is one nightshift is allowed to work on', () => {
  for (const s of schedules) assert.ok(targets.includes(s.repo), `${s.repo} is not in targets.json`);
});

test('the function can read the one token and has no other access', () => {
  const t = starter(true);
  t.resourceCountIs('AWS::SecretsManager::Secret', 1);
  t.resourceCountIs('AWS::Lambda::Function', 1);
  const policies = Object.values(t.findResources('AWS::IAM::Policy'));
  const lambdaRole = Object.keys(t.findResources('AWS::IAM::Role', { Properties: { AssumeRolePolicyDocument: { Statement: [{ Principal: { Service: 'lambda.amazonaws.com' } }] } } }))[0];
  const forLambda = policies.filter((p: any) => p.Properties.Roles.some((r: any) => r.Ref === lambdaRole));
  const allowed = forLambda.flatMap((p: any) => p.Properties.PolicyDocument.Statement.flatMap((s: any) => s.Action));
  assert.deepEqual(allowed.sort(), ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue']);
});

test('the token value is not in the template', () => {
  const text = JSON.stringify(starter(true).toJSON());
  assert.doesNotMatch(text, /ghp_|github_pat_/);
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
  assert.equal(runnerName('mitthoma/pq-tracker'), 'nightshift-pq-tracker');
});
