import { folderMode } from "./private-files.ts";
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
import {
  errorCode,
  hostPathKey,
  isInsideHostFolder,
  isBranchName,
  maxBranchNameBytes,
} from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import { programs } from "./program.ts";
import { localFolder } from "./host-paths.ts";
import { windowsWorktreeFiles } from "./windows-worktree-files.ts";
import { blocked, WindowsRemoval, windowsOwnership } from "./worktree-removal.ts";
import { systemSessionClock } from "./timeline.ts";
import { operationFiles } from "./git-status.ts";
import { isSystemError } from "./exit.ts";
import { statAt, type BlobEntry } from "./git-move-files.ts";
import { MoveGit } from "./git-move-trees.ts";
import { chooseRemote } from "./git-remote.ts";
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
import {
  moveFailure,
  MoveProblem,
  type IncomingMove,
  type MovePackingOptions,
} from "./session-move-pack.ts";
import { check, limit, type Reader } from "./session-move-stream.ts";
import { heldWorktreeNames, type StoredWorktree } from "./session-store.ts";
import { createPartial, writeBytes } from "./stored-files.ts";
import { suffixed } from "./worktree-names.ts";
import { markFile } from "./worktree-presence.ts";
import {
  cleanUpTimeLimitMs,
  branchDeletion,
  directBranch,
  findRecord,
  lockReason,
  isLinked,
} from "./worktrees.ts";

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

async function defaultBase(
  { git, source }: Place,
  options: MovePackingOptions,
  signal: AbortSignal,
) {
  const names = (await git.command(["remote"])).toString().trim().split("\n").filter(Boolean);
  if (!names.length) {
    if (!(await git.command(["rev-list", "--all", "--max-count=1"])).length) {
      const format = (await git.command(["rev-parse", "--show-object-format"])).toString().trim();
      return {
        head: "0".repeat(format === "sha256" ? 64 : 40),
        branch: "session",
        base: { kind: "current" } as const,
      };
    }
    const { commit } = await git.head();
    return { head: commit, branch: "session", base: { kind: "current" } as const };
  }
  const remote = await chooseRemote({ run: git.run, repository: source }, names, null, "fetch");
  const runRemote = async (args: string[], input?: Buffer) => {
    try {
      return await options.git({
        cwd: git.cwd,
        args,
        input,
        signal,
        startedAt: options.now(),
        timeLimitMs: 30_000,
        maxStdout: 4096,
        overflow: "fail",
      });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof MethodError && error.code === errorCode.timedOut)
        throw new MoveProblem(
          "Getting the default branch took too long. Try again.",
          "default_branch",
        );
      throw error;
    }
  };
  const advertised = await runRemote(["ls-remote", "--symref", "--", remote, "HEAD"]);
  const output = advertised.stdout.toString();
  const branch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(output)?.[1];
  const head = /^([a-f0-9]{40}|[a-f0-9]{64})\tHEAD$/m.exec(output)?.[1];
  if (advertised.code !== 0 || !branch || !isBranchName(branch) || !head)
    throw new MoveProblem(
      "The default branch is unknown. Check the remote on the other computer and try again.",
      "default_branch",
    );
  const hasCommit = async () => {
    const result = await git.run({
      cwd: git.cwd,
      args: ["rev-parse", "--verify", head + "^{commit}"],
      maxStdout: 128,
      overflow: "fail",
    });
    return result.code === 0 && result.stdout.toString().trim() === head;
  };
  const fetchFailed = () =>
    new MoveProblem("Could not fetch the default branch. Try again.", "default_branch");
  const fetchObjects = async (ids: string[]) => {
    const fetched = await runRemote(
      [
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--no-recurse-submodules",
        "--stdin",
        "--end-of-options",
        remote,
      ],
      Buffer.from(ids.join("\n") + "\n"),
    );
    if (fetched.code !== 0) throw fetchFailed();
  };
  if (!(await hasCommit())) {
    await fetchObjects([head]);
    if (!(await hasCommit())) throw fetchFailed();
  }
  let previous = new Set<string>();
  for (;;) {
    const objects = await git.command(
      ["rev-list", "--objects", "--quiet", "--missing=print", "--max-count=1", head],
      undefined,
      undefined,
      true,
    );
    const missing = objects.toString().match(/^\?[a-f0-9]+$/gm);
    if (!missing) break;
    if (missing.some((id) => previous.has(id))) throw fetchFailed();
    await fetchObjects(missing.map((id) => id.slice(1)));
    previous = new Set(missing);
  }
  return {
    head,
    branch: "session",
    base: { kind: "remote", remote, branch, fetch: false } as const,
  };
}

interface Files {
  temp: string;
  staged: string;
  work: string;
}

export interface Checkout {
  plan: StoredWorktree;
  root: string;
  files?: Files;
}

async function prepareFiles(place: Place, reader: Reader, dir: string, signal: AbortSignal) {
  const { git, source } = place;
  const code = trees.parse(reader.record());
  check(
    (await git.command(["rev-parse", "--show-object-format"])).toString().trim() ===
      (code.head.length === 40 ? "sha1" : "sha256"),
  );
  const temp = await scratch(place, dir, code.head.length);
  const shallow = join(source.common, "shallow");
  if ((await statAt(shallow))?.isFile())
    await copyFile(shallow, join(temp.cwd, "shallow"), constants.COPYFILE_EXCL);
  try {
    await unpackObjects(reader, temp, code, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof MoveProblem)) {
      const result = await git.run({
        cwd: git.cwd,
        args: ["fsck", "--full", "--no-dangling"],
        maxStdout: 0,
        overflow: "drop",
      });
      if (result.code !== 0) throw moveFailure(error, "repository");
    }
    throw error;
  }
  await requireHistory(temp, code.head, git);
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
  return {
    head: code.head,
    branch: code.branch,
    base: { kind: "current" } as const,
    files: { temp: temp.cwd, staged, work: code.work },
  };
}

export async function prepareCheckout(
  options: MovePackingOptions,
  place: Place,
  move: IncomingMove,
  reader: Reader,
  dir: string,
  signal: AbortSignal,
): Promise<Checkout> {
  const { source } = place;
  const system = options.system ?? programs;
  const parent = localFolder(options.worktreeFolder(), system);
  localFolder(source.common, system);
  localFolder(source.root, system);
  const prepared = move.code
    ? await prepareFiles(place, reader, dir, signal)
    : await defaultBase(place, options, signal);
  const id = randomUUID();
  check(!isInsideHostFolder(parent, source.root));
  await mkdir(parent, { recursive: true, mode: folderMode(parent) });
  check(hostPathKey(await realpath(parent)) === hostPathKey(parent));
  const folder = join(parent, id);
  return {
    root: source.root,
    ...("files" in prepared && { files: prepared.files }),
    plan: {
      id,
      project: move.project,
      session: null,
      repository: source.common,
      folder,
      sessionFolder: join(folder, source.sessionPath),
      branch: prepared.branch,
      base: prepared.base,
      baseCommit: prepared.head,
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
  checkPaths(options, checkout);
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
        "The folder there cannot store all the file names or links. Choose another folder or leave the code behind.",
      );
    throw error;
  }
}

function checkPaths(options: MovePackingOptions, { root, plan }: Checkout) {
  for (const path of [root, plan.folder, plan.sessionFolder, plan.repository])
    localFolder(path, options.system ?? programs);
}

export async function installCheckout(
  options: MovePackingOptions,
  checkout: Checkout,
  signal: AbortSignal,
) {
  const { plan, root, files } = checkout;
  checkPaths(options, checkout);
  const system = options.system ?? programs;
  const { folder, branch, baseCommit, id } = plan;
  const git = new MoveGit(moveRun(options, signal), root);
  check(
    hostPathKey(await realpath(localFolder(options.projectFolder(plan.project), system))) ===
      hostPathKey(join(root, relative(folder, plan.sessionFolder))),
  );
  check(hostPathKey(await realpath(dirname(folder))) === hostPathKey(dirname(folder)));
  const reported = (await git.command(["rev-parse", "--path-format=absolute", "--git-common-dir"]))
    .toString()
    .trimEnd();
  check(hostPathKey(localFolder(reported, system)) === hostPathKey(plan.repository));
  if (files) {
    await requireHistory(new MoveGit(git.run, files.temp), baseCommit, git);
    await promote(files.temp, plan.repository, signal);
  }
  const orphan = /^0+$/.test(baseCommit);
  await git.command([
    "worktree",
    "add",
    ...(files ? ["--no-checkout"] : []),
    ...(orphan ? ["--orphan", "-b", branch] : ["--detach"]),
    "--lock",
    "--reason",
    lockReason(id),
    "--end-of-options",
    folder,
    ...(orphan ? [] : [baseCommit]),
  ]);
  const owned = system.windows
    ? windowsOwnership(options.windowsFiles ?? windowsWorktreeFiles, plan, lockReason(id), markFile)
    : undefined;
  const metadata = owned ? owned.record : await findRecord(plan);
  check(metadata && (owned ? owned.linked && owned.lock === lockReason(id) : await isLinked(plan)));
  await chmod(folder, 0o755 & ~process.umask());
  await writeFile(join(metadata, markFile), id, { flag: "wx" });
  if (files) {
    const incoming = new MoveGit(git.run, files.temp);
    await copyFile(
      join(dirname(files.staged), "staged"),
      join(metadata, "index"),
      constants.COPYFILE_EXCL,
    );
    await installFiles(await incoming.entries("", files.work), files.staged, folder, signal);
    await new MoveGit(git.run, folder).command(["update-index", "-q", "--refresh"]);
  } else check(hostPathKey(await realpath(plan.sessionFolder)) === hostPathKey(plan.sessionFolder));
  if (!orphan) {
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
  }
  await git.command(["worktree", "unlock", "--end-of-options", folder]);
}

export async function undoCheckout(options: MovePackingOptions, checkout: Checkout) {
  const { plan, root } = checkout;
  checkPaths(options, checkout);
  const system = options.system ?? programs;
  const clock = options.clock ?? { ...systemSessionClock, now: options.now };
  const end = clock.now() + cleanUpTimeLimitMs;
  const run = system.windows
    ? moveRun({
        ...options,
        git: (command) => {
          const remaining = end - clock.now();
          if (remaining <= 0) throw blocked(plan.folder);
          return options.git({ ...command, timeLimitMs: Math.min(remaining, command.timeLimitMs) });
        },
      })
    : moveRun(options);
  const git = new MoveGit(run, root);
  check(hostPathKey(await realpath(plan.repository)) === hostPathKey(plan.repository));
  if (system.windows) {
    const common = (await git.command(["rev-parse", "--path-format=absolute", "--git-common-dir"]))
      .toString()
      .trimEnd();
    if (hostPathKey(localFolder(common, system)) !== hostPathKey(plan.repository))
      throw blocked(plan.folder);
    const files = options.windowsFiles ?? windowsWorktreeFiles;
    const removal = new WindowsRemoval(plan.folder, {
      files,
      clock,
      end,
    });
    const lock = lockReason(plan.id);
    const inspect = () => removal.attempt(() => windowsOwnership(files, plan, lock, markFile));
    const owned = await inspect();
    if (owned.folder && !owned.linked) throw blocked(plan.folder);
    if (owned.record) {
      const record = owned.record;
      await removal.remove(owned, async () => {
        if (
          JSON.stringify(await inspect()) !== JSON.stringify(owned) ||
          (owned.lock !== null && owned.lock !== lock)
        )
          throw blocked(plan.folder);
        for (const [file] of operationFiles)
          if (await statAt(join(record, file))) throw blocked(plan.folder);
        if (await statAt(join(record, "index.lock"))) throw blocked(plan.folder, true);
        const head = await git.run({
          cwd: root,
          args: ["--git-dir=" + record, "rev-parse", "--verify", "-q", "HEAD"],
          maxStdout: 100,
          overflow: "fail",
        });
        if (
          /^0+$/.test(plan.baseCommit)
            ? head.code !== 1
            : head.code !== 0 || head.stdout.toString().trim() !== plan.baseCommit
        )
          throw blocked(plan.folder);
        return true;
      });
    }
  } else {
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
    if (users.includes("branch " + ref)) return;
    if (system.windows) {
      if (heldWorktreeNames(options.db).branch(plan.repository, plan.branch, plan.id)) return;
      const deletion = await branchDeletion(git.run, root, plan.branch, plan.baseCommit, false);
      if (deletion) await git.run(deletion);
    } else await git.command(["update-ref", "--no-deref", "-d", ref, plan.baseCommit]);
  }
}
