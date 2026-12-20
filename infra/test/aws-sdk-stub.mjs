// Stands in for @aws-sdk/client-secrets-manager, which the Lambda runtime
// provides and this package does not install. Tests replace it with vi.mock.
export class SecretsManagerClient {
  send() {
    throw new Error('The AWS SDK is not available in tests. Mock it with vi.mock.');
  }
}
export class GetSecretValueCommand {
  constructor(input) {
    this.input = input;
  }
}
