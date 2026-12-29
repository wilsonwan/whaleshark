import type { DatabaseSync } from "node:sqlite";
import { lstat, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { maxPlacesListed, type GitFolder, type Result } from "@whaleshark/protocol";
import { expandHome, isInside, type Abandon, type Folders } from "./folders.ts";
import type { StoredProject } from "./projects.ts";
import type { NativeHistory } from "./usage/native.ts";
import { usualFolders } from "./usual-folders.ts";

/** The most folders with an agent's work that one search looks at, the ones used last first. */
const maxLookedAt = 1000;

interface Options {
  db: DatabaseSync;
  folders: Pick<Folders, "search">;
  /** The folder for new projects, which may start with `~/`. */
  usual: string;
  history: Pick<NativeHistory, "snapshot">;
  projects: readonly Pick<StoredProject, "path">[];
}

interface Worked {
  path: string;
  used: number | null;
}

/** The folders where projects may come from, without those that are one or cannot be one. */
export function projectPlaces({
  db,
  folders,
  usual,
  history,
  projects,
}: Options): Promise<Result<"projects.places">> {
  return folders.search(async (home, leaveOut, abandon) => {
    const { rows, scanning } = await history.snapshot("folders");
    const candidates = workedIn(db, rows);
    const before: GitFolder[] = [];
    const seen = new Set<string>();
    for (const { path, used } of candidates) {
      if (abandon.abandoned || before.length === maxPlacesListed) break;
      const real = await realpath(path).catch(() => undefined);
      if (real === undefined || seen.has(real)) continue;
      seen.add(real);
      const isInProject = projects.some((project) => isInside(real, project.path));
      if (real === home || isHidden(home, real) || leaveOut(real)) continue;
      if (!(await mayBecomeProject(real, isInProject))) continue;
      before.push({ path: real, used });
    }
    const listed = new Set(before.map(({ path }) => path));
    const inUsual = (await inFolder(expandHome(usual, home), abandon)).filter(
      (path) => !listed.has(path) && !leaveOut(path),
    );
    return {
      home,
      before,
      usual,
      inUsual: inUsual.slice(0, maxPlacesListed).map((path) => ({ path, used: null })),
      complete: !scanning,
    };
  });
}

/** Where agents worked, in Whaleshark or outside, the folder used last first. */
function workedIn(
  db: DatabaseSync,
  rows: Awaited<ReturnType<NativeHistory["snapshot"]>>["rows"],
): Worked[] {
  const used = new Map<string, number | null>();
  const removed = db
    .prepare(
      "SELECT path, max(removed_at) AS at FROM projects WHERE removed_at IS NOT NULL GROUP BY path",
    )
    .all();
  for (const { path, at } of removed) used.set(String(path), Number(at));
  for (const { cwd, at } of rows)
    if (cwd.startsWith("/")) used.set(cwd, Math.max(at, used.get(cwd) ?? 0));
  return [...used]
    .map(([path, at]) => ({ path, used: at }))
    .sort((a, b) => (b.used ?? 0) - (a.used ?? 0))
    .slice(0, maxLookedAt);
}

const isHidden = (home: string, path: string) =>
  relative(home, path)
    .split("/")
    .some((part) => part.startsWith(".") && part !== "..");

/** Only a repository of its own counts inside a project, and a linked worktree never does. */
async function mayBecomeProject(path: string, isInProject: boolean) {
  const [folder, git] = await Promise.all(
    [path, join(path, ".git")].map((at) => lstat(at).catch(() => undefined)),
  );
  if (!folder?.isDirectory() || folder.uid !== process.getuid?.() || git?.isFile()) return false;
  return !isInProject || git?.isDirectory() === true;
}

async function inFolder(folder: string, abandon: Abandon) {
  if (abandon.abandoned) return [];
  const found = await usualFolders({ clones: folder, before: [] });
  const may = await Promise.all(
    found
      .map(({ path }) => path)
      .map(async (path) => (await mayBecomeProject(path, false)) && path),
  );
  return may.filter((path) => path !== false).sort((a, b) => a.localeCompare(b));
}
