// Which names the hidden tests import that the base commit does not have.
//
// A hidden test that imports `reasonFor` from `src/refusal.ts` fails an agent that solved the problem with a
// function called `explainRefusal`. That is a grading artifact, not a wrong answer, so the statement names
// every export the tests need that does not exist yet. SWE-bench Verified threw out tasks for this reason;
// telling the agent is cheaper than throwing them out. Pure apart from the `read` callbacks.

import path from 'node:path';
import type { InterfaceHint } from './types.ts';

export interface Import {
  specifier: string;
  names: string[];
  /** `import * as x` or a side-effect import: no names to check. */
  wholeModule: boolean;
}

/** Static imports in a source file. Dynamic `import()` and `require` are not followed. */
export function importsOf(source: string): Import[] {
  const out: Import[] = [];
  const re = /^\s*import\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    if (m[4]) {
      out.push({ specifier: m[4], names: [], wholeModule: true });
      continue;
    }
    if (m[1]) continue; // `import type { X }`: erased, cannot fail at run time
    const clause = m[2];
    const names: string[] = [];
    let wholeModule = false;
    const braces = /\{([\s\S]*?)\}/.exec(clause);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const p = part.trim();
        if (!p || p.startsWith('type ')) continue;
        names.push(p.split(/\s+as\s+/)[0].trim());
      }
    }
    const outside = clause.replace(/\{[\s\S]*?\}/, '').replace(/,/g, ' ').trim();
    if (outside.startsWith('*')) wholeModule = true;
    else if (outside) names.push('default');
    out.push({ specifier: m[3], names, wholeModule });
  }
  return out;
}

export interface Exports {
  names: Set<string>;
  /** `export * from`: the module may export anything. */
  open: boolean;
}

export function exportsOf(source: string): Exports {
  const names = new Set<string>();
  let open = false;
  const decl = /^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|abstract\s+class|enum)\s+([A-Za-z_$][\w$]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = decl.exec(source))) names.add(m[1]);
  if (/^\s*export\s+default\b/m.test(source)) names.add('default');
  const list = /^\s*export\s*\{([\s\S]*?)\}(\s*from\s*['"][^'"]+['"])?/gm;
  while ((m = list.exec(source))) {
    for (const part of m[1].split(',')) {
      const p = part.trim();
      if (!p) continue;
      const pieces = p.replace(/^type\s+/, '').split(/\s+as\s+/);
      names.add((pieces[1] ?? pieces[0]).trim());
    }
  }
  if (/^\s*export\s*\*\s*from/m.test(source)) open = true;
  return { names, open };
}

/**
 * The signature that declares `name`, never its body: a function up to its opening brace (across lines if the
 * parameters wrap), an arrow function up to its `=>`, any other constant up to its `=`. Giving the value away
 * would hand the agent the answer.
 */
export function declarationOf(source: string, name: string): string | undefined {
  const escaped = name.replace(/[$]/g, '\\$');
  const re = new RegExp(`^\\s*export\\s+(?:declare\\s+)?(?:default\\s+)?(?:async\\s+)?(function\\*?|const|let|var|class|abstract\\s+class|enum)\\s+${escaped}\\b`, 'm');
  const m = re.exec(source);
  if (!m) return name === 'default' ? 'export default …' : undefined;
  const isFunction = m[1].startsWith('function');
  const isClass = m[1].includes('class') || m[1] === 'enum';
  let depth = 0;
  let out = '';
  // `^\s*` can swallow the newlines before the declaration, so start at the word itself.
  for (let i = m.index + m[0].indexOf('export'); i < source.length && out.length < 400; i++) {
    const ch = source[i];
    const prev = out.trimEnd().slice(-1);
    // A brace right after `:`, `|`, `&`, `,` or `<` opens an object type (`): { a: 1 } {`), not the body.
    const typeBrace = ch === '{' && (depth > 0 || ':|&,<'.includes(prev) && prev !== '');
    if (ch === '(' || ch === '[' || ch === '<' || typeBrace) depth++;
    else if (ch === ')' || ch === ']' || ch === '}' || (ch === '>' && source[i - 1] !== '=')) depth = Math.max(0, depth - 1);
    if (depth === 0 && !(ch === '}')) {
      if ((isFunction || isClass) && ch === '{') break;
      if (ch === ';' || (ch === '\n' && !isFunction)) break;
      if (!isFunction && !isClass && ch === '=' && source[i + 1] !== '>' && source[i - 1] !== '=') {
        const rest = source.slice(i + 1);
        const arrow = /^\s*(?:async\s*)?(\([^]*?\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+?)?=>/.exec(rest);
        if (arrow) out += `=${rest.slice(0, arrow[0].length)}`;
        break;
      }
    }
    out += ch;
  }
  const line = out.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.js'];

/** Resolves a relative import from a repo file to a repo path, if one of the usual extensions exists. */
export function resolve(from: string, specifier: string, exists: (p: string) => boolean): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  for (const ext of EXTENSIONS) if (exists(base + ext)) return base + ext;
  // `./x.js` written for a `./x.ts` file.
  const swapped = base.replace(/\.js$/, '.ts');
  if (swapped !== base && exists(swapped)) return swapped;
  return undefined;
}

/**
 * The exports the hidden tests import from non-test modules that are missing at the base commit.
 * `readBase` and `readFix` return a file's content at those commits, or undefined if it is not there.
 */
export function interfaceHints(
  hiddenTests: string[],
  isTestPath: (p: string) => boolean,
  readBase: (p: string) => string | undefined,
  readFix: (p: string) => string | undefined,
): InterfaceHint[] {
  const out: InterfaceHint[] = [];
  const seen = new Set<string>();
  for (const test of hiddenTests) {
    const source = readFix(test);
    if (source === undefined) continue;
    for (const imp of importsOf(source)) {
      if (imp.wholeModule && imp.names.length === 0) continue;
      const target = resolve(test, imp.specifier, (p) => readFix(p) !== undefined);
      if (!target || isTestPath(target)) continue;
      const fixSource = readFix(target)!;
      const baseSource = readBase(target);
      const baseExports = baseSource === undefined ? { names: new Set<string>(), open: false } : exportsOf(baseSource);
      if (baseExports.open) continue;
      for (const name of imp.names) {
        if (baseExports.names.has(name)) continue;
        const key = `${target}#${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ module: target, name, declaration: declarationOf(fixSource, name) ?? `export … ${name}` });
      }
    }
  }
  return out;
}
