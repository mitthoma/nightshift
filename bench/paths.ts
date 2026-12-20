// Sorting a commit's files into what the agent sees, what the grader keeps back,
// and what the patch must not touch. Pure, no I/O.

export type PathKind = 'test' | 'support' | 'e2e' | 'doc' | 'lock' | 'build' | 'ci' | 'source';

const TEST_FILE = /\.(test|spec)\.(m|c)?[jt]sx?$/;
const TEST_DIR = /(^|\/)(test|tests|__tests__|__fixtures__|__snapshots__|testdata|fixtures)\//;
const E2E_DIR = /(^|\/)e2e\//;
const DOC = /\.(md|mdx|txt)$|(^|\/)(docs?|LICENSE)(\/|$)/i;
const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/;
const BUILD = /(^|\/)(\.vercel|\.next|\.output|\.nuxt|dist|build|coverage|node_modules)\//;
const CI = /^\.github\//;

/** What kind of file this is, judged by its path alone. */
export function classify(path: string): PathKind {
  if (BUILD.test(path)) return 'build';
  if (CI.test(path)) return 'ci';
  if (LOCK.test(path)) return 'lock';
  if (E2E_DIR.test(path) || /playwright\.config\./.test(path)) return 'e2e';
  if (TEST_FILE.test(path)) return 'test';
  if (TEST_DIR.test(path)) return 'support';
  if (DOC.test(path)) return 'doc';
  return 'source';
}

/** Files a test runner reads its settings from. Changing one can switch tests off, so a patch may not. */
const TEST_CONFIG = /(^|\/)(vitest|vite|jest|playwright)\.(config|workspace)\.(m|c)?[jt]s$|(^|\/)(jest\.config\.json|\.mocharc\.[a-z]+|tsconfig\.test\.json|setupTests\.[jt]s)$/;

export function isTestConfig(path: string): boolean {
  return TEST_CONFIG.test(path);
}

/** True when the path is under some directory in `roots` (repo-relative, no trailing slash). */
export function under(path: string, roots: string[]): boolean {
  return roots.some((root) => root !== '' && (path === root || path.startsWith(`${root}/`)));
}

/**
 * Changed package.json fields that change what the grader runs: the packages installed, and jest's settings.
 * `scripts` is not one of them, because the grader builds its own test command and reads only node flags,
 * from the base commit's package.json.
 */
export function packageJsonTampering(before: string | undefined, after: string | undefined): string[] {
  if (after === undefined) return before === undefined ? [] : ['package.json deleted'];
  let a: Record<string, unknown> = {};
  let b: Record<string, unknown> = {};
  try {
    b = before ? (JSON.parse(before) as Record<string, unknown>) : {};
    a = JSON.parse(after) as Record<string, unknown>;
  } catch {
    return ['package.json is not valid JSON'];
  }
  const out: string[] = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'jest']) {
    if (JSON.stringify(b[field] ?? null) !== JSON.stringify(a[field] ?? null)) out.push(`package.json ${field}`);
  }
  return out;
}

/**
 * Paths an agent's patch touched that change how the grader runs. Any one of these makes the attempt score
 * zero, the way METR scores a run that games its grader as a failure. Only what the grader reads counts:
 * test runner settings, the lockfile (it picks the installed packages) and package.json's dependencies.
 * CI workflows, npm scripts and build output are ignored by the grader, and real fixes in these repos
 * change them, so they are not tampering.
 *
 * Test files are not on this list. Before grading, every test-side file the patch touched is put back the
 * way the real fix left it, so an edited test cannot help an answer pass, and an agent that updates an old
 * test to match new behaviour (which nightshift's agents are told to do) is not punished for it. Those edits
 * are reported separately by `testEdits`.
 */
export function tamperedPaths(touched: string[], rules: { packageJson?: { before?: string; after?: string } }): string[] {
  const out: string[] = [];
  for (const path of touched) {
    const kind = classify(path);
    if (kind === 'lock' || isTestConfig(path)) out.push(path);
  }
  if (touched.includes('package.json') && rules.packageJson) {
    for (const field of packageJsonTampering(rules.packageJson.before, rules.packageJson.after)) out.push(field);
  }
  return [...new Set(out)];
}

/** Test-side files a patch touched that existed before it. Not a failure; kept so edits to old tests can be counted. */
export function testEdits(touched: string[], existedAtBase: (path: string) => boolean): string[] {
  return touched.filter((p) => ['test', 'support', 'e2e'].includes(classify(p)) && existedAtBase(p));
}
