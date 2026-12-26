import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  fchmodSync,
  mkdirSync,
  constants,
} from "node:fs";
import {
  chmod,
  copyFile,
  link,
  mkdir,
  realpath,
  readFile,
  symlink,
  readdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { createDeflate, deflateSync } from "node:zlib";
import { maxBranchNameBytes, type WorktreeBase } from "@whaleshark/protocol";
import { isInside } from "./folders.ts";
import { isSystemError } from "./exit.ts";
import { statAt, type BlobEntry } from "./git-move-files.ts";
import { MoveGit } from "./git-move-trees.ts";
import { chooseRemote, remoteHead } from "./git-remote.ts";
import {
  batch,
  requireHistory,
  checkNames,
  checkLfs,
  moveRun,
  scratch,
  trees,
  type Place,
  type Trees,
} from "./session-move-git.ts";
import { MoveProblem, type IncomingMove, type MovePackingOptions } from "./session-move-pack.ts";
import { check, limit, type Reader } from "./session-move-stream.ts";
import { heldWorktreeNames, type StoredWorktree } from "./session-store.ts";
import { createPartial, writeBytes } from "./stored-files.ts";
import { suffixed } from "./worktree-names.ts";
import { markFile } from "./worktree-presence.ts";
import { directBranch, findRecord, lockReason, isLinked } from "./worktrees.ts";

const header = /^([a-f0-9]{40}|[a-f0-9]{64}) (commit|tree|blob) (0|[1-9]\d*)$/;

async function unpackObjects(reader: Reader, temp: MoveGit, code: Trees, signal: AbortSignal) {
  const ids = new Set<string>();
  for (let i = 0; i < code.count; i++) {
    signal.throwIfAborted();
    const prefix = reader.read(Math.min(100, reader.size - reader.offset));
    const line = prefix.indexOf(10);
    check(line > 0);
    reader.offset -= prefix.length - line - 1;
    const match = header.exec(prefix.toString("latin1", 0, line));
    check(match);
    const [, id, kind, decimal] = match;
    check(id.length === code.head.length && !ids.has(id));
    ids.add(id);
    const size = Number(decimal);
    check(kind === "blob" || size <= 16 * 1024 * 1024);
    const hash = createHash(id.length === 40 ? "sha1" : "sha256");
    const start = Buffer.from(kind + " " + decimal + "\0");
    hash.update(start);
    const file = join(temp.cwd, "objects", id.slice(0, 2), id.slice(2));
    mkdirSync(dirname(file), { recursive: true });
    if (size <= 65536) {
      const data = reader.read(size);
      hash.update(data);
      await writeFile(file, deflateSync(Buffer.concat([start, data])), { flag: "wx" });
    } else {
      const range = reader.segment(size);
      async function* source() {
        yield start;
        for await (const chunk of createReadStream(reader.path, range) as AsyncIterable<Buffer>) {
          hash.update(chunk);
          yield chunk;
        }
      }
      await pipeline(source(), createDeflate(), createWriteStream(file, { flags: "wx" }), {
        signal,
      });
    }
    check(hash.digest("hex") === id && reader.read(1)[0] === 10);
  }
  check(reader.offset === reader.size);
  const roots = [code.head, code.index, code.work];
  for (const [i, id] of roots.entries()) {
    check(id.length === code.head.length);
    check(
      (await temp.command(["cat-file", "-t", id])).toString().trim() ===
        (i === 0 ? "commit" : "tree"),
    );
  }
  await temp.command(["fsck", "--strict", "--full", "--no-dangling", ...roots]);
  const reachable = await temp.command(
    ["rev-list", "--objects", "--no-object-names", ...roots],
    undefined,
    undefined,
    true,
  );
  for (const id of reachable.toString().split("\n")) ids.delete(id);
  check(ids.size === 0);
}

async function materialize(git: MoveGit, entries: Map<string, BlobEntry>, folder: string) {
  const files = [...entries];
  let position = 0;
  let line = "";
  let fd: number | undefined;
  let left = 0;
  let bytes = 0;
  try {
    await batch(
      git,
      files.map(([, entry]) => entry.oid),
      (chunk) => {
        let offset = 0;
        while (offset < chunk.length) {
          if (fd === undefined) {
            const end = chunk.indexOf(10, offset);
            line += chunk.toString("latin1", offset, end === -1 ? chunk.length : end);
            check(line.length < 100);
            if (end === -1) break;
            const match = header.exec(line);
            const [, entry] = files[position++];
            check(match && match[1] === entry.oid && match[2] === "blob");
            left = Number(match[3]);
            bytes += left;
            limit(bytes);
            if (entry.mode === "120000") check(left > 0 && left < 4096);
            fd = createPartial(join(folder, String(position)));
            fchmodSync(fd, (entry.mode === "100755" ? 0o755 : 0o644) & ~process.umask());
            offset = end + 1;
            line = "";
          }
          const count = Math.min(left, chunk.length - offset);
          writeBytes(fd, chunk.subarray(offset, offset + count));
          left -= count;
          offset += count;
          if (!left && offset < chunk.length) {
            check(chunk[offset++] === 10);
            closeSync(fd);
            fd = undefined;
          }
        }
      },
    );
    check(fd === undefined && position === files.length && !line);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

async function defaultCode(place: Place) {
  const { git, source } = place;
  const names = (await git.command(["remote"])).toString().trim().split("\n").filter(Boolean);
  let base: WorktreeBase = { kind: "current" };
  let revision = "HEAD";
  if (names.length) {
    const remote = await chooseRemote({ run: git.run, repository: source }, names, null, "fetch");
    const branch = await remoteHead(git.run, git.cwd, remote);
    if (branch) {
      base = { kind: "remote", remote, branch, fetch: false };
      revision = "refs/remotes/" + remote + "/" + branch;
    }
  }
  const head = await git.oid(["rev-parse", "--verify", revision + "^{commit}"]);
  const index = await git.oid(["rev-parse", head + "^{tree}"]);
  return { code: { head, index, work: index, branch: "session", count: 0 }, base };
}

export interface Checkout {
  plan: StoredWorktree;
  root: string;
  temp: string;
  staged: string;
  work: string;
}

export async function prepareCheckout(
  options: MovePackingOptions,
  place: Place,
  move: IncomingMove,
  reader: Reader,
  dir: string,
  signal: AbortSignal,
): Promise<Checkout> {
  const { git, source } = place;
  const { code, base }: { code: Trees; base: WorktreeBase } = move.code
    ? { code: trees.parse(reader.record()), base: { kind: "current" } }
    : await defaultCode(place);
  check(
    (await git.command(["rev-parse", "--show-object-format"])).toString().trim() ===
      (code.head.length === 40 ? "sha1" : "sha256"),
  );
  const temp = await scratch(place, dir, code.head.length);
  if (move.code) {
    await unpackObjects(reader, temp, code, signal);
    await requireHistory(temp, code.head, git);
  }
  const work = await temp.entries("", code.work);
  for (const entries of [
    work,
    await temp.entries("", code.index),
    await temp.entries("", code.head),
  ]) {
    checkNames(entries);
    await checkLfs(temp, entries);
  }
  await temp.command(["read-tree", code.index], join(dir, "staged"));
  const staged = join(dir, "files");
  await mkdir(staged);
  await materialize(temp, work, staged);
  check(
    !source.sessionPath ||
      [...work.keys()].some((path) => path.startsWith(source.sessionPath + "/")),
  );
  const id = randomUUID();
  const parent = options.worktreeFolder();
  check(!isInside(parent, source.root));
  await mkdir(parent, { recursive: true, mode: 0o700 });
  check((await realpath(parent)) === parent);
  const folder = join(parent, id);
  return {
    root: source.root,
    temp: temp.cwd,
    staged,
    work: code.work,
    plan: {
      id,
      project: move.project,
      session: null,
      repository: source.common,
      folder,
      sessionFolder: join(folder, source.sessionPath),
      branch: code.branch,
      base,
      baseCommit: code.head,
      state: "ready",
      created: options.now(),
      removed: null,
      lastTurnEnd: null,
    },
  };
}

export async function chooseBranch(
  options: MovePackingOptions,
  checkout: Checkout,
  signal: AbortSignal,
) {
  const { root, plan } = checkout;
  const { id, folder } = plan;
  const git = new MoveGit(moveRun(options, signal), root);
  const held = heldWorktreeNames(options.db);
  const taken = (
    await git.command(
      ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads"],
      undefined,
      undefined,
      true,
    )
  )
    .toString()
    .split("\n")
    .filter(Boolean);
  for (const row of await git.records(["worktree", "list", "--porcelain", "-z"])) {
    const prefix = "branch refs/heads/";
    if (row.startsWith(prefix)) taken.push(row.slice(prefix.length));
  }
  const branch = [...suffixed(plan.branch), ...suffixed("session")].find(
    (name) =>
      Buffer.byteLength(name) <= maxBranchNameBytes &&
      !held.branch(plan.repository, name, id) &&
      !taken.some(
        (ref) => ref === name || ref.startsWith(name + "/") || name.startsWith(ref + "/"),
      ),
  );
  check(branch && !held.folder(folder) && !(await statAt(folder)));
  plan.branch = branch;
}

async function promote(temp: string, repository: string, signal: AbortSignal) {
  const objects = join(repository, "objects");
  check((await realpath(objects)) === objects);
  for (const prefix of await readdir(join(temp, "objects"))) {
    if (!/^[0-9a-f]{2}$/.test(prefix)) continue;
    const target = join(repository, "objects", prefix);
    await mkdir(target, { recursive: true });
    check((await realpath(target)) === target);
    for (const suffix of await readdir(join(temp, "objects", prefix))) {
      signal.throwIfAborted();
      const path = join(target, suffix);
      try {
        await link(join(temp, "objects", prefix, suffix), path);
      } catch (error) {
        if (!isSystemError(error)) throw error;
        if (error.code === "EXDEV")
          await copyFile(join(temp, "objects", prefix, suffix), path, constants.COPYFILE_EXCL);
        else if (error.code !== "EEXIST") throw error;
      }
    }
  }
}

async function installFiles(
  entries: Map<string, BlobEntry>,
  staged: string,
  folder: string,
  signal: AbortSignal,
) {
  const directories = new Set([folder]);
  const links: { source: string; target: string }[] = [];
  let index = 0;
  try {
    for (const [path, entry] of entries) {
      signal.throwIfAborted();
      let parent = folder;
      for (const part of path.split("/").slice(0, -1)) {
        parent = join(parent, part);
        if (!directories.has(parent)) {
          await mkdir(parent, { mode: 0o755 });
          directories.add(parent);
        }
      }
      const source = join(staged, String(++index));
      const target = join(folder, path);
      if (entry.mode === "120000") links.push({ source, target });
      else await copyFile(source, target, constants.COPYFILE_EXCL);
    }
    for (const { source, target } of links) {
      signal.throwIfAborted();
      const bytes = await readFile(source);
      check(!bytes.includes(0));
      await symlink(bytes, target);
    }
  } catch (error) {
    if (
      isSystemError(error) &&
      ["EEXIST", "EINVAL", "ENAMETOOLONG", "EOPNOTSUPP", "EPERM"].includes(error.code ?? "")
    )
      throw new MoveProblem(
        "The folder there cannot store all the file names or links. This session is still here. Choose another folder or leave the code behind.",
      );
    throw error;
  }
}

export async function installCheckout(
  options: MovePackingOptions,
  checkout: Checkout,
  signal: AbortSignal,
) {
  const { plan, root, temp, staged } = checkout;
  const { folder, branch, baseCommit, id } = plan;
  const git = new MoveGit(moveRun(options, signal), root);
  check(
    (await realpath(options.projectFolder(plan.project))) ===
      join(root, relative(folder, plan.sessionFolder)),
  );
  check((await realpath(dirname(folder))) === dirname(folder));
  check(
    (await git.command(["rev-parse", "--path-format=absolute", "--git-common-dir"]))
      .toString()
      .trimEnd() === plan.repository,
  );
  const incoming = new MoveGit(git.run, temp);
  if (plan.base.kind === "current") await requireHistory(incoming, baseCommit, git);
  await promote(temp, plan.repository, signal);
  await git.command([
    "worktree",
    "add",
    "--no-checkout",
    "--detach",
    "--lock",
    "--reason",
    lockReason(id),
    "--end-of-options",
    folder,
    baseCommit,
  ]);
  const metadata = await findRecord(plan);
  check(metadata && (await isLinked(plan)));
  await chmod(folder, 0o755 & ~process.umask());
  await writeFile(join(metadata, markFile), id, { flag: "wx" });
  await copyFile(join(dirname(staged), "staged"), join(metadata, "index"), constants.COPYFILE_EXCL);
  await installFiles(await incoming.entries("", checkout.work), staged, folder, signal);
  const ref = "refs/heads/" + branch;
  await git.command([
    "update-ref",
    "--create-reflog",
    "-m",
    lockReason(id),
    "--no-deref",
    ref,
    baseCommit,
    "0".repeat(baseCommit.length),
  ]);
  await new MoveGit(git.run, folder).command(["symbolic-ref", "HEAD", ref]);
  await git.command(["worktree", "unlock", "--end-of-options", folder]);
}

export async function undoCheckout(options: MovePackingOptions, checkout: Checkout) {
  const { plan, root } = checkout;
  const git = new MoveGit(moveRun(options), root);
  check((await realpath(plan.repository)) === plan.repository);
  const record = await findRecord(plan);
  if (record) {
    check(await isLinked(plan));
    await git.command([
      "worktree",
      "remove",
      "--force",
      "--force",
      "--end-of-options",
      plan.folder,
    ]);
  }
  if (await directBranch(git.run, root, plan.branch)) {
    const ref = "refs/heads/" + plan.branch;
    const result = await git.run({
      cwd: root,
      args: ["rev-parse", "--verify", "-q", ref],
      maxStdout: 100,
      overflow: "fail",
    });
    if (result.code !== 0 || result.stdout.toString().trim() !== plan.baseCommit) return;
    const last = await git.command(["reflog", "show", "-1", "--format=%gs", ref, "--"]);
    if (last.toString().trim() !== lockReason(plan.id)) return;
    const users = await git.records(["worktree", "list", "--porcelain", "-z"]);
    if (!users.includes("branch " + ref))
      await git.command(["update-ref", "--no-deref", "-d", ref, plan.baseCommit]);
  }
}
