import { constants, copyFile, mkdir, link, rename } from "node:fs/promises";
import { indexToken, releaseIndex, type IndexScratch } from "./git-move-scratch.ts";
import { join } from "node:path";
import { errorCode, isGitPath } from "@whaleshark/protocol";
import { isInside } from "./folders.ts";
import { maxStatusOutputBytes, readOperation } from "./git-status.ts";
import { decodeLine, maxSmallOutputBytes, outputLines, type Run } from "./git-target.ts";
import {
  changed,
  stamp,
  maxMovePaths,
  maxUntrackedBytes,
  MoveFiles,
  same,
  statAt,
  tooManyBytes,
  unsafe,
  type BlobEntry,
  type Change,
  type Entry,
} from "./git-move-files.ts";
import { MethodError } from "./method-error.ts";
import type { Located } from "./worktrees.ts";

const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const tooMany = () =>
  new MethodError(errorCode.tooLarge, "There are more than 10,000 changed paths.");
const operation = (name: string) =>
  new MethodError(errorCode.operationInProgress, "A Git operation is in progress (" + name + ").");

export class MoveGit {
  run: Run;
  cwd: string;

  constructor(run: Run, cwd: string) {
    this.run = run;
    this.cwd = cwd;
  }

  async command(args: string[], indexFile?: string, input?: Buffer, listing = false) {
    const output = await this.run({
      cwd: this.cwd,
      args,
      indexFile,
      input,
      overflow: "fail",
      maxStdout: listing ? maxStatusOutputBytes : maxSmallOutputBytes,
    });
    if (output.code !== 0 || output.cut || (listing && output.stderr)) throw unsafe();
    return output.stdout;
  }

  async oid(args: string[], indexFile?: string, input?: Buffer) {
    const [oid] = outputLines(await this.command(args, indexFile, input), 1);
    if (!oid || !oidPattern.test(oid)) throw unsafe();
    return oid;
  }

  async head() {
    const read = (args: string[]) =>
      this.run({ cwd: this.cwd, args, maxStdout: maxSmallOutputBytes, overflow: "fail" });
    const rev = await read(["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
    if (rev.code === 1) throw new MethodError(errorCode.notFound, "The folder has no commit yet.");
    const [commit] = outputLines(rev.stdout, 1);
    if (rev.code !== 0 || !commit || !oidPattern.test(commit)) throw unsafe();
    const sym = await read(["symbolic-ref", "-q", "HEAD"]);
    if (sym.code === 1) return { commit, branch: null };
    const [branch] = outputLines(sym.stdout, 1);
    if (sym.code !== 0 || !branch?.startsWith("refs/heads/")) throw unsafe();
    return { commit, branch };
  }

  async idle() {
    const name = await readOperation(this.run, this.cwd, []);
    if (name) throw operation(name);
    if ((await this.command(["ls-files", "-u", "-z"], undefined, undefined, true)).length)
      throw operation("index conflicts");
  }

  async records(args: string[], indexFile?: string) {
    const text = decodeLine(await this.command(args, indexFile, undefined, true));
    if (text === undefined || (text && !text.endsWith("\0"))) throw unsafe();
    return text ? text.slice(0, -1).split("\0") : [];
  }

  async entries(prefix: string, tree?: string, indexFile?: string) {
    const result = new Map<string, BlobEntry>();
    const args = tree ? ["ls-tree", "-r", "-z", tree] : ["ls-files", "-v", "--stage", "-z"];
    if (prefix) args.push("--", prefix);
    for (const line of await this.records(args, indexFile)) {
      const tab = line.indexOf("\t");
      const path = line.slice(tab + 1);
      const fields = line.slice(0, tab).split(" ");
      const [mode, kind, oid] = tree ? fields : [fields[1], fields[0], fields[2]];
      if (
        tab < 0 ||
        !isGitPath(path) ||
        !path.startsWith(prefix) ||
        result.has(path) ||
        !/^(100644|100755|120000|160000)$/.test(mode) ||
        !oidPattern.test(oid) ||
        (tree
          ? kind !== (mode === "160000" ? "commit" : "blob")
          : kind !== "H" || fields[3] !== "0")
      )
        throw unsafe();
      result.set(path, { mode, oid });
    }
    if (!tree && result.size) {
      const empty = await this.oid(
        ["hash-object", "-t", "tree", "--stdin"],
        indexFile,
        Buffer.alloc(0),
      );
      const staged = await this.records(
        [
          "diff",
          "--cached",
          "--name-only",
          "--no-renames",
          "--no-ext-diff",
          "--ita-invisible-in-index",
          "--ignore-submodules=none",
          "-z",
          empty,
          "--",
          ...(prefix ? [prefix] : []),
        ],
        indexFile,
      );
      if (staged.length !== result.size || staged.some((path) => !result.has(path))) throw unsafe();
    }
    return result;
  }

  async update(
    changes: Change[],
    field: "index" | "work" | "base",
    length: number,
    indexFile: string,
  ) {
    if (!changes.length) return;
    const remove = changes.map(({ path }) => "0 " + "0".repeat(length) + "\t" + path + "\0");
    const add = changes.map((change) => {
      const entry = change[field];
      return entry ? entry.mode + " " + entry.oid + "\t" + change.path + "\0" : "";
    });
    await this.command(
      ["update-index", "-z", "--index-info"],
      indexFile,
      Buffer.from([...remove, ...add].join("")),
    );
  }

  async tree(base: string, changes: Change[], field: "index" | "work", indexFile: string) {
    await this.command(["read-tree", base], indexFile);
    await this.update(changes, field, base.length, indexFile);
    return this.oid(["write-tree"], indexFile);
  }

  async commit(tree: string, parents: string[]) {
    const identity = "Whaleshark <move@localhost> 0 +0000\n";
    const contents =
      "tree " +
      tree +
      "\n" +
      parents.map((id) => "parent " + id + "\n").join("") +
      "author " +
      identity +
      "committer " +
      identity +
      "\nMove work into a worktree\n";
    return this.oid(
      ["hash-object", "-t", "commit", "-w", "--stdin"],
      undefined,
      Buffer.from(contents),
    );
  }
}

export interface Snapshot {
  head: { commit: string; branch: string | null };
  changes: Change[];
  untrackedBytes: number;
  submodules: string[];
}

export function prefixOf(source: Located) {
  return source.sessionPath ? source.sessionPath + "/" : "";
}

export async function inspect(
  git: MoveGit,
  source: Located,
  commit: string,
  dataDir: string | null,
  files: MoveFiles,
  conversions: readonly [string, BlobEntry][] = [],
) {
  const converted = new Map(conversions);
  const prefix = prefixOf(source);
  const base = await git.entries(prefix, commit);
  const index = await git.entries(prefix);
  const others = await git.records([
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    ...(prefix ? ["--", prefix] : []),
  ]);
  if (others.length > maxMovePaths) throw tooMany();
  let untrackedBytes = 0;
  const sizes = new Map<string, number>();
  for (const path of others) {
    if (
      !isGitPath(path) ||
      !path.startsWith(prefix) ||
      index.has(path) ||
      (git.cwd === source.root && dataDir && isInside(join(git.cwd, path), dataDir))
    )
      throw unsafe();
    const bytes = await files.size(git.cwd, path);
    if (bytes === null) throw changed();
    sizes.set(path, bytes);
    untrackedBytes += bytes;
    if (untrackedBytes > maxUntrackedBytes) throw tooManyBytes();
  }
  const paths = new Set([...base.keys(), ...index.keys(), ...others]);
  const changes: Change[] = [];
  const submodules: string[] = [];
  for (const path of paths) {
    const original = base.get(path) ?? null;
    const staged = index.get(path) ?? null;
    if (original?.mode === "160000" || staged?.mode === "160000") {
      if (!same(original, staged)) throw unsafe();
      if (await files.submodule(git.cwd, path)) submodules.push(path.slice(prefix.length));
      continue;
    }
    const absolute = join(git.cwd, path);
    if (
      git.cwd === source.root &&
      [dataDir, source.common, source.gitDir].some((folder) => folder && isInside(absolute, folder))
    )
      throw unsafe();
    const work =
      staged || sizes.has(path)
        ? await files.read(git.cwd, path, undefined, sizes.get(path))
        : null;
    const clean = converted.get(path) ?? original;
    if (same(original, staged) && same(clean, work)) continue;
    if (changes.length >= maxMovePaths) throw tooMany();
    changes.push({ path, base: original, index: staged, work, clean });
  }
  return {
    changes: changes.sort((a, b) => (a.path < b.path ? -1 : 1)),
    untrackedBytes,
    submodules,
  };
}

export async function checkoutBase(
  git: MoveGit,
  base: string,
  changes: Change[],
  temp: string,
  files: MoveFiles,
) {
  const indexFile = join(temp, "base-index");
  const folder = join(temp, "base");
  await mkdir(folder);
  await git.command(["read-tree", base], indexFile);
  const paths = changes
    .filter((c) => c.base)
    .map((c) => c.path + "\0")
    .join("");
  if (paths)
    await git.command(
      ["checkout-index", "--prefix=" + folder + "/", "-z", "--stdin"],
      indexFile,
      Buffer.from(paths),
    );
  for (const change of changes) {
    change.clean = await files.read(folder, change.path);
    if (!!change.clean !== !!change.base) throw unsafe();
  }
  return folder;
}

export async function save(
  git: MoveGit,
  source: Located,
  dataDir: string,
  temp: string,
  files: MoveFiles,
  head: Snapshot["head"],
) {
  const tracked: Change[] = [];
  for (const [path, base] of await git.entries("", head.commit)) {
    if (base.mode !== "160000") tracked.push({ path, base, index: base, clean: base, work: base });
  }
  await checkoutBase(git, head.commit, tracked, temp, files);
  const checkout: [string, BlobEntry][] = [];
  for (const { path, clean } of tracked) if (clean) checkout.push([path, clean]);
  const snapshot = await inspect(git, source, head.commit, dataDir, files, checkout);
  const { changes } = snapshot;
  const changedPaths = new Set(changes.map(({ path }) => path));
  const conversions: [string, BlobEntry][] = [];
  for (const { path, base, clean } of tracked)
    if (clean && (changedPaths.has(path) || !same(base, clean))) conversions.push([path, clean]);
  if (!changes.length)
    throw new MethodError(errorCode.invalidParams, "There are no uncommitted changes to move");
  let remaining = maxUntrackedBytes;
  const blobs = new Set<string>();
  for (const change of changes) {
    const { work, index, path } = change;
    change.sourceFolder = (await files.folder(git.cwd, path)) ?? undefined;
    if (!work || blobs.has(work.oid)) continue;
    const file = join(temp, work.oid);
    if (!same(await files.read(git.cwd, path, file, index ? Infinity : remaining), work))
      throw changed();
    if (!index) remaining -= (await statAt(file))!.size;
    blobs.add(work.oid);
  }
  const names = Array.from(blobs);
  for (let i = 0; i < names.length; i += 100) {
    const batch = names.slice(i, i + 100);
    const saved = await git.command([
      "hash-object",
      "-w",
      "--no-filters",
      "--",
      ...batch.map((oid) => join(temp, oid)),
    ]);
    if (!saved.equals(Buffer.from(batch.join("\n") + "\n"))) throw unsafe();
  }
  const indexFile = join(temp, "save-index");
  const indexTree = await git.tree(head.commit, changes, "index", indexFile);
  const workTree = await git.tree(head.commit, changes, "work", indexFile);
  const parent = await git.commit(indexTree, [head.commit]);
  const tip = await git.commit(workTree, [head.commit, parent]);
  return { ...snapshot, head, indexTree, workTree, tip, conversions };
}

export function matches(changes: Change[], other: Change[]) {
  return (
    changes.length === other.length &&
    changes.every(
      ({ path, index, work }, i) =>
        path === other[i].path && same(index, other[i].index) && same(work, other[i].work),
    )
  );
}

export async function replaceIndex(
  git: MoveGit,
  gitDir: string,
  snapshot: Snapshot,
  field: "index" | "base",
  prefix: string,
  check: () => void,
  scratch: string,
  confirm?: () => Promise<void>,
  record?: (item: IndexScratch) => void,
) {
  const index = join(gitDir, "index");
  const lock = index + ".lock";
  let owned: IndexScratch | undefined;
  const skipped = new Set<string>();
  try {
    const before = await stamp(index);
    if (!before || !(await statAt(index))?.isFile()) throw unsafe();
    await copyFile(index, scratch, constants.COPYFILE_EXCL);
    const initial = await indexToken(scratch);
    if (!initial) throw unsafe();
    owned = { name: scratch, gitDir, token: initial };
    record?.(owned);
    const current = await git.entries(prefix, undefined, scratch);
    const updates: Change[] = [];
    for (const change of snapshot.changes) {
      const entry: Entry = current.get(change.path) ?? null;
      if (same(entry, change[field])) continue;
      if (!same(entry, field === "index" ? change.base : change.index)) {
        skipped.add(change.path);
        continue;
      }
      updates.push(change);
    }
    if (field === "index" && skipped.size) throw unsafe();
    if ((await indexToken(scratch)) !== initial) throw unsafe();
    await git.update(updates, field, snapshot.head.commit.length, scratch);
    const token = await indexToken(scratch);
    if (!token) throw unsafe();
    owned = { name: scratch, gitDir, token };
    record?.(owned);
    const result = await git.entries(prefix, undefined, scratch);
    for (const change of updates) {
      if (change[field]) current.set(change.path, change[field]);
      else current.delete(change.path);
    }
    if (
      result.size !== current.size ||
      [...current].some(([path, entry]) => !same(entry, result.get(path) ?? null))
    )
      throw unsafe();
    await confirm?.();
    if ((await indexToken(scratch)) !== token) throw changed();
    await link(scratch, lock);
    check();
    if ((await indexToken(lock)) !== token || (await stamp(index)) !== before) throw changed();
    await rename(lock, index);
    return skipped;
  } finally {
    if (owned) await releaseIndex(owned);
  }
}
