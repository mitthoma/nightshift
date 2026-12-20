// A reporter for `node --test` that writes one JSON line per finished test.
// Node's own reporters print for people; this one prints for the grader, which needs
// a test's full name (file, suites, test) to match the same test across commits.

export default async function* jsonLines(source) {
  /** file -> names of the open tests, by nesting level */
  const stacks = new Map();
  for await (const event of source) {
    const data = event.data ?? {};
    const file = data.file ?? '';
    if (event.type === 'test:start') {
      const stack = stacks.get(file) ?? [];
      stack.length = data.nesting;
      stack[data.nesting] = data.name;
      stacks.set(file, stack);
      continue;
    }
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const stack = stacks.get(file) ?? [];
    const path = [...stack.slice(0, data.nesting), data.name];
    const status = event.type === 'test:fail' ? 'fail' : data.skip || data.todo ? 'skip' : 'pass';
    yield `${JSON.stringify({
      file,
      path,
      status,
      kind: data.details?.type ?? 'test',
      failureType: data.details?.error?.failureType ?? null,
    })}\n`;
  }
}
