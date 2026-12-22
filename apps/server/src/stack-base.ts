import { refCommit } from "./git-write.ts";
import { maxSmallOutputBytes, outputLines, type Repository, type Run } from "./git-target.ts";

interface Scene {
  run: Run;
  repository: Repository;
}

const maxCandidates = 10;

/**
 * The head of the pull request `branch` was started from, judged by the commits they share that
 * are in neither the pull request's base nor `fallback`. Null when there is none, or when one of
 * `pulls` is of `branch`. The last ten of `pulls` count.
 */
export async function layerBelow(
  scene: Scene,
  remote: string,
  branch: string,
  pulls: readonly { head: string; base: string }[],
  fallback: string | null,
): Promise<string | null> {
  if (!pulls.length || pulls.some(({ head }) => head === branch)) return null;
  const tip = await refCommit(scene, "HEAD");
  if (!tip) return null;
  const git = async (...args: string[]) => {
    const { code, stdout } = await scene.run({
      cwd: scene.repository.root,
      args,
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    return { code, line: outputLines(stdout, 1)[0] };
  };
  const tips = async (name: string) => {
    const refs = [`refs/remotes/${remote}/${name}`, `refs/heads/${name}`];
    const commits = await Promise.all(refs.map((ref) => refCommit(scene, ref, "exact")));
    return commits.filter((commit) => commit !== null);
  };
  let best: { head: string; distance: number; exact: boolean } | undefined;
  for (const { head, base } of pulls.slice(-maxCandidates)) {
    const heads = await tips(head);
    if (!heads.length) continue;
    const { code, line: shared } = await git("merge-base", tip, ...heads);
    if (code !== 0 || !shared || (shared === tip && !heads.includes(tip))) continue;
    const bases = [...(await tips(base)), ...(fallback ? await tips(fallback) : [])];
    const own = await Promise.all(
      bases.map(async (commit) => (await git("merge-base", "--is-ancestor", shared, commit)).code),
    );
    if (!bases.length || own.some((code) => code !== 1)) continue;
    const distance = Number((await git("rev-list", "--count", `${shared}..${tip}`)).line);
    const exact = heads.includes(shared);
    if (!best || distance < best.distance || (distance === best.distance && (exact || !best.exact)))
      best = { head, distance, exact };
  }
  return best?.head ?? null;
}
