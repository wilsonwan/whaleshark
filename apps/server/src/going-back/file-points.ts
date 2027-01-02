import { folderMode } from "../private-files.ts";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, readdir, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { isSystemError } from "../exit.ts";
import { keyPrefixBytes, likelySecrets } from "../likely-secrets.ts";
import { hasSecretName, isPrivateKey } from "../secret-files.ts";
import type { GitOutput, RunGit } from "../git-run.ts";
import type { SessionClock } from "../timeline.ts";

/** The trees of every point are held by one ref for each session, so that Git does not clean them. */
export const pointsRefPrefix = "refs/whaleshark/points/";

const maxListBytes = 64 * 1024 * 1024;
const maxNewFiles = 20_000;
const maxNewFileBytes = 50 * 1024 * 1024;
const timeLimitMs = 20_000;
const readsAtOnce = 64;
const gitlink = "160000";
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export interface Folder {
  /** The top folder of the working tree, a real path. */
  root: string;
  /** The Git folder of this working tree. */
  gitDir: string;
  /** The Git folder of its repository, which stays when the working tree is removed. */
  repository: string;
  /** The folder in it that the agent works in, a real path. */
  working: string;
  /** Whether the filters that the repository's configuration names may run. */
  trusted: boolean;
}

export interface FileChange {
  path: string;
  from: { mode: string; oid: string } | null;
  to: { mode: string; oid: string } | null;
}

function sameBlob(a: FileChange["from"], b: FileChange["from"]) {
  return a?.oid === b?.oid && a?.mode === b?.mode;
}

const localAction = /^(commit( \(initial\)| \(amend\))?|cherry-pick|revert):/;

export interface TurnHistory {
  head: string;
  commits: ReadonlyMap<string, string>;
}

/**
 * Git compares the contents of a file that changed in the second in which its index was written,
 * and finds such a file by the time of the index. A copy with a later time hides the change.
 */
async function copyIndex(from: string, to: string) {
  const { atime, mtime } = await stat(from);
  await copyFile(from, to);
  await utimes(to, atime, mtime);
}

export class PointsError extends Error {}

/**
 * Keeps the files of a working tree as Git trees, and brings them back. It has an index of its own,
 * so that the person's index, branch and commits stay as they are. Files that Git ignores, that
 * likely hold a secret or that are new and over 50 MB are never kept, changed or removed.
 */
export class FilePoints {
  readonly #git: RunGit;
  readonly #clock: SessionClock;
  readonly #indexes: string;
  readonly #lines = new Map<string, Promise<unknown>>();

  constructor(options: { git: RunGit; clock: SessionClock; dataDir: string }) {
    this.#git = options.git;
    this.#clock = options.clock;
    this.#indexes = join(options.dataDir, "file-points");
  }

  /** The tree of the files as they are now. Work on one working tree runs one after another. */
  take(folder: Folder): Promise<string> {
    return this.#inLine(folder, () => this.#take(folder));
  }

  async #head(folder: Folder) {
    const result = await this.#run(folder, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      codes: [0, 1],
    });
    return result.stdout.toString().trim();
  }

  async #commits(folder: Folder) {
    const log = await this.#run(folder, [
      "log",
      "-g",
      "-n",
      "257",
      "--format=%H%x09%P%x09%gs",
      "--branches",
      "HEAD",
      "--",
    ]);
    const commits = new Map<string, string>();
    for (const line of log.stdout.toString().split("\n")) {
      const [oid, parent, action] = line.split("\t");
      if (oid && parent && action && oidPattern.test(parent) && localAction.test(action))
        commits.set(oid, parent);
    }
    return commits;
  }

  async history(folder: Folder): Promise<TurnHistory> {
    const head = await this.#head(folder);
    return { head, commits: head ? await this.#commits(folder) : new Map<string, string>() };
  }

  async review(folder: Folder, history: TurnHistory, before: string, after: string) {
    const { head } = history;
    const changes = (await this.allowed(folder, after, before)).map(({ path, from, to }) => ({
      path,
      from: to,
      to: from,
    }));
    const end = await this.#head(folder);
    const merging = await isFile(join(folder.gitDir, "MERGE_HEAD"));
    if (!changes.length || (head === end && !merging))
      return { base: before, changes, incomplete: false };
    const incoming = new Map<string, FileChange>();
    const unknown = { base: before, changes: [], incomplete: true };
    const log = await this.#run(folder, [
      "reflog",
      "show",
      "-n",
      "257",
      "--format=%H%x09%gs",
      "HEAD",
    ]);
    const entries = log.stdout.toString().trimEnd().split("\n");
    const start = head ? entries.findIndex((line) => line.startsWith(head + "\t")) : entries.length;
    if (start < 0 || !entries[0]?.startsWith(end + "\t")) return unknown;
    const collect = async (from: string, to: string) => {
      for (const change of await this.changes(folder, from, to)) {
        const first = incoming.get(change.path);
        incoming.set(change.path, first ? { ...change, from: first.from } : change);
      }
    };
    let commits: Map<string, string> | undefined;
    const beforeLocalCommits = async (oid: string) => {
      commits ??= await this.#commits(folder);
      while (!history.commits.has(oid) && commits.has(oid)) oid = commits.get(oid)!;
      return oid;
    };
    const merge = async (from: string, tip: string) => {
      const to = await beforeLocalCommits(tip);
      if (from !== to) await collect(await this.#oid(folder, ["merge-base", from, to]), to);
    };
    let incomplete = false;
    let previous = head;
    for (const line of entries.slice(0, start).reverse()) {
      const oid = line.slice(0, line.indexOf("\t"));
      const action = line.slice(oid.length + 1);
      if (!oidPattern.test(oid)) return unknown;
      const from = previous;
      previous = oid;
      if (
        from === oid ||
        localAction.test(action) ||
        /rebase.*\((pick|continue|finish|squash|fixup|reword|edit)\):/.test(action)
      )
        continue;
      let to = oid;
      if (/^(pull|merge|commit \(merge\))/.test(action) || /rebase.*\(start\):/.test(action)) {
        if (!action.includes("Fast-forward") && !action.includes("(start):")) {
          const parents = (await this.#run(folder, ["rev-list", "--parents", "-1", oid])).stdout
            .toString()
            .trim()
            .split(" ");
          if (parents.length !== 3 || parents[1] !== from) return unknown;
          to = parents[2]!;
        }
        await merge(from, to);
      } else {
        if (!head) return unknown;
        if (!/^(checkout|reset):/.test(action)) incomplete = true;
        incoming.clear();
        await collect(head, await beforeLocalCommits(oid));
      }
    }
    if (merging) {
      const other = await this.#oid(folder, ["rev-parse", "--verify", "MERGE_HEAD"]);
      await merge(end, other);
    }
    const adjust: FileChange[] = [];
    const local: FileChange[] = [];
    for (const change of changes) {
      const remote = incoming.get(change.path);
      if (!remote) {
        local.push(change);
        continue;
      }
      if (sameBlob(remote.to, change.to)) continue;
      if (!sameBlob(remote.from, change.from)) {
        incomplete = true;
        if (!remote.to || !change.to) continue;
      }
      adjust.push(remote);
      local.push({ ...change, from: remote.to });
    }
    if (!adjust.length) return { base: before, changes: local, incomplete };
    const keys = await this.#privateKeys(
      folder,
      adjust.flatMap(({ to }) => (to ? [to.oid] : [])),
    );
    const safe = adjust.filter(({ to }) => !to || !keys.has(to.oid));
    const index = await this.#index(folder);
    index.file += ".review-" + randomUUID();
    try {
      await this.#run(folder, ["read-tree", before], { index });
      const base = await this.#target(folder, index, before, safe);
      return {
        base,
        changes: local.filter(({ from }) => !from || !keys.has(from.oid)),
        incomplete: incomplete || keys.size > 0,
      };
    } finally {
      await removeIndex(index);
    }
  }

  /** The paths that differ between two trees, and what each is in both. */
  async changes(folder: Folder, from: string, to: string): Promise<FileChange[]> {
    if (from === to) return [];
    const output = await this.#run(folder, [
      "diff-tree",
      "-r",
      "-z",
      "--raw",
      "--no-renames",
      "--no-abbrev",
      "--no-ext-diff",
      from,
      to,
    ]);
    const fields = records(output.stdout);
    const changes: FileChange[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const [fromMode, mode, fromOid, oid] = fields[at]!.toString().split(" ") as [
        string,
        string,
        string,
        string,
      ];
      const path = utf8(fields[at + 1]!);
      if (path === undefined || fromMode === `:${gitlink}` || mode === gitlink) continue;
      changes.push({
        path,
        from: fromMode === ":000000" ? null : { mode: fromMode.slice(1), oid: fromOid },
        to: mode === "000000" ? null : { mode, oid },
      });
    }
    return changes;
  }

  /**
   * Of these changes, those that may be made in the folder: none to a file that likely holds a
   * secret or whose filter must not run, and none over a file that is not in `now`, such as one that
   * Git ignores.
   */
  async allowed(folder: Folder, now: string, target: string) {
    const changes = await this.changes(folder, now, target);
    if (changes.length === 0) return [];
    const ignored = new Set(
      (await this.#ignored(folder, target)).ignored.map((path) => path.toString()),
    );
    return this.#safeChanges(
      folder,
      now,
      changes.filter(({ path }) => !ignored.has(path)),
    );
  }

  async #safeChanges(folder: Folder, now: string, changes: FileChange[]) {
    const filtered = folder.trusted ? new Set<string>() : await this.#filtered(folder, changes);
    const candidates = changes.filter(({ path }) => !hasSecretName(path) && !filtered.has(path));
    const known = await this.#pathsOf(folder, now, candidates);
    const allowed: FileChange[] = [];
    for (let from = 0; from < candidates.length; from += readsAtOnce) {
      const part = candidates.slice(from, from + readsAtOnce);
      const free = await Promise.all(part.map(({ path }) => isFree(folder.root, path, known)));
      allowed.push(...part.filter((_, index) => free[index]));
    }
    const secrets = await likelySecrets(
      folder.root,
      allowed.map(({ path }) => Buffer.from(path)),
    );
    const secret = new Set(secrets.map((path) => path.toString()));
    const safe = allowed.filter(({ path }) => !secret.has(path));
    const oids = [...new Set(safe.flatMap(({ to }) => (to ? [to.oid] : [])))];
    const keys = await this.#privateKeys(folder, oids);
    return safe.filter(({ to }) => !to || !keys.has(to.oid));
  }

  async #privateKeys(folder: Folder, oids: string[]) {
    if (oids.length === 0) return new Set<string>();
    const { stdout } = await this.#run(folder, ["cat-file", "--batch=%(objectsize)"], {
      bare: true,
      input: Buffer.from(oids.join("\n") + "\n"),
      filterStdout: privateKeyFlags(),
    });
    if (stdout.length !== oids.length)
      throw new PointsError("Git has cleaned what the files held then.");
    return new Set(oids.filter((_, i) => stdout[i] === 1));
  }

  /** Rolls back a failed checkout and returns a rollback for failures after checkout. */
  restore(folder: Folder, now: string, changes: readonly FileChange[]) {
    return this.#inLine(folder, async () => {
      if (changes.length === 0) return;
      await this.#checkHeld(folder, changes);
      if ((await this.#take(folder)) !== now)
        throw new PointsError("The files changed in the meantime. Try again.");
      const index = await this.#index(folder);
      if (folder.trusted) {
        const filtered = await this.#filtered(folder, changes);
        for (const { path, to } of changes) {
          if (to && filtered.has(path))
            await this.#run(folder, ["cat-file", "--filters", `--path=${path}`, to.oid], {
              index,
              filterStdout: () => Buffer.alloc(0),
            });
        }
      }
      const target = await this.#target(folder, index, now, changes);
      const rollback = () => this.#rollback(folder, index, target, now, changes);
      try {
        await this.#run(folder, ["read-tree", "-m", "-u", now, target], { index });
        const deleted = changes.filter(({ to }) => !to).map(({ path }) => Buffer.from(path));
        const behind = new Set(await behindLinks(folder.root, deleted));
        for (const path of deleted) {
          if (behind.has(path)) continue;
          const file = await lstat(join(folder.root, path.toString())).catch((error: unknown) => {
            if (!isSystemError(error) || (error.code !== "ENOENT" && error.code !== "ENOTDIR"))
              throw error;
          });
          if (file && !file.isDirectory()) throw new PointsError("Git could not remove a file.");
        }
      } catch (error) {
        await rollback();
        throw error;
      }
      return () => this.#inLine(folder, rollback);
    });
  }

  async #rollback(
    folder: Folder,
    index: Index,
    target: string,
    original: string,
    changes: readonly FileChange[],
  ) {
    try {
      await this.#run(folder, ["read-tree", target], { index });
      const empty = await this.#oid(folder, ["hash-object", "-t", "tree", "--stdin"], {
        input: Buffer.alloc(0),
      });
      let remaining = changes.map(({ path, from, to }) => ({ path, from: to, to: from }));
      let failure: PointsError | undefined;
      for (;;) {
        const diff = await this.#run(folder, ["diff", "--name-only", "-z", "--no-ext-diff"], {
          index,
        });
        const different = new Set(records(diff.stdout).map((path) => path.toString()));
        const parents = new Set([...different].flatMap(parentPaths));
        const undo = await this.#safeChanges(
          folder,
          target,
          remaining.filter(
            ({ path }) =>
              !different.has(path) &&
              !parents.has(path) &&
              !parentPaths(path).some((parent) => different.has(parent)),
          ),
        );
        if (!undo.length) return;
        if (failure && undo.length === remaining.length) throw failure;
        // Git rejects a removal patch if any content would remain. With --index it can recreate a missing file.
        const patch = async (from: string, to: string) =>
          (
            await this.#run(
              folder,
              [
                "diff",
                "--binary",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--no-color",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                from,
                to,
                "--",
                ...undo.map(({ path }) => path),
              ],
              { index },
            )
          ).stdout;
        const input = Buffer.concat([await patch(target, empty), await patch(empty, original)]);
        try {
          await this.#run(folder, ["apply", "--whitespace=nowarn"], { index, input });
          return;
        } catch (error) {
          if (failure || !(error instanceof PointsError)) throw error;
          failure = error;
          remaining = undo;
        }
      }
    } finally {
      await removeIndex(index);
    }
  }

  async #target(folder: Folder, index: Index, now: string, changes: readonly FileChange[]) {
    const scratch = { ...index, file: `${index.file}.target-${randomUUID()}` };
    try {
      await copyFile(index.file, scratch.file);
      const none = "0".repeat(now.length);
      const removals = changes.map(({ path }) => `0 ${none}\t${path}\0`);
      const additions = changes.map(({ path, to }) =>
        to ? `${to.mode} ${to.oid}\t${path}\0` : "",
      );
      await this.#run(folder, ["update-index", "-z", "--index-info"], {
        index: scratch,
        input: Buffer.from([...removals, ...additions].join("")),
      });
      return await this.#oid(folder, ["write-tree"], { index: scratch });
    } finally {
      await removeIndex(scratch);
    }
  }

  /** Makes these the trees that a session holds, by any names. None lets go of all of them. */
  hold(folder: Folder, session: string, trees: ReadonlyMap<string, string>): Promise<void> {
    return this.#inLine(folder, async () => {
      const ref = pointsRefPrefix + session;
      if (trees.size === 0) {
        await this.#run(folder, ["update-ref", "-d", ref], { bare: true });
        return;
      }
      const lines = [...trees].map(([name, tree]) => `040000 tree ${tree}\t${name}\0`);
      const input = Buffer.from(lines.join(""));
      for (let attempt = 0; attempt < 2; attempt++) {
        let all: string | undefined;
        try {
          all = await this.#oid(folder, ["mktree", "-z"], { input, bare: true });
          await this.#run(folder, ["update-ref", ref, all], { bare: true });
        } catch (error) {
          if (
            attempt === 0 &&
            error instanceof PointsError &&
            !(await this.#areHeld(folder, all ? [all] : [...trees.values()], "tree"))
          )
            continue;
          throw error;
        }
        if (await this.#areHeld(folder, [all, ...trees.values()], "tree")) return;
        // A broken ref makes Git's own cleaning fail.
        await this.#run(folder, ["update-ref", "-d", ref], { bare: true });
      }
      throw new PointsError("Git cleaned the files while they were kept.");
    });
  }

  async #index(folder: Folder): Promise<Index> {
    const name = createHash("sha256").update(folder.gitDir).digest("hex").slice(0, 32);
    return { file: join(this.#indexes, `${name}.v3`), filtersOff: await this.#filtersOff(folder) };
  }

  #inLine<T>({ gitDir }: Folder, work: () => Promise<T>): Promise<T> {
    const done = (this.#lines.get(gitDir) ?? Promise.resolve()).then(work, work);
    const settled = done.catch(() => {});
    this.#lines.set(gitDir, settled);
    void settled.then(() => {
      if (this.#lines.get(gitDir) === settled) this.#lines.delete(gitDir);
    });
    return done;
  }

  async #take(folder: Folder): Promise<string> {
    const index = await this.#index(folder);
    const old = await isFile(index.file);
    try {
      return await this.#takeWith(folder, index, old);
    } catch (error) {
      // Git may have cleaned a file that only this index still named.
      if (old && error instanceof PointsError) return this.#takeWith(folder, index, false);
      throw error;
    }
  }

  async #takeWith(folder: Folder, index: Index, started: boolean): Promise<string> {
    try {
      if (!started) await this.#start(folder, index);
      const listed = await this.#run(
        folder,
        ["ls-files", "-z", "--modified", "--deleted", "--others", "--exclude-standard", "-t"],
        { index },
      );
      const news: Buffer[] = [];
      const known = new Map<string, Buffer>();
      for (const record of records(listed.stdout)) {
        const path = record.subarray(2);
        if (record[0] === 0x3f) news.push(path);
        else known.set(path.toString("latin1"), path);
      }
      const excluded = await this.#exclude(folder, index, [...known.values()]);
      for (const path of excluded) known.delete(path.toString("latin1"));
      const { ignored, added } = await this.#ignored(folder, index);
      const behind = new Set(await behindLinks(folder.root, added));
      for (const path of added) if (!behind.has(path)) news.push(path);
      if (ignored.length > 0) await this.#updatePaths(folder, index, "--force-remove", ignored);
      for (const path of ignored) known.delete(path.toString("latin1"));
      const { kept, oversized } = await this.#kept(folder, news);
      if (oversized.length > 0) await this.#updatePaths(folder, index, "--force-remove", oversized);
      for (const path of oversized) known.delete(path.toString("latin1"));
      const paths = [...known.values(), ...kept];
      if (paths.length > 0)
        await this.#run(
          folder,
          ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"],
          {
            index,
            input: Buffer.concat(paths.flatMap((path) => [path, Buffer.alloc(1)])),
          },
        );
      return await this.#oid(folder, ["write-tree"], { index });
    } catch (error) {
      await removeIndex(index);
      throw error;
    }
  }

  /** The person's index lets Git reuse blobs for unchanged files. */
  async #start(folder: Folder, index: Index) {
    await mkdir(this.#indexes, { recursive: true, mode: folderMode(this.#indexes) });
    await copyIndex(join(folder.gitDir, "index"), index.file).catch(() =>
      this.#run(folder, ["read-tree", "--empty"], { index }),
    );
    const listed = await this.#run(folder, ["ls-files", "-v", "--stage", "-z"], { index });
    const paths: Buffer[] = [];
    const assumed: Buffer[] = [];
    const sparse = new Map<Buffer, string>();
    for (const record of records(listed.stdout)) {
      const tab = record.indexOf(9);
      const path = record.subarray(tab + 1);
      paths.push(path);
      const tag = record.toString("ascii", 0, 1);
      if (tag !== tag.toUpperCase()) assumed.push(path);
      if (tag.toUpperCase() !== "S") continue;
      const [mode, oid] = record.toString("ascii", 2, tab).split(" ");
      if (mode !== gitlink && oid) sparse.set(path, oid);
    }
    if (assumed.length > 0)
      await this.#updatePaths(folder, index, "--no-assume-unchanged", assumed);
    const keys = await this.#privateKeys(folder, [...new Set(sparse.values())]);
    const excluded = new Set<Buffer>();
    for (const [path, oid] of sparse) if (keys.has(oid)) excluded.add(path);
    await this.#exclude(folder, index, paths, excluded);
  }

  async #exclude(folder: Folder, index: Index, paths: Buffer[], excluded = new Set<Buffer>()) {
    for (const path of await behindLinks(folder.root, paths)) excluded.add(path);
    const secrets = await likelySecrets(
      folder.root,
      paths.filter((path) => !excluded.has(path)),
    );
    for (const path of secrets) excluded.add(path);
    if (excluded.size > 0) await this.#updatePaths(folder, index, "--force-remove", [...excluded]);
    return excluded;
  }

  async #ignored(folder: Folder, source: Index | string) {
    const args = ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"];
    const listed =
      typeof source === "string"
        ? await this.#run(folder, [...args, `--with-tree=${source}`])
        : await this.#run(folder, args, { index: source });
    const paths = records(listed.stdout);
    const tracked = records((await this.#run(folder, args)).stdout);
    const difference = (one: Buffer[], other: Buffer[]) => {
      const known = new Set(other.map((path) => path.toString("latin1")));
      return one.filter((path) => !known.has(path.toString("latin1")));
    };
    return { ignored: difference(paths, tracked), added: difference(tracked, paths) };
  }

  async #updatePaths(folder: Folder, index: Index, flag: string, paths: readonly Buffer[]) {
    await this.#run(folder, ["update-index", flag, "-z", "--stdin"], {
      index,
      input: Buffer.concat(paths.flatMap((path) => [path, Buffer.alloc(1)])),
    });
  }

  async #kept(folder: Folder, news: readonly Buffer[]) {
    if (news.length > maxNewFiles) throw new PointsError("There are too many new files to keep.");
    const others = await this.#run(folder, ["ls-files", "-z", "--others", "--exclude-standard"]);
    const fresh = new Set(news.map((path) => path.toString("latin1")));
    const existing = records(others.stdout).filter((path) => !fresh.has(path.toString("latin1")));
    const paths = [...news, ...existing];
    const oversized: Buffer[] = [];
    const kept: Buffer[] = [];
    for (let from = 0; from < paths.length; from += readsAtOnce) {
      const part = paths.slice(from, from + readsAtOnce);
      const fits = await Promise.all(
        part.map(async (path) => {
          const file = Buffer.concat([Buffer.from(`${folder.root}/`), path]);
          try {
            const found = await lstat(file);
            const large = found.isFile() && found.size > maxNewFileBytes;
            if (!fresh.has(path.toString("latin1"))) {
              if (large) oversized.push(path);
              return false;
            }
            if (found.isSymbolicLink()) return true;
            if (!found.isFile() || large) return false;
            await access(file, constants.R_OK);
            return true;
          } catch {
            return false;
          }
        }),
      );
      kept.push(...part.filter((_, index) => fits[index]));
    }
    const secrets = new Set(await likelySecrets(folder.root, kept));
    return { kept: kept.filter((path) => !secrets.has(path)), oversized };
  }

  /** What makes Git run none of the filters that the configuration of an untrusted folder names. */
  async #filtersOff(folder: Folder): Promise<string[]> {
    if (folder.trusted) return [];
    const drivers = await this.#filterDrivers(folder);
    return drivers.flatMap((driver) =>
      [
        `${driver}.clean=`,
        `${driver}.smudge=`,
        `${driver}.process=`,
        `${driver}.required=false`,
      ].flatMap((setting) => ["-c", setting]),
    );
  }

  async #filterDrivers(folder: Folder): Promise<string[]> {
    const output = await this.#run(
      folder,
      ["config", "-z", "--name-only", "--get-regexp", "^filter\\."],
      { codes: [0, 1] },
    );
    const names = records(output.stdout).map((name) => name.toString());
    if (names.some((name) => name.includes("=")))
      throw new PointsError("The repository names a filter that cannot be left out.");
    return [...new Set(names.map((name) => name.slice(0, name.lastIndexOf("."))))];
  }

  async #filtered(folder: Folder, changes: readonly FileChange[]): Promise<Set<string>> {
    if (changes.length === 0) return new Set();
    const output = await this.#run(folder, ["check-attr", "-z", "--stdin", "filter"], {
      input: Buffer.from(changes.map(({ path }) => `${path}\0`).join("")),
    });
    const fields = records(output.stdout).map((field) => field.toString());
    const filtered = new Set<string>();
    for (let at = 0; at + 2 < fields.length; at += 3)
      if (fields[at + 2] !== "unspecified" && fields[at + 2] !== "unset") filtered.add(fields[at]!);
    return filtered;
  }

  async #pathsOf(folder: Folder, tree: string, changes: readonly FileChange[]) {
    if (changes.length === 0) return new Set<string>();
    const output = await this.#run(folder, ["ls-tree", "-r", "-z", "--name-only", tree]);
    return new Set(records(output.stdout).map((path) => path.toString()));
  }

  async #checkHeld(folder: Folder, changes: readonly FileChange[]) {
    const oids = [...new Set(changes.flatMap(({ to }) => (to ? [to.oid] : [])))];
    if (oids.length > 0 && !(await this.#areHeld(folder, oids, "blob")))
      throw new PointsError("Git has cleaned what the files held then.");
  }

  async #areHeld(folder: Folder, oids: readonly string[], type: "blob" | "tree") {
    const output = await this.#run(folder, ["cat-file", "--batch-check=%(objecttype)"], {
      input: Buffer.from(oids.map((oid) => `${oid}\n`).join("")),
      bare: true,
    });
    const types = output.stdout.toString().split("\n").filter(Boolean);
    return types.every((found) => found === type);
  }

  async #oid(folder: Folder, args: string[], options?: RunOptions): Promise<string> {
    const output = await this.#run(folder, args, options);
    const oid = output.stdout.toString().trim();
    if (!oidPattern.test(oid)) throw new PointsError("Git gave no id for the files.");
    return oid;
  }

  async #run(folder: Folder, args: string[], options: RunOptions = {}): Promise<GitOutput> {
    const output = await this.#git({
      cwd: options.bare ? folder.repository : folder.root,
      args: [
        ...(options.bare ? ["--git-dir=."] : []),
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.splitIndex=false",
        "-c",
        "core.ignoreStat=false",
        "-c",
        "core.quotePath=false",
        ...(options.index?.filtersOff ?? []),
        ...args,
      ],
      startedAt: this.#clock.now(),
      timeLimitMs,
      maxStdout: maxListBytes,
      overflow: "fail",
      localOnly: true,
      ...(options.filterStdout && { filterStdout: options.filterStdout }),
      ...(options.index && { indexFile: options.index.file }),
      ...(options.input && { input: options.input }),
    });
    if (output.code === null || !(options.codes ?? [0]).includes(output.code))
      throw new PointsError(`Git could not ${args[0]}: ${output.stderr.trim().slice(-300)}`);
    return output;
  }
}

/** Git may run the filters of a repository whenever it writes an index. */
interface Index {
  file: string;
  filtersOff: readonly string[];
}

interface RunOptions {
  filterStdout?: (chunk: Buffer) => Buffer;
  index?: Index;
  input?: Buffer;
  codes?: readonly number[];
  /** Runs in the repository itself, without the working tree. */
  bare?: boolean;
}

// Git cat-file --batch writes a size line, that many bytes and a newline for each blob.
function privateKeyFlags() {
  let header = "";
  let left = 0;
  const prefix = Buffer.alloc(keyPrefixBytes);
  let used = 0;
  return (chunk: Buffer) => {
    let at = 0;
    let flags = 0;
    while (at < chunk.length && left >= 0) {
      if (left === 0) {
        const end = chunk.indexOf(10, at);
        header += chunk.toString("ascii", at, end === -1 ? chunk.length : end);
        if (end === -1) break;
        left = Number(header) + 1;
        header = "";
        at = end + 1;
        if (!Number.isSafeInteger(left) || left < 1) {
          left = -1;
          break;
        }
      }
      const length = Math.min(left, chunk.length - at);
      used += chunk.copy(prefix, used, at, at + Math.min(length, left - 1));
      at += length;
      left -= length;
      if (left === 0) {
        chunk[flags++] = isPrivateKey(prefix.toString("utf8", 0, used)) ? 1 : 0;
        used = 0;
      }
    }
    return Buffer.from(chunk.subarray(0, flags));
  };
}

async function removeIndex(index: Index) {
  for (const file of [index.file, `${index.file}.lock`]) await rm(file, { force: true });
}

const isFile = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** Those of the paths that lead through a link, whose files are not in the folder any more. */
async function behindLinks(root: string, paths: Iterable<Buffer>): Promise<Buffer[]> {
  const links = new Map<string, boolean>();
  const isBehind = async (path: Buffer): Promise<boolean> => {
    const end = path.lastIndexOf("/");
    if (end === -1) return false;
    const parent = path.subarray(0, end);
    const key = parent.toString("latin1");
    const known = links.get(key);
    if (known !== undefined) return known;
    const found = await lstat(Buffer.concat([Buffer.from(`${root}/`), parent])).catch(() => {});
    const behind = found?.isSymbolicLink() === true || (await isBehind(parent));
    links.set(key, behind);
    return behind;
  };
  const found: Buffer[] = [];
  for (const path of paths) if (await isBehind(path)) found.push(path);
  return found;
}

function parentPaths(path: string) {
  const parents: string[] = [];
  for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1))
    parents.push(path.slice(0, end));
  return parents;
}

/** Whether a file can get a path without taking the place of one that is not `known`. */
async function isFree(root: string, path: string, known: ReadonlySet<string>): Promise<boolean> {
  if (known.has(path)) return true;
  for (const parent of parentPaths(path)) {
    if (known.has(parent)) return true;
    const found = await lstat(join(root, parent)).catch(() => undefined);
    if (!found) return true;
    if (!found.isDirectory()) return false;
  }
  const found = await lstat(join(root, path)).catch(() => undefined);
  return !found || (found.isDirectory() && (await holdsOnly(root, path, known)));
}

async function holdsOnly(root: string, folder: string, known: ReadonlySet<string>) {
  for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (known.has(path)) continue;
    if (!entry.isDirectory() || !(await holdsOnly(root, path, known))) return false;
  }
  return true;
}

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function utf8(bytes: Buffer): string | undefined {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
}

function records(output: Buffer): Buffer[] {
  const found: Buffer[] = [];
  for (let from = 0, end; (end = output.indexOf(0, from)) !== -1; from = end + 1)
    found.push(output.subarray(from, end));
  return found;
}
