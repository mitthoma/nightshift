// Starts one GitHub Actions workflow. EventBridge Scheduler calls this at the
// times listed in infra/schedules.json.
//
// GitHub's own scheduler started these jobs many hours late. This does the
// same thing GitHub's "Run workflow" button does, at the minute asked for.
//
// The token it uses can start workflows on the listed repos and nothing else.
// It is read from Secrets Manager at run time and never written to a log.

const API = 'https://api.github.com';
// Starts with a letter or digit, so "." and ".." are never names.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Builds the request, or throws if the event names something it should not. */
export function buildRequest(event, { token, allowedOwner }) {
  const { repo, workflow, ref = 'main', inputs = {} } = event ?? {};
  const [owner, name, ...rest] = String(repo ?? '').split('/');
  if (rest.length || !NAME.test(owner ?? '') || !NAME.test(name ?? '')) throw new Error(`Not a repository name: ${JSON.stringify(repo)}`);
  if (owner !== allowedOwner) throw new Error(`Refusing ${repo}: this only starts workflows for ${allowedOwner}.`);
  if (!NAME.test(String(workflow ?? '')) || !/\.ya?ml$/.test(workflow)) throw new Error(`Not a workflow file name: ${JSON.stringify(workflow)}`);
  if (!NAME.test(String(ref))) throw new Error(`Not a branch name: ${JSON.stringify(ref)}`);
  if (!token) throw new Error('The GitHub token is empty. Set its value in Secrets Manager.');

  return {
    url: `${API}/repos/${owner}/${name}/actions/workflows/${workflow}/dispatches`,
    init: {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'nightshift-starter',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ ref, inputs }),
    },
  };
}

/** Sends the request. GitHub answers 204 with no body when the run was queued. */
export async function dispatch(event, { token, allowedOwner, fetch }) {
  const { url, init } = buildRequest(event, { token, allowedOwner });
  const response = await fetch(url, init);
  if (response.status !== 204) {
    const text = (await response.text()).slice(0, 300);
    throw new Error(`GitHub answered ${response.status} for ${event.repo} ${event.workflow}: ${text}`);
  }
  return { started: `${event.repo} ${event.workflow}`, ref: event.ref ?? 'main' };
}

let cachedToken;

async function readToken() {
  if (cachedToken) return cachedToken;
  // The AWS SDK is part of the Lambda runtime, so it is not a dependency here.
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: process.env.TOKEN_SECRET_ARN }));
  cachedToken = (out.SecretString ?? '').trim();
  return cachedToken;
}

export async function handler(event) {
  const result = await dispatch(event, { token: await readToken(), allowedOwner: process.env.ALLOWED_OWNER, fetch });
  console.log(JSON.stringify(result));
  return result;
}
