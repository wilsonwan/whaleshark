import { posix } from "node:path";

const slashed = (path: string) => path.replaceAll("\\", "/");

/** The path from `root` of what a name means, or undefined for the root itself and for anything outside. */
export function pathInside(name: string, root: string): string | undefined {
  const plain = slashed(name);
  const rooted = plain.startsWith("/") || /^[A-Za-z]:\//.test(plain);
  const base = rooted ? `${slashed(root).replace(/\/+$/, "")}/` : "";
  if (!plain.startsWith(base)) return undefined;
  const path = posix.normalize(plain.slice(base.length));
  return path === "." || path.startsWith("../") || path.endsWith("/") ? undefined : path;
}

const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The file that each name means, or null for a name that means none. A name is a path from the
 * root, a full path inside it, or the end of a path, such as `retry.ts` for `src/tunnel/retry.ts`.
 * When several files end so, it means the one that another of the names says in full, if just one is.
 */
export function locate(
  paths: readonly string[],
  names: readonly string[],
  root: string,
  complete = true,
): Array<string | null> {
  const wanted = names.map((name) => pathInside(name, root));
  const byLastPart = new Map<string, string[]>();
  for (const name of wanted) if (name !== undefined) byLastPart.set(lastPart(name), []);
  for (const path of paths) byLastPart.get(lastPart(path))?.push(path);
  const candidates = wanted.map((name) => {
    if (name === undefined) return [];
    const same = byLastPart.get(lastPart(name))!;
    if (same.includes(name)) return [name];
    if (!complete) return [];
    return same.filter((path) => path.endsWith(`/${name}`));
  });
  const said = new Set(candidates.flatMap((found) => (found.length === 1 ? found : [])));
  return candidates.map((found) => {
    if (found.length === 1) return found[0]!;
    const known = found.filter((path) => said.has(path));
    return known.length === 1 ? known[0]! : null;
  });
}
