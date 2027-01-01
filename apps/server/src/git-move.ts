import { z } from "zod";
import { opendir, realpath, rmdir, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type Result } from "@whaleshark/protocol";
import { requireDurableWrite, storageFull } from "./full-disk.ts";
import { sqliteResultCode } from "./database.ts";
import {
  MoveFiles,
  changed,
  same,
  sourceBase,
  statAt,
  unsafe,
  stamp,
  fileIdentity,
  type Displacement,
  type BlobEntry,
} from "./git-move-files.ts";
import {
  checkoutBase,
  inspect,
  matches,
  MoveGit,
  prefixOf,
  replaceIndex,
  save,
} from "./git-move-trees.ts";
import {
  checkScratch,
  createScratch,
  inventory,
  cleanScratch,
  type Scratch,
} from "./git-move-scratch.ts";
import type { RunGit } from "./git-run.ts";
import { maxSmallOutputBytes, type GitTargets, type Run } from "./git-target.ts";
import { isSystemError } from "./exit.ts";
import { MethodError } from "./method-error.ts";
import { inTransaction, SessionStore } from "./session-store.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { linkedRecord } from "./worktree-presence.ts";
import {
  cleanUpTimeLimitMs,
  isFolder,
  isLinked,
  findRecord,
  notARepositoryMessage,
  readTimeLimitMs,
  type Located,
  type MoveTurn,
  type PlannedWorktree,
  type Worktrees,
} from "./worktrees.ts";

const limitMs = 600_000;
const pendingMessage =
  "Worktree move recovery is pending. Keep both folders and restart the server.";
const expired = () => new MethodError(errorCode.timedOut, "The worktree move took too long.");
const pending = () => new MethodError(errorCode.gitFailed, pendingMessage);
type Params = ParsedParams<"sessions.moveToWorktree">;
type ResultOfMove = Result<"sessions.moveToWorktree">;
type Phase = "saving" | "saved" | "applied" | "failed" | "done";
type Saved = Awaited<ReturnType<typeof save>> &
  Scratch & {
    project: string;
    source: Located;
    plan: PlannedWorktree;
    ref: string;
    afterTurn?: boolean;
    refRejected?: boolean;
    branchStamp?: string;
    pending?: "file" | "index" | "rollback";
    rollbackIndex?: string | null;
    repositoryId: string;
    checkout?: string;
    folders?: [string, string][];
    copies?: [string, string][];
  };
interface RecordOfMove {
  id: string;
  session: string;
  saved: Saved;
  phase: Phase;
  displacement?: Displacement;
  indexCleared: number;
  cleared: number;
  leftovers: number[];
}
interface Options {
  db: DatabaseSync;
  clock: SessionClock;
  sessions: Sessions;
  worktrees: Worktrees;
  targets: GitTargets;
  runGit: RunGit;
  dataDir: string;
  fail: (error: unknown) => void;
  log: (line: string) => void;
}

const displacementSchema = z.object({
  path: z.string(),
  name: z.string(),
  folder: z.string(),
  previous: z.string().nullable(),
  prepared: z.string().nullable(),
});
const leftoversSchema = z.array(z.number());

function safeError(error: unknown) {
  if (!(error instanceof MethodError)) return unsafe();
  switch (error.code) {
    case errorCode.gitFailed:
      return error.message === pendingMessage ? pending() : unsafe();
    case errorCode.branchExists:
      return new MethodError(error.code, "That branch name is already taken.");
    case errorCode.invalidBranch:
      return new MethodError(error.code, "Give a valid name for the new branch.");
    case errorCode.notFound:
      return new MethodError(
        error.code,
        error.message.includes("no commit")
          ? "The folder has no commit yet."
          : error.message.includes("chosen base")
            ? "The chosen base does not have this folder."
            : "The session or folder was not found.",
      );
    case errorCode.timedOut:
      return expired();
    default:
      return error;
  }
}

export function listedMovePaths(paths: string[]) {
  return { count: paths.length, paths: paths.slice(0, 20).map((path) => path.slice(0, 4096)) };
}

class Budget {
  options: Options;
  deadline: number;
  signal?: AbortSignal;
  constructor(options: Options, deadline: number, signal?: AbortSignal) {
    this.options = options;
    this.deadline = deadline;
    this.signal = signal;
  }

  check = () => {
    if (this.signal?.aborted) throw new MethodError("cancelled", "The move request was cancelled.");
    if (this.options.clock.now() >= this.deadline) throw expired();
  };

  git: RunGit = async (command) => {
    this.check();
    const startedAt = this.options.clock.now();
    const end = Math.min(this.deadline, command.startedAt + command.timeLimitMs);
    const output = await this.options.runGit({
      ...command,
      startedAt,
      timeLimitMs: end - startedAt,
      localOnly: true,
      signal: this.signal,
      args: ["--no-replace-objects", ...command.args],
    });
    this.check();
    if (output.cut) throw unsafe();
    return output;
  };

  run: Run = (command) =>
    this.git({ ...command, startedAt: this.options.clock.now(), timeLimitMs: limitMs });

  async wait<T>(work: Promise<T>) {
    this.check();
    let timer: unknown;
    const { clock } = this.options;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = clock.setTimeout(() => reject(expired()), this.deadline - clock.now());
        }),
      ]);
    } finally {
      clock.clearTimeout(timer);
    }
  }
}

function identical(a: Located, b: Located) {
  return (
    a.root === b.root &&
    a.common === b.common &&
    a.gitDir === b.gitDir &&
    a.sessionPath === b.sessionPath &&
    a.folder === b.folder
  );
}

async function moveBranchStamp(budget: Budget, { source, plan }: Saved) {
  const ref = "refs/heads/" + plan.branch;
  try {
    const loose = await stamp(join(source.common, ref));
    if (loose) return loose;
  } catch (error) {
    if (!isSystemError(error) || error.code !== "ENOTDIR") throw error;
  }
  const git = new MoveGit(budget.run, source.root);
  if ((await git.command(["rev-parse", "--show-ref-format"])).toString().trim() !== "reftable")
    return null;
  const entry = await git.command([
    "for-each-ref",
    "--count=1",
    "--format=%(objectname) %(refname) %(symref)",
    ref,
  ]);
  if (!entry.length) return null;
  if (entry.toString() !== `${plan.commit} ${ref} \n`) throw unsafe();
  return "reftable/" + plan.commit;
}

async function repositoryId(source: Located) {
  const ids = await Promise.all([source.gitDir, source.common, source.root].map(fileIdentity));
  if (ids.some((id) => !id)) throw unsafe();
  return ids.join(":");
}

async function unchanged(turn: MoveTurn, budget: Budget, saved: Saved) {
  const git = new MoveGit(budget.run, saved.source.root);
  if (
    !identical(await turn.locate(), saved.source) ||
    (await repositoryId(saved.source)) !== saved.repositoryId
  )
    throw changed();
  const head = await git.head();
  if (head.branch !== saved.head.branch || head.commit !== saved.head.commit) throw changed();
  await git.idle();
}

async function destination(budget: Budget, saved: Saved) {
  const { plan } = saved;
  const record = await linkedRecord(plan);
  if (
    !record ||
    !saved.checkout ||
    (await fileIdentity(plan.folder)) !== saved.checkout ||
    (await realpath(plan.sessionFolder)) !== plan.sessionFolder
  )
    throw unsafe();
  const repo = await budget.options.targets.repository(budget.run, plan.folder);
  if (repo?.root !== plan.folder || repo.gitDir !== record) throw unsafe();
  const git = new MoveGit(budget.run, plan.folder);
  const head = await git.head();
  if (head.commit !== plan.commit || head.branch !== "refs/heads/" + plan.branch) throw unsafe();
  await git.idle();
  return { git, record };
}

async function verify(budget: Budget, saved: Saved) {
  const { git } = await destination(budget, saved);
  const files = new MoveFiles(saved.head.commit, budget.check);
  const result = await inspect(
    git,
    saved.source,
    saved.head.commit,
    budget.options.dataDir,
    files,
    saved.conversions,
  );
  if (!matches(saved.changes, result.changes) || result.untrackedBytes !== saved.untrackedBytes)
    throw unsafe();
}

async function verifySaved(budget: Budget, saved: Saved) {
  const git = new MoveGit(budget.run, saved.source.root);
  const sym = await budget.run({
    cwd: git.cwd,
    args: ["symbolic-ref", "-q", saved.ref],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (sym.code !== 1 || (await git.oid(["rev-parse", "--verify", saved.ref])) !== saved.tip)
    throw unsafe();
  for (const [rev, id] of [
    ["^{tree}", saved.workTree],
    ["^2^{tree}", saved.indexTree],
    ["^1", saved.head.commit],
  ]) {
    if ((await git.oid(["rev-parse", "--verify", saved.tip + rev])) !== id) throw unsafe();
  }
  for (const [tree, field] of [
    [saved.workTree, "work"],
    [saved.indexTree, "index"],
  ] as const) {
    const entries = await git.entries(prefixOf(saved.source), tree);
    if (saved.changes.some((c) => !same(c[field], entries.get(c.path) ?? null))) throw unsafe();
  }
  const ids = new Set<string>();
  for (const c of saved.changes)
    for (const entry of [c.base, c.index, c.work]) if (entry) ids.add(entry.oid);
  const names = [...ids];
  for (let i = 0; i < names.length; i += 5000) {
    const batch = names.slice(i, i + 5000);
    const output = await git.command(
      ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
      undefined,
      Buffer.from(batch.join("\n") + "\n"),
    );
    if (output.toString() !== batch.map((oid) => oid + " blob\n").join("")) throw unsafe();
  }
}

function replacedFolders(saved: Saved, field: "work" | "clean") {
  const folders = new Set<string>();
  for (const change of saved.changes) {
    if (!change[field]) continue;
    for (let i = change.path.indexOf("/"); i >= 0; i = change.path.indexOf("/", i + 1))
      folders.add(change.path.slice(0, i));
  }
  return folders;
}

function publishing(saved: Saved) {
  const changed = saved.changes.filter((c) => !same(c.clean, c.work));
  return [
    ...changed.filter((c) => c.clean).map((c) => ({ path: c.path, from: c.clean, to: null })),
    ...changed.filter((c) => c.work).map((c) => ({ path: c.path, from: null, to: c.work })),
  ];
}

async function rememberFolders(budget: Budget, saved: Saved, field: "work" | "clean") {
  const folders = replacedFolders(saved, field);
  for (const [path] of saved.copies ?? [])
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) folders.add(folder);
  const ids = new Map(saved.folders);
  for (const folder of folders) {
    budget.check();
    const path = join(saved.plan.folder, folder);
    const id = await fileIdentity(path);
    if (!id || (await realpath(path)) !== path || (ids.has(folder) && ids.get(folder) !== id))
      throw unsafe();
    ids.set(folder, id);
  }
  saved.folders = [...ids];
}

async function apply(budget: Budget, saved: Saved) {
  const { git, record } = await destination(budget, saved);
  const folders = replacedFolders(saved, "clean");
  const parents = new Map(saved.folders);
  const files = new MoveFiles(saved.head.commit, budget.check);
  const db = budget.options.db;
  const progress = db.prepare("UPDATE worktree_moves SET applied_files=applied_files+1 WHERE id=?");
  for (const { path, from, to } of publishing(saved)) {
    await checkScratch(saved);
    await files.replace(
      git.cwd,
      path,
      from,
      to,
      to ? join(saved.temp, to.oid) : "",
      !!to,
      folders,
      parents.get(dirname(path)) ?? (dirname(path) === "." ? saved.checkout : undefined),
    );
    progress.run(saved.plan.id);
  }
  await replaceIndex(
    git,
    record,
    saved,
    "index",
    prefixOf(saved.source),
    budget.check,
    join(saved.temp, "destination-index"),
    () => checkScratch(saved),
    (item) => {
      saved.pending = "index";
      saved.indexScratch = item;
      db.prepare("UPDATE worktree_moves SET saved=? WHERE id=?").run(
        JSON.stringify(saved),
        saved.plan.id,
      );
    },
  );
  db.prepare("UPDATE worktree_moves SET applied_index=1 WHERE id=?").run(saved.plan.id);
  delete saved.pending;
}

async function undoFiles(budget: Budget, saved: Saved) {
  const { plan, source } = saved;
  const db = budget.options.db;
  const progress = db
    .prepare("SELECT applied_files,applied_index,rolled_back FROM worktree_moves WHERE id=?")
    .get(plan.id)!;
  const git = new MoveGit(budget.run, plan.folder);
  const files = new MoveFiles(plan.commit, budget.check);
  const folderId = await fileIdentity(plan.folder);
  const checkFolder = async () => {
    if (
      !folderId ||
      (saved.checkout && saved.checkout !== folderId) ||
      (await fileIdentity(plan.folder)) !== folderId ||
      (await realpath(plan.folder)) !== plan.folder ||
      !(await isLinked(plan)) ||
      (saved.checkout && !(await linkedRecord(plan)))
    )
      throw unsafe();
  };
  await checkFolder();
  const head = await git.head();
  if (head.commit !== plan.commit || head.branch !== "refs/heads/" + plan.branch) throw unsafe();
  const adding = !(await linkedRecord(plan));
  const base = await git.entries("", plan.commit);
  const expectedIndex = new Map(base);
  const work = new Map<string, BlobEntry>(base);
  const known = new Map(saved.folders);
  const checkDirectory = async (path: string) => {
    const folder = join(plan.folder, path);
    if (!(await isFolder(folder))) return false;
    if (
      (await realpath(folder)) !== folder ||
      (known.has(path) && (await fileIdentity(folder)) !== known.get(path))
    )
      throw unsafe();
    return true;
  };
  for (const path of known.keys()) await checkDirectory(path);
  const directories = new Set<string>();
  for (const path of base.keys())
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder))
      directories.add(folder);
  for (const [path, entry] of base)
    if (entry.mode === "160000") {
      work.delete(path);
      directories.add(path);
    }
  for (const [path, entry] of saved.conversions) work.set(path, entry);
  const operations = publishing(saved);
  let applied = Number(progress.applied_files);
  const next = operations[applied];
  if (saved.pending === "file" && next) {
    const entry = await files.read(git.cwd, next.path);
    if (same(entry, next.to)) applied++;
    else if (!same(entry, next.from)) throw unsafe();
  }
  for (const { path, to } of operations.slice(0, applied)) {
    if (to) work.set(path, to);
    else work.delete(path);
  }
  const admin = await findRecord(plan);
  if (!admin) throw unsafe();
  const indexFile = join(admin, "index");
  const indexStamp = await stamp(indexFile);
  const index = await git.entries("");
  if ((await stamp(indexFile)) !== indexStamp) throw unsafe();
  const matchesIndex = () =>
    index.size === expectedIndex.size &&
    [...expectedIndex].every(([path, entry]) => same(entry, index.get(path) ?? null));
  const appliedIndex = !!progress.applied_index || (saved.pending === "index" && !matchesIndex());
  if (appliedIndex)
    for (const { path, index } of saved.changes) {
      if (index) expectedIndex.set(path, index);
      else expectedIndex.delete(path);
    }
  if ((!adding || index.size) && !matchesIndex()) throw unsafe();
  const others = await git.records(["ls-files", "--others", "-z"]);
  const copies = new Map(saved.copies);
  if (others.some((path) => !work.has(path) && !copies.has(path))) throw unsafe();
  const paths = [...new Set([...work.keys(), ...copies.keys()])].sort();
  let cleared = Number(progress.rolled_back);
  const removing = paths[cleared];
  if (saved.pending === "rollback" && removing && !(await files.read(git.cwd, removing))) cleared++;
  const removed = new Set(paths.slice(0, cleared));
  const parents = new Map<string, string>();
  for (const [path, copy] of copies) {
    if (removed.has(path)) continue;
    if ((await fileIdentity(join(git.cwd, path))) !== copy) throw unsafe();
    const entry = await files.read(source.root, path);
    if (!entry) throw unsafe();
    work.set(path, entry);
  }
  for (const path of new Set([...index.keys(), ...paths])) {
    if (base.get(path)?.mode === "160000") {
      if (await files.submodule(git.cwd, path)) throw unsafe();
      continue;
    }
    const entry = await files.read(git.cwd, path);
    if (adding && !entry) {
      removed.add(path);
      continue;
    }
    if (!same(entry, removed.has(path) ? null : (work.get(path) ?? null))) throw unsafe();
    if (entry) {
      const parent = await files.folder(git.cwd, path);
      if (!parent) throw unsafe();
      parents.set(path, parent);
    }
  }
  await checkFolder();
  const current = await git.head();
  if (current.commit !== head.commit || current.branch !== head.branch) throw unsafe();
  const headStamp = await stamp(join(admin, "HEAD"));
  const confirm = async () => {
    budget.check();
    if (
      (await fileIdentity(plan.folder)) !== folderId ||
      (await stamp(indexFile)) !== indexStamp ||
      (await stamp(join(admin, "HEAD"))) !== headStamp ||
      (await moveBranchStamp(budget, saved)) !== saved.branchStamp ||
      (await statAt(indexFile + ".lock"))
    )
      throw unsafe();
  };
  saved.pending = "rollback";
  db.prepare(
    "UPDATE worktree_moves SET saved=?, applied_files=?, applied_index=?, rolled_back=? WHERE id=?",
  ).run(JSON.stringify(saved), applied, Number(appliedIndex), cleared, plan.id);
  const advance = db.prepare("UPDATE worktree_moves SET rolled_back=? WHERE id=?");
  for (const [i, path] of paths.entries()) {
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder))
      directories.add(folder);
    if (removed.has(path)) continue;
    await files.replace(
      git.cwd,
      path,
      work.get(path)!,
      null,
      "",
      false,
      false,
      parents.get(path),
      confirm,
    );
    advance.run(i + 1, plan.id);
  }
  for (const path of [...directories].sort((a, b) => b.length - a.length)) {
    if (await checkDirectory(path)) await rmdir(join(plan.folder, path));
  }
  await checkFolder();
  await confirm();
  if ((await git.records(["ls-files", "--others", "-z"])).length) throw unsafe();
  for await (const entry of await opendir(plan.folder)) if (entry.name !== ".git") throw unsafe();
  await checkFolder();
  saved.rollbackIndex = indexStamp;
  db.prepare("UPDATE worktree_moves SET saved=? WHERE id=?").run(JSON.stringify(saved), plan.id);
  await confirm();
  await unlink(join(plan.folder, ".git"));
  await rmdir(plan.folder);
}

export class SessionMoves {
  #options: Options;
  #store: SessionStore;
  constructor(options: Options) {
    this.#options = options;
    this.#store = new SessionStore(options.db);
  }

  async preflight(project: string, signal: AbortSignal, started: number) {
    const budget = new Budget(this.#options, started + readTimeLimitMs, signal);
    const { targets } = this.#options;
    try {
      budget.check();
      const folder = await budget.wait(targets.folder({ project }));
      if (!(await targets.repository(budget.run, folder)))
        throw new MethodError(errorCode.notARepository, notARepositoryMessage);
      await new MoveGit(budget.run, folder).head();
      budget.check();
    } catch (error) {
      if (signal.aborted) throw new MethodError("cancelled", "The request was cancelled.");
      throw safeError(error);
    }
  }

  pending() {
    const { db, sessions } = this.#options;
    const rows = db.prepare("SELECT id,session_id AS session,phase FROM worktree_moves").all() as {
      id: string;
      session: string;
      phase: Phase;
    }[];
    const releases = new Map<string, () => void>();
    for (const row of rows)
      if (row.phase !== "done" && row.phase !== "failed")
        releases.set(row.id, sessions.claimMove(row.session));
    return {
      ids: new Set(rows.map((row) => row.id)),
      recover: async () => {
        for (const row of rows) {
          const record = db
            .prepare(
              "SELECT saved, displacement, index_cleared, cleared, leftovers FROM worktree_moves WHERE id=?",
            )
            .get(row.id)!;
          const saved = JSON.parse(String(record.saved)) as Saved;
          const move: RecordOfMove = {
            ...row,
            saved,
            displacement: record.displacement
              ? displacementSchema.parse(JSON.parse(String(record.displacement)))
              : undefined,
            indexCleared: Number(record.index_cleared),
            cleared: Number(record.cleared),
            leftovers: leftoversSchema.parse(JSON.parse(String(record.leftovers))),
          };
          const start = this.#options.clock.now();
          const budget = new Budget(this.#options, start + limitMs);
          let outcome: string = "ok";
          try {
            await this.#inTurn(budget, saved.project, async (turn) => {
              if (
                !identical(turn.source, saved.source) ||
                (await repositoryId(turn.source)) !== saved.repositoryId
              )
                throw unsafe();
              await this.#discard(row.id, saved.source.gitDir, saved);
              if (row.phase === "applied") {
                await verifySaved(budget, saved);
                await verify(budget, saved);
                await this.#finish(turn, budget, move);
              } else if (row.phase === "saved" || row.phase === "saving")
                await this.#undo(turn, move);
              else await this.#cleanup(move);
            });
          } catch (error) {
            this.#databaseFailure(error);
            outcome = safeError(error).code;
          } finally {
            if (move.phase === "done" || move.phase === "failed") releases.get(move.id)?.();
            if (row.phase === "applied" && move.phase === "done" && saved.afterTurn)
              sessions.resumeQueue(move.session);
            this.#log(row.id, row.session, "Recovery " + outcome, start, move);
          }
        }
      },
    };
  }

  refused(id: string, session: string) {
    this.#log(id, session, errorCode.gitBusy, this.#options.clock.now());
  }

  #log(id: string, session: string, outcome: string, start: number, record?: RecordOfMove) {
    const { clock, db, log } = this.#options;
    log(
      "Worktree move " +
        id +
        " for session " +
        (/^[0-9a-f-]{36}$/.test(session) ? session : "unknown") +
        " ended with " +
        outcome +
        " after " +
        (clock.now() - start) +
        " ms, paths " +
        (record?.saved.changes.length ?? 0) +
        ", left " +
        (record?.leftovers.length ?? 0),
    );
    if (record && db.prepare("SELECT 1 FROM worktree_moves WHERE id=?").get(id))
      log("Kept the recovery ref " + record.saved.ref);
  }

  #databaseFailure(error: unknown) {
    if (sqliteResultCode(error) !== undefined) this.#options.fail(error);
  }

  #inTurn<T>(budget: Budget, project: string, work: (turn: MoveTurn) => Promise<T>) {
    const { sessions, targets, worktrees } = this.#options;
    return worktrees.moveTurn(project, budget.git, budget.deadline, expired, (turn) =>
      sessions.protectSource(
        turn.source.root,
        async (folder) =>
          (await targets.repository(budget.run, folder))?.gitDir === turn.source.gitDir,
        () => work(turn),
      ),
    );
  }

  async move(
    id: string,
    params: Params,
    barrier: Promise<unknown>,
    origin: "manual" | "after-turn",
  ): Promise<ResultOfMove> {
    const { session, branch, hint } = params;
    const { sessions, clock, dataDir, db } = this.#options;
    const start = clock.now();
    const budget = new Budget(this.#options, start + limitMs);
    let record: RecordOfMove | undefined;
    let release: (() => void) | undefined;
    let outcome = "ok";
    try {
      release = sessions.claimMove(session);
      await budget.wait(barrier);
      const owner = sessions.moveOwner(session);
      if (branch && owner.scrub(branch) !== branch)
        throw new MethodError(errorCode.invalidBranch, "Give a different branch name.");
      return await this.#inTurn(budget, owner.project, async (turn) => {
        const { source } = turn;
        const git = new MoveGit(budget.run, source.root);
        await budget.wait(owner.close());
        await git.idle();
        const head = await git.head();
        const identity = await repositoryId(source);
        const files = new MoveFiles(head.commit, budget.check);
        const copies: [string, string][] = [];
        const scratch = await createScratch(source.gitDir, "move");
        const { temp } = scratch;
        try {
          const snapshot = await save(git, source, dataDir, temp, files, head);
          await inventory(scratch, budget.check);
          const made = await turn.create({
            id,
            branch,
            hint: owner.scrub(hint ?? owner.title),
            planned: async (plan, repositoryId) => {
              if (plan.commit !== head.commit || owner.scrub(plan.branch) !== plan.branch)
                throw changed();
              const ref = "refs/whaleshark/moves/" + id;
              const saved: Saved = {
                ...snapshot,
                ...(origin === "after-turn" && { afterTurn: true }),
                repositoryId: identity,
                source,
                project: owner.project,
                plan,
                ref,
                ...scratch,
              };
              inTransaction(db, () => {
                requireDurableWrite(db);
                this.#store.insertWorktree(
                  {
                    ...plan,
                    project: owner.project,
                    session: null,
                    base: { kind: "current" },
                    baseCommit: plan.commit,
                    state: "creating",
                    created: clock.now(),
                    removed: null,
                    lastTurnEnd: null,
                  },
                  repositoryId,
                );
                db.prepare(
                  "INSERT INTO worktree_moves (id, session_id, phase, saved) VALUES (?,?,'saving',?)",
                ).run(id, session, JSON.stringify(saved));
              });
              record = {
                id,
                session,
                phase: "saving",
                saved,
                indexCleared: 0,
                cleared: 0,
                leftovers: [],
              };
              const created = await budget.run({
                cwd: source.root,
                args: ["update-ref", "--no-deref", ref, saved.tip, "0".repeat(head.commit.length)],
                maxStdout: maxSmallOutputBytes,
                overflow: "fail",
              });
              if (created.code !== 0) {
                saved.refRejected = true;
                this.#persist(record);
                throw unsafe();
              }
              this.#phase(record, "saved");
            },
            copied: (path, identity) =>
              copies.push([
                prefixOf(source) + new TextDecoder("utf-8", { fatal: true }).decode(path),
                identity,
              ]),
            madeBranch: async () => {
              if (!record) throw unsafe();
              const branchStamp = await moveBranchStamp(budget, record.saved);
              if (!branchStamp) throw unsafe();
              record.saved.branchStamp = branchStamp;
              this.#persist(record);
              if (db.isTransaction) throw storageFull();
              await checkScratch(record.saved);
            },
          });
          if (!record) throw unsafe();
          const { saved } = record;
          saved.checkout = (await fileIdentity(saved.plan.folder)) ?? undefined;
          saved.copies = copies;
          await rememberFolders(budget, saved, "clean");
          saved.pending = "file";
          this.#persist(record);
          await apply(budget, saved);
          await rememberFolders(budget, saved, "work");
          this.#persist(record);
          await verify(budget, saved);
          await verifySaved(budget, saved);
          try {
            await unchanged(turn, budget, saved);
            const current = await inspect(
              git,
              source,
              head.commit,
              dataDir,
              files,
              saved.conversions,
            );
            if (
              !matches(snapshot.changes, current.changes) ||
              snapshot.untrackedBytes !== current.untrackedBytes
            )
              throw changed();
          } catch (error) {
            if (
              error instanceof MethodError &&
              [errorCode.timedOut, errorCode.gitBusy, errorCode.gitUnavailable].some(
                (code) => code === error.code,
              )
            )
              throw error;
            throw changed();
          }
          budget.check();
          this.#phase(record, "applied");
          if (clock.now() < budget.deadline) {
            try {
              await verifySaved(budget, saved);
              await verify(budget, saved);
            } catch (error) {
              if (clock.now() < budget.deadline) throw error;
            }
          }
          return { ...(await this.#finish(turn, budget, record, temp)), copied: made.copy };
        } catch (error) {
          this.#databaseFailure(error);
          if (record) {
            if (record.phase === "applied") throw pending();
            if (record.phase !== "done") {
              try {
                if (record.phase === "failed") await this.#cleanup(record);
                else await this.#undo(turn, record);
              } catch (rollback) {
                this.#databaseFailure(rollback);
                throw pending();
              }
            }
          }
          throw error;
        } finally {
          if (!record && !scratch.inventory) await inventory(scratch, () => {}).catch(() => {});
          if (!record || record.phase !== "done")
            await this.#discard(id, source.gitDir, record?.saved ?? scratch);
        }
      });
    } catch (error) {
      const reason = safeError(error);
      outcome = reason.code;
      throw reason;
    } finally {
      if (!record || record.phase === "done" || record.phase === "failed") release?.();
      this.#log(id, session, outcome, start, record);
    }
  }

  async #discard(id: string, gitDir: string, scratch: Scratch) {
    try {
      await cleanScratch(gitDir, scratch);
    } catch {
      this.#options.log(
        `Worktree move ${id} left a temporary folder that it could not account for`,
      );
    }
  }

  #persist(record: RecordOfMove) {
    this.#options.db
      .prepare("UPDATE worktree_moves SET saved=? WHERE id=?")
      .run(JSON.stringify(record.saved), record.id);
  }

  #phase(record: RecordOfMove, phase: Phase) {
    const { db } = this.#options;
    inTransaction(db, () => {
      if (phase === "applied" || phase === "done") requireDurableWrite(db);
      if (phase === "done") {
        this.#store.attachWorktree(record.session, record.id);
        if (record.saved.afterTurn) this.#store.delayQueue(record.session);
      }
      if (phase === "failed") this.#store.deleteWorktree(record.id);
      db.prepare("UPDATE worktree_moves SET phase=? WHERE id=?").run(phase, record.id);
    });
    record.phase = phase;
  }

  #cleanupBudget() {
    return new Budget(this.#options, this.#options.clock.now() + cleanUpTimeLimitMs);
  }

  async #undo(turn: MoveTurn, record: RecordOfMove) {
    const { saved } = record;
    const { plan, source } = saved;
    const cleanup = this.#cleanupBudget();
    if ((await repositoryId(source)) !== saved.repositoryId) throw unsafe();
    if (record.phase === "saved") {
      await verifySaved(cleanup, saved);
      const branch = await moveBranchStamp(cleanup, saved);
      if (!saved.branchStamp || branch !== saved.branchStamp) {
        const ref = await cleanup.run({
          cwd: source.root,
          args: ["show-ref", "--verify", "--quiet", "refs/heads/" + plan.branch],
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
        });
        const unrecorded =
          !saved.branchStamp && branch === "reftable/" + plan.commit && ref.code === 0;
        if ((!unrecorded && ref.code !== 1) || (await statAt(plan.folder))) throw unsafe();
      }
      await this.#discard(record.id, source.gitDir, saved);
      if (await statAt(plan.folder)) await undoFiles(cleanup, saved);
      if (branch && saved.branchStamp)
        await turn.undo(plan, cleanup.git, async (admin) => {
          if (
            admin &&
            ((await stamp(join(admin, "index"))) !== (saved.rollbackIndex ?? null) ||
              (await statAt(join(admin, "index.lock"))))
          )
            throw unsafe();
          if (
            (await moveBranchStamp(cleanup, saved)) !== saved.branchStamp ||
            (await statAt(plan.folder))
          )
            throw unsafe();
        });
    } else await this.#discard(record.id, source.gitDir, saved);
    this.#phase(record, "failed");
    await this.#cleanup(record);
  }

  async #cleanup(record: RecordOfMove) {
    if (this.#options.db.isTransaction) return;
    const { ref, tip, source } = record.saved;
    const budget = this.#cleanupBudget();
    const git = new MoveGit(budget.run, source.root);
    try {
      if ((await repositoryId(source)) !== record.saved.repositoryId) throw unsafe();
      const exists = await budget.run({
        cwd: source.root,
        args: ["show-ref", "--verify", "--quiet", ref],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      });
      if (exists.code === 0) {
        const symbolic = await budget.run({
          cwd: git.cwd,
          args: ["symbolic-ref", "-q", ref],
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
        });
        if (record.saved.refRejected || symbolic.code !== 1) throw unsafe();
        await git.command(["update-ref", "--no-deref", "-d", ref, tip]);
      } else if (exists.code !== 1) throw unsafe();
      this.#options.db.prepare("DELETE FROM worktree_moves WHERE id=?").run(record.id);
    } catch (error) {
      this.#databaseFailure(error);
    }
  }

  async #finish(turn: MoveTurn, budget: Budget, record: RecordOfMove, temp?: string) {
    const { sessions, db } = this.#options;
    const { saved, id, session } = record;
    const { head, source, changes, plan } = saved;
    const owner = sessions.moveOwner(session);
    const git = new MoveGit(budget.run, source.root);
    const files = new MoveFiles(head.commit, budget.check);
    const left = new Set(record.leftovers);
    const folders = replacedFolders(saved, "work");
    const prefix = prefixOf(source);
    const ordered = changes
      .map((_, i) => i)
      .sort((i, j) => Number(!!changes[i].clean) - Number(!!changes[j].clean));
    const journal = (item: Displacement | null) => {
      db.prepare("UPDATE worktree_moves SET displacement=? WHERE id=?").run(
        item && JSON.stringify(item),
        id,
      );
      record.displacement = item ?? undefined;
    };
    let scratch: Scratch | undefined;
    try {
      await unchanged(turn, budget, saved);
      if (record.displacement) {
        await files.resume(source.root, record.displacement, changes[ordered[record.cleared]]);
        journal(null);
      }
      if (!temp) {
        scratch = await createScratch(source.gitDir, "clear");
        Object.assign(saved, scratch, { inventory: undefined, indexScratch: undefined });
        this.#persist(record);
        await checkScratch(saved);
        const clean = changes.map((c) => ({ ...c }));
        await checkoutBase(git, head.commit, clean, scratch.temp, files);
        await inventory(scratch, budget.check);
        saved.inventory = scratch.inventory;
        this.#persist(record);
        if (changes.some((c, i) => !same(c.clean, clean[i].clean))) throw unsafe();
      }
      if (!record.indexCleared) {
        const skipped = await replaceIndex(
          git,
          source.gitDir,
          saved,
          "base",
          prefix,
          budget.check,
          join(saved.temp, "source-index"),
          async () => {
            await checkScratch(saved);
            await unchanged(turn, budget, saved);
          },
          (item) => {
            saved.indexScratch = item;
            this.#persist(record);
          },
        );
        changes.forEach((c, i) => {
          if (skipped.has(c.path)) left.add(i);
        });
        db.prepare("UPDATE worktree_moves SET index_cleared=1,leftovers=? WHERE id=?").run(
          JSON.stringify([...left]),
          id,
        );
        record.indexCleared = 1;
      }
      const index = join(source.gitDir, "index");
      const indexStamp = await stamp(index);
      const current = await git.entries(prefix);
      for (const i of ordered.slice(record.cleared)) {
        const c = changes[i];
        if (!same(current.get(c.path) ?? null, c.base)) left.add(i);
      }
      const headFile = join(source.gitDir, "HEAD");
      const headStamp = await stamp(headFile);
      const confirm = async () => {
        budget.check();
        if ((await stamp(headFile)) !== headStamp) throw changed();
        if ((await statAt(index + ".lock")) || (await stamp(index)) !== indexStamp) throw changed();
      };
      const base = join(saved.temp, "base");
      for (let at = record.cleared; at < ordered.length; at++) {
        budget.check();
        const i = ordered[at];
        const { path, work } = changes[i];
        const clean = sourceBase(changes[i]);
        try {
          if (!left.has(i) && !same(await files.read(source.root, path), clean)) {
            await files.replace(
              source.root,
              path,
              work,
              clean,
              join(base, path),
              false,
              folders,
              changes[i].sourceFolder,
              confirm,
              journal,
            );
          }
        } catch (error) {
          if (
            record.displacement ||
            sqliteResultCode(error) !== undefined ||
            (error instanceof MethodError && error.code === errorCode.timedOut)
          )
            throw error;
          left.add(i);
        }
        db.prepare("UPDATE worktree_moves SET cleared=?,leftovers=? WHERE id=?").run(
          at + 1,
          JSON.stringify([...left]),
          id,
        );
        record.cleared = at + 1;
      }
    } catch (error) {
      if (record.displacement || sqliteResultCode(error) !== undefined) throw error;
      for (const i of ordered.slice(record.cleared)) left.add(i);
    } finally {
      if (scratch && !scratch.inventory) {
        await inventory(scratch, () => {}).catch(() => {});
        saved.inventory = scratch.inventory;
      }
      await this.#discard(id, source.gitDir, saved);
    }
    record.leftovers = [...left];
    const finalCheck = this.#cleanupBudget();
    await verifySaved(finalCheck, saved);
    await verify(finalCheck, saved);
    this.#phase(record, "done");
    const result = owner.publish({
      id,
      branch: plan.branch,
      state: "ready",
      folder: plan.folder,
      sessionFolder: plan.sessionFolder,
      repository: plan.repository,
    });
    await this.#cleanup(record);
    return {
      session: result,
      moved: {
        paths: changes.filter((c) => !same(c.index, c.base) || !same(c.work, c.clean)).length,
        untrackedBytes: saved.untrackedBytes,
      },
      left: listedMovePaths([...left].map((i) => changes[i].path.slice(prefix.length))),
      submodules: listedMovePaths(saved.submodules),
    };
  }
}
