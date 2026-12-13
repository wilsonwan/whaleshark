export function callable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}
