import { maxFindPaths } from "@whaleshark/protocol";

export function parentFolders(paths: readonly string[]) {
  const folders = new Set<string>();
  for (const path of paths) {
    let at = path.lastIndexOf("/");
    while (at > 0) {
      const parent = path.slice(0, at);
      if (folders.has(parent)) break;
      folders.add(parent);
      at = parent.lastIndexOf("/");
    }
  }
  return [...folders];
}

const tier = { nameStart: 0, inName: 1, inPath: 2 } as const;

type Tier = (typeof tier)[keyof typeof tier];

interface Ranked {
  path: string;
  tier: Tier;
}

function isSubsequence(query: string, text: string, from: number): boolean {
  let at = 0;
  for (let index = from; index < text.length && at < query.length; index++) {
    if (text[index] === query[at]) at++;
  }
  return at === query.length;
}

function tierOf(query: string, path: string): Tier | undefined {
  const folded = path.toLowerCase();
  if (!isSubsequence(query, folded, 0)) return undefined;
  const name = folded.lastIndexOf("/") + 1;
  if (folded.startsWith(query, name)) return tier.nameStart;
  return isSubsequence(query, folded, name) ? tier.inName : tier.inPath;
}

function before(a: Ranked, b: Ranked): boolean {
  if (a.tier !== b.tier) return a.tier < b.tier;
  if (a.path.length !== b.path.length) return a.path.length < b.path.length;
  return a.path < b.path;
}

/**
 * The paths that hold every character of the query in order, with case ignored, best first: a
 * file name that starts with the query, then one that holds it, then a path that does, and among
 * those the shorter path, then the lower in UTF-16 order. Linear in the paths' total length.
 */
export function bestMatches(paths: readonly string[], query: string): string[] {
  const folded = query.toLowerCase();
  const best: Ranked[] = [];
  for (const path of paths) {
    const found = tierOf(folded, path);
    if (found === undefined) continue;
    const ranked = { path, tier: found };
    if (best.length === maxFindPaths && !before(ranked, best[maxFindPaths - 1]!)) continue;
    let low = 0;
    let high = best.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (before(best[middle]!, ranked)) low = middle + 1;
      else high = middle;
    }
    best.splice(low, 0, ranked);
    if (best.length > maxFindPaths) best.pop();
  }
  return best.map((ranked) => ranked.path);
}
