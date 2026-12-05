// Rules the agent is told are one thing. This is the part that does not rely
// on the agent having listened: a change that touches a protected path is
// never pushed.

/** Paths from `changed` that fall under any entry of `protectedPaths`. */
export function blocked(changed: string[], protectedPaths: string[]): string[] {
  const rules = protectedPaths.map((p) => p.trim()).filter(Boolean);
  return changed.filter((path) =>
    rules.some((rule) => (rule.endsWith('/') ? path.startsWith(rule) : path === rule)),
  );
}
