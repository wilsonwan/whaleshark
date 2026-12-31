import { readFile, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";
import {
  errorCode,
  hostPathKey,
  isBranchName,
  isGitPath,
  maxBranchNameBytes,
} from "@whaleshark/protocol";
import { localFolder } from "./host-paths.ts";
import { gitDiskFull } from "./git-run.ts";
import { storageFull } from "./full-disk.ts";
import { MethodError } from "./method-error.ts";
import { isInside } from "./folders.ts";
import { MoveFiles, same, type BlobEntry, type Change, maxMovePaths } from "./git-move-files.ts";
import { MoveGit, inspect } from "./git-move-trees.ts";
import { GitTargets, outputLines, type Run } from "./git-target.ts";
import { MoveProblem, noHistory, type MovePackingOptions } from "./session-move-pack.ts";
import { check, digestBytes, limit, type Writer } from "./session-move-stream.ts";
import type { SessionWorktree } from "./session-store.ts";
import { linkedRecord } from "./worktree-presence.ts";
import type { Located } from "./worktrees.ts";

const maxObjects = 200_000;
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const trees = z.strictObject({
  head: oid,
  index: oid,
  work: oid,
  branch: z
    .string()
    .refine((name) => isBranchName(name) && Buffer.byteLength(name) <= maxBranchNameBytes),
  count: z.int().min(0).max(maxObjects),
});
export type Trees = z.infer<typeof trees>;

export function moveRun(options: MovePackingOptions, signal?: AbortSignal): Run {
  return async (command) => {
    const result = await options.git({
      ...command,
      signal: signal ?? command.signal,
      localOnly: true,
      startedAt: options.now(),
      timeLimitMs: 300_000,
      args: [
        "--no-replace-objects",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.untrackedCache=false",
        "-c",
        "maintenance.auto=false",
        "-c",
        "gc.auto=0",
        "-c",
        "submodule.recurse=false",
        "-c",
        "core.splitIndex=false",
        ...command.args,
      ],
    });
    if (result.code !== 0 && gitDiskFull(result.stderr)) throw storageFull();
    return result;
  };
}

export async function locate(options: MovePackingOptions, folder: string, signal?: AbortSignal) {
  const run = moveRun(options, signal);
  const targets = new GitTargets({
    system: options.system,
    db: options.db,
    projects: { get: (id) => ({ path: options.projectFolder(id) }) },
  });
  const found = await targets.discover(run, folder);
  if (!found) return null;
  check(found !== "git-directory");
  const git = new MoveGit(run, found.root);
  const [reported] = outputLines(
    await git.command(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    1,
  );
  check(reported);
  const common = localFolder(await realpath(localFolder(reported, targets.system)), targets.system);
  const source: Located = {
    ...found,
    folder,
    common,
    sessionPath: relative(found.root, await realpath(folder)),
    folders: [],
  };
  check(!source.sessionPath || isGitPath(source.sessionPath));
  return { git, source };
}

export type Place = NonNullable<Awaited<ReturnType<typeof locate>>>;

export async function scratch(place: Place, dir: string, length: number) {
  const { source, git } = place;
  check(!/[\r\n]/.test(source.common));
  const cwd = join(dir, "objects.git");
  await git.command([
    "init",
    "--bare",
    "--template=",
    "--object-format=" + (length === 40 ? "sha1" : "sha256"),
    cwd,
  ]);
  await writeFile(join(cwd, "objects/info/alternates"), join(source.common, "objects") + "\n", {
    flag: "wx",
  });
  return new MoveGit(git.run, cwd);
}

export function checkNames(entries: Map<string, BlobEntry>) {
  check(entries.size <= maxObjects);
  for (const [path, { mode }] of entries) {
    check(isGitPath(path));
    if (mode === "160000" || path === ".gitmodules")
      throw new MoveProblem("This repository has submodules.");
  }
}

const pointer = "version https://git-lfs.github.com/spec/v1";
function rejectLfs() {
  throw new MoveProblem("This repository uses Git LFS.");
}

export async function checkLfs(git: MoveGit, entries: Map<string, BlobEntry>) {
  const regular = [...entries].filter(([, entry]) => entry.mode !== "120000");
  const ids = [...new Set(regular.map(([, entry]) => entry.oid))];
  const sizes = await git.command(
    ["cat-file", "--batch-check=%(objectsize)"],
    undefined,
    lines(ids),
    true,
  );
  const lengths = sizes.toString().trim().split("\n").map(Number);
  let tail = "";
  await batch(
    git,
    ids.filter((_, index) => lengths[index] >= pointer.length && lengths[index] <= 1024),
    (chunk) => {
      const text = tail + chunk.toString("latin1");
      if (text.includes("\n" + pointer + "\n")) rejectLfs();
      tail = text.slice(-pointer.length - 2);
    },
  );
  const attributes = regular.filter(([path]) => path.split("/").at(-1) === ".gitattributes");
  for (const [, entry] of attributes) {
    if (/filter\s*=\s*lfs/i.test((await git.command(["cat-file", "blob", entry.oid])).toString()))
      rejectLfs();
  }
}

const maxHave = 3500;
async function roots(git: MoveGit, revision: string) {
  return (await git.command(["rev-list", "--max-parents=0", revision], undefined, undefined, true))
    .toString()
    .split("\n")
    .filter(Boolean);
}

export async function requireCurrentHistory(git: MoveGit, have: readonly string[]) {
  const head = await git.head().catch((error: unknown) => {
    if (error instanceof MethodError && error.code === errorCode.notFound) throw noHistory();
    throw error;
  });
  await requireHistory(git, head.commit, have);
}

export async function requireHistory(
  git: MoveGit,
  head: string,
  destination: readonly string[] | MoveGit,
) {
  const known = destination instanceof MoveGit ? await roots(destination, "--all") : destination;
  if (!known.length) return;
  const ids = new Set(known);
  if (ids.has(head) || (await roots(git, head)).some((id) => ids.has(id))) return;
  const history = await git.command(["rev-list", head], undefined, undefined, true);
  if (
    !history
      .toString()
      .split("\n")
      .some((id) => ids.has(id))
  )
    throw noHistory();
}

export async function haveCommits({ git }: Place) {
  const ids = new Set(await roots(git, "--all"));
  const tips = await git.command(
    ["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes"],
    undefined,
    undefined,
    true,
  );
  const recent = await git.command(["rev-list", "--all", "--max-count=" + maxHave]);
  for (const id of (tips.toString() + recent.toString()).split("\n")) if (id) ids.add(id);
  return [...ids].slice(0, maxHave);
}

function lines(values: readonly string[]) {
  return Buffer.from(values.length ? values.join("\n") + "\n" : "");
}

async function objects(git: MoveGit, roots: string[], have: readonly string[]) {
  const excluded: string[] = [];
  if (have.length) {
    for (const id of have) check(oid.safeParse(id).success && id.length === roots[0]!.length);
    const known = await git.command(
      ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
      undefined,
      lines(have),
      true,
    );
    for (const line of known.toString().split("\n"))
      if (line.endsWith(" commit")) excluded.push("^" + line.split(" ")[0]);
  }
  const list = await git.command(
    ["rev-list", "--objects", "--no-object-names", "--stdin"],
    undefined,
    lines([...roots, ...excluded]),
    true,
  );
  const ids = list.toString().split("\n").filter(Boolean);
  check(ids.length <= maxObjects);
  return ids;
}

export async function batch(git: MoveGit, ids: string[], write: (chunk: Buffer) => void) {
  if (!ids.length) return;
  const output = await git.run({
    cwd: git.cwd,
    args: ["cat-file", "--batch"],
    input: lines(ids),
    maxStdout: 0,
    overflow: "fail",
    filterStdout: (data) => {
      write(data);
      return Buffer.alloc(0);
    },
  });
  check(output.code === 0 && !output.cut);
}

async function validateSource(place: Place, dataDir: string, tree: SessionWorktree | null) {
  const { git, source } = place;
  dataDir = await realpath(dataDir);
  const internal = isInside(source.root, dataDir);
  if (
    internal &&
    (!tree ||
      tree.state !== "ready" ||
      hostPathKey(tree.folder) !== hostPathKey(source.root) ||
      hostPathKey(tree.repository) !== hostPathKey(source.common) ||
      hostPathKey(await realpath(tree.sessionFolder)) !== hostPathKey(tree.sessionFolder) ||
      hostPathKey((await linkedRecord(tree)) ?? "") !== hostPathKey(source.gitDir))
  )
    throw new MoveProblem(
      "This folder is inside the server’s data folder. Choose another project.",
    );
  if (isInside(dataDir, source.root))
    throw new MoveProblem("The server stores its data inside this folder.");
  if ((await git.command(["rev-parse", "--is-shallow-repository"])).toString().trim() !== "false")
    throw new MoveProblem("This is a shallow clone.");
  try {
    await git.idle();
  } catch (error) {
    if (!(error instanceof MethodError) || error.code !== errorCode.operationInProgress)
      throw error;
    throw new MoveProblem("Finish the merge, rebase or other Git operation first.");
  }
  const head = await git.head().catch((error: unknown) => {
    if (error instanceof MethodError && error.code === errorCode.notFound)
      throw new MoveProblem("This folder has no commit yet. Leave the code behind.");
    throw error;
  });
  const branch = head.branch?.slice("refs/heads/".length) ?? "session";
  if (!isBranchName(branch) || Buffer.byteLength(branch) > maxBranchNameBytes)
    throw new MoveProblem("This branch name cannot be used on the other computer.");
  const base = await git.entries("", head.commit);
  const index = await git.entries("");
  for (const entries of [base, index]) {
    checkNames(entries);
    await checkLfs(git, entries);
  }
  return { head, branch, base, index, protectedFolder: internal ? null : dataDir };
}

export async function lookCode(place: Place, dataDir: string, tree: SessionWorktree | null) {
  const { git } = place;
  const info = { commits: 0, changed: 0, untracked: 0, bytes: 0, ignored: null as number | null };
  try {
    const { head, base, index } = await validateSource(place, dataDir, tree);
    const untracked = await git.records(["ls-files", "--others", "--exclude-standard", "-z"]);
    info.untracked = untracked.length;
    const changed = new Set(
      await git.records(["diff-files", "--name-only", "--no-ext-diff", "-z"]),
    );
    for (const path of new Set([...base.keys(), ...index.keys()]))
      if (!same(base.get(path) ?? null, index.get(path) ?? null)) changed.add(path);
    const files = new MoveFiles(head.commit, () => {});
    for (const path of changed) {
      const staged = index.get(path) ?? null;
      if (same(base.get(path) ?? null, staged) && same(staged, await files.read(git.cwd, path)))
        changed.delete(path);
    }
    info.changed = changed.size;
    check(changed.size + untracked.length <= maxMovePaths);
    const work = new Map(index);
    for (const path of [...changed, ...untracked]) {
      check(isGitPath(path));
      const stat = await files.stat(git.cwd, path);
      if (!stat || stat.isDirectory()) {
        work.delete(path);
        continue;
      }
      if (stat.isSymbolicLink()) {
        info.bytes += stat.size;
        work.set(path, { mode: "120000", oid: "" });
        continue;
      }
      check(stat.isFile());
      info.bytes += stat.size;
      work.set(path, { mode: "100644", oid: "" });
      if (
        stat.size >= pointer.length &&
        stat.size <= 1024 &&
        (await readFile(join(git.cwd, path), "utf8")).startsWith(pointer + "\n")
      )
        rejectLfs();
      if (path.split("/").at(-1) === ".gitattributes") {
        check(stat.size <= 1024 * 1024);
        if (/filter\s*=\s*lfs/i.test(await readFile(join(git.cwd, path), "utf8"))) rejectLfs();
      }
    }
    checkNames(work);
    const history = await git.command(
      ["rev-list", "--objects", "--no-object-names", head.commit, "--not", "--remotes"],
      undefined,
      undefined,
      true,
    );
    const sizes = await git.command(
      ["cat-file", "--batch-check=%(objecttype) %(objectsize)"],
      undefined,
      history,
      true,
    );
    for (const row of sizes.toString().trim().split("\n").filter(Boolean)) {
      const [kind, size] = row.split(" ");
      if (kind === "commit") info.commits++;
      info.bytes += Number(size) + head.commit.length + row.length + 3;
    }
    try {
      info.ignored = (
        await new MoveGit(
          (command) => git.run({ ...command, signal: AbortSignal.timeout(500) }),
          git.cwd,
        ).records(["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])
      ).length;
    } catch {
      info.ignored = null;
    }
    return info;
  } catch (error) {
    return {
      ...info,
      problem:
        error instanceof MoveProblem
          ? error.message
          : "The code cannot be moved safely. Check the folder or leave the code behind.",
    };
  }
}

export async function packCode(
  place: Place,
  dataDir: string,
  tree: SessionWorktree | null,
  dir: string,
  have: readonly string[],
  writer: Writer,
  signal?: AbortSignal,
) {
  const { git, source } = place;
  check(have.length <= maxHave);
  const { head, branch, protectedFolder } = await validateSource(place, dataDir, tree);
  await requireHistory(git, head.commit, have);
  const files = new MoveFiles(head.commit, () => signal?.throwIfAborted());
  const others = await git.records(["ls-files", "--others", "--exclude-standard", "-z"]);
  check(others.length <= maxMovePaths);
  let newBytes = writer.bytes + digestBytes;
  for (const path of others) {
    signal?.throwIfAborted();
    newBytes += (await files.size(git.cwd, path)) ?? 0;
  }
  limit(newBytes);
  const { changes } = await inspect(
    git,
    { ...source, sessionPath: "" },
    head.commit,
    protectedFolder,
    files,
  );
  check(changes.length <= maxMovePaths);
  const temp = await scratch(place, dir, head.commit.length);
  await writeBlobs(temp, files, source.root, changes, dir);
  const index = await temp.tree(head.commit, changes, "index", join(dir, "index"));
  const work = await temp.tree(head.commit, changes, "work", join(dir, "work"));
  const entries = await temp.entries("", work);
  checkNames(entries);
  await checkLfs(temp, entries);
  const ids = await objects(temp, [head.commit, index, work], have);
  writer.record(trees.parse({ head: head.commit, index, work, branch, count: ids.length }));
  const sizes = await temp.command(["cat-file", "--batch-check"], undefined, lines(ids), true);
  let bytes = writer.bytes + sizes.length + digestBytes;
  for (const row of sizes.toString().trim().split("\n").filter(Boolean))
    bytes += Number(row.split(" ")[2]) + 1;
  limit(bytes);
  await batch(temp, ids, (data) => writer.write(data));
  check(writer.bytes + digestBytes === bytes);
}

async function writeBlobs(
  temp: MoveGit,
  files: MoveFiles,
  root: string,
  changes: Change[],
  dir: string,
) {
  const names = new Set<string>();
  let bytes = 0;
  for (const { path, work } of changes) {
    if (!work || names.has(work.oid)) continue;
    const file = join(dir, work.oid);
    bytes += (await files.size(root, path)) ?? 0;
    limit(bytes);
    check(same(work, await files.read(root, path, file)));
    names.add(work.oid);
  }
  const ids = [...names];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    check(
      (
        await temp.command([
          "hash-object",
          "-w",
          "--no-filters",
          "--",
          ...part.map((id) => join(dir, id)),
        ])
      ).equals(lines(part)),
    );
  }
}
