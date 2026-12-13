import fs from 'node:fs';
import { App } from 'aws-cdk-lib';
import { RunnerStack, StarterStack } from './stacks.ts';

const read = (file: string) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
const { timeZone, schedules } = read('./schedules.json');
const { targets } = read('../targets.json');

// The cdk command says where to write. Run directly (npm run synth), it writes next to this file.
const app = new App({ outdir: process.env.CDK_OUTDIR ?? new URL('./cdk.out', import.meta.url).pathname });
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1' };

new StarterStack(app, 'NightshiftStarter', {
  env,
  owner: 'mitthoma',
  timeZone,
  schedules,
  schedulesOn: app.node.tryGetContext('schedules') === 'on',
  alertEmail: app.node.tryGetContext('alertEmail'),
});

new RunnerStack(app, 'NightshiftRunner', { env, targets });

app.synth();
