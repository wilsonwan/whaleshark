import { mkdtemp, realpath, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type Result } from "@whaleshark/protocol";
import { sqliteResultCode } from "./database.ts";
import { MoveFiles, changed, same, statAt, unsafe } from "./git-move-files.ts";
import {
  checkoutBase,
  inspect,
  matches,
  MoveGit,
  prefixOf,
  replaceIndex,
  save,
} from "./git-move-trees.ts";
import type { RunGit } from "./git-run.ts";
import { maxSmallOutputBytes, type GitTargets, type Run } from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import { inTransaction, SessionStore } from "./session-store.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { linkedRecord } from "./worktree-presence.ts";
import {
  cleanUpTimeLimitMs,
  isLinked,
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
type Saved = Awaited<ReturnType<typeof save>> & {
  project: string;
  source: Located;
  plan: PlannedWorktree;
  ref: string;
  temp: string;
  tempInode: number;
};
interface RecordOfMove {
  id: string;
  session: string;
  saved: Saved;
  phase: Phase;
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
          ? "The project's folder has no commit yet."
          : error.message.includes("chosen base")
            ? "The chosen base does not have the project's folder."
            : "The session, project or folder was not found.",
      );
    case errorCode.timedOut:
      return expired();
    default:
      return error;
  }
}

function listed(paths: string[]) {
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

async function unchanged(turn: MoveTurn, budget: Budget, saved: Saved) {
  const git = new MoveGit(budget.run, saved.source.root);
  if (!identical(await turn.locate(), saved.source)) throw changed();
  const head = await git.head();
  if (head.branch !== saved.head.branch || head.commit !== saved.head.commit) throw changed();
  await git.idle();
}

async function destination(budget: Budget, saved: Saved) {
  const { plan } = saved;
  const record = await linkedRecord(plan);
  if (!record || (await realpath(plan.sessionFolder)) !== plan.sessionFolder) throw unsafe();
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
  const result = await inspect(git, saved.source, saved.head.commit, budget.options.dataDir, files);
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

async function stamp(file: string) {
  const stat = await statAt(file);
  return stat && [stat.dev, stat.ino, stat.ctimeMs, stat.size, stat.mode].join("/");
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

async function apply(
  budget: Budget,
  saved: Saved,
  temp: string,
  written: Map<string, string | null>,
) {
  const { git, record } = await destination(budget, saved);
  const folders = replacedFolders(saved, "clean");
  const files = new MoveFiles(saved.head.commit, budget.check);
  for (const { path, clean, work } of saved.changes) {
    if (clean && !same(clean, work)) await files.replace(git.cwd, path, clean, null, "", false);
  }
  for (const { path, clean, work } of saved.changes) {
    if (work && !same(clean, work)) {
      await files.replace(git.cwd, path, null, work, join(temp, work.oid), true, folders.has(path));
      written.set(path, await stamp(join(git.cwd, path)));
    }
  }
  await replaceIndex(
    git,
    record,
    saved,
    "index",
    prefixOf(saved.source),
    budget.check,
    join(temp, "destination-index"),
  );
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
              "SELECT saved, index_cleared, cleared, leftovers FROM worktree_moves WHERE id=?",
            )
            .get(row.id)!;
          const saved = JSON.parse(String(record.saved)) as Saved;
          const move: RecordOfMove = {
            ...row,
            saved,
            indexCleared: Number(record.index_cleared),
            cleared: Number(record.cleared),
            leftovers: JSON.parse(String(record.leftovers)),
          };
          const start = this.#options.clock.now();
          const budget = new Budget(this.#options, start + limitMs);
          let outcome: string = "ok";
          try {
            await this.#inTurn(budget, saved.project, async (turn) => {
              if (!identical(turn.source, saved.source)) throw unsafe();
              const temp = await statAt(saved.temp);
              if (temp) {
                if (
                  temp.ino !== saved.tempInode ||
                  !temp.isDirectory() ||
                  !saved.temp.startsWith(join(saved.source.gitDir, "whaleshark-move-")) ||
                  (await realpath(saved.temp)) !== saved.temp
                )
                  throw unsafe();
                const lock = join(saved.source.gitDir, "index.lock");
                const held = await statAt(lock);
                if (held && held.ino === (await statAt(join(saved.temp, "source-index")))?.ino)
                  await unlink(lock);
                await rm(saved.temp, { recursive: true, force: true });
              }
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
            this.#log(row.id, row.session, "Recovery " + outcome, start, move);
          }
        }
      },
    };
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

  async move(id: string, params: Params, barrier: Promise<unknown>): Promise<ResultOfMove> {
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
        const files = new MoveFiles(head.commit, budget.check);
        const written = new Map<string, string | null>();
        const temp = await mkdtemp(join(source.gitDir, "whaleshark-move-"));
        try {
          const snapshot = await save(git, source, dataDir, temp, files, head);
          const made = await turn.create({
            id,
            branch,
            hint: owner.scrub(hint ?? owner.title),
            planned: async (plan) => {
              if (plan.commit !== head.commit || owner.scrub(plan.branch) !== plan.branch)
                throw changed();
              const ref = "refs/whaleshark/moves/" + id;
              const saved: Saved = {
                ...snapshot,
                source,
                project: owner.project,
                plan,
                ref,
                temp,
                tempInode: (await statAt(temp))!.ino,
              };
              inTransaction(db, () => {
                this.#store.insertWorktree({
                  ...plan,
                  project: owner.project,
                  session: null,
                  base: { kind: "current" },
                  baseCommit: plan.commit,
                  state: "creating",
                  created: clock.now(),
                  removed: null,
                  lastTurnEnd: null,
                });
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
              await git.command([
                "update-ref",
                "--no-deref",
                ref,
                saved.tip,
                "0".repeat(head.commit.length),
              ]);
              this.#phase(record, "saved");
            },
            undone: () => {
              if (record) this.#phase(record, "failed");
            },
          });
          if (!record) throw unsafe();
          const { saved } = record;
          await apply(budget, saved, temp, written);
          await verify(budget, saved);
          await verifySaved(budget, saved);
          try {
            await unchanged(turn, budget, saved);
            const current = await inspect(git, source, head.commit, dataDir, files);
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
                else await this.#undo(turn, record, written);
              } catch (rollback) {
                this.#databaseFailure(rollback);
                throw pending();
              }
            }
          }
          throw error;
        } finally {
          await rm(temp, { recursive: true, force: true }).catch(() => {});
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

  #phase(record: RecordOfMove, phase: Phase) {
    const { db } = this.#options;
    inTransaction(db, () => {
      if (phase === "done") this.#store.attachWorktree(record.session, record.id);
      if (phase === "failed") this.#store.deleteWorktree(record.id);
      db.prepare("UPDATE worktree_moves SET phase=? WHERE id=?").run(phase, record.id);
    });
    record.phase = phase;
  }

  #cleanupBudget() {
    return new Budget(this.#options, this.#options.clock.now() + cleanUpTimeLimitMs);
  }

  async #undo(turn: MoveTurn, record: RecordOfMove, written?: Map<string, string | null>) {
    const { saved } = record;
    const { plan, source } = saved;
    const cleanup = this.#cleanupBudget();
    if (record.phase === "saved") {
      await verifySaved(cleanup, saved);
      if (await statAt(plan.folder)) {
        if (!(await isLinked(plan)) || (await realpath(plan.folder)) !== plan.folder)
          throw unsafe();
        const git = new MoveGit(cleanup.run, plan.folder);
        const head = await git.head();
        if (head.commit !== plan.commit || head.branch !== "refs/heads/" + plan.branch)
          throw unsafe();
        const files = new MoveFiles(plan.commit, cleanup.check);
        const found = await inspect(
          git,
          { ...source, sessionPath: "" },
          plan.commit,
          this.#options.dataDir,
          files,
        );
        const ignored = await git.records([
          "ls-files",
          "--others",
          "--ignored",
          "--exclude-standard",
          "-z",
        ]);
        for (const path of ignored) {
          if (
            !path.startsWith(prefixOf(source)) ||
            !same(await files.read(git.cwd, path), await files.read(source.root, path))
          )
            throw unsafe();
        }
        if (found.submodules.length) throw unsafe();
        const adding = !(await linkedRecord(plan));
        const wanted = new Map(saved.changes.map((c) => [c.path, c]));
        for (const change of found.changes) {
          if (adding && !change.work && (!change.index || same(change.index, change.base)))
            continue;
          const c = wanted.get(change.path);
          if (
            !c ||
            (!same(c.index, change.index) && !same(c.base, change.index)) ||
            (change.work &&
              !same(c.work, change.work) &&
              !same(c.clean, change.work) &&
              written?.get(c.path) !== (await stamp(join(plan.folder, c.path))))
          )
            throw unsafe();
        }
      }
      await turn.undo(plan, cleanup.git);
    }
    this.#phase(record, "failed");
    await this.#cleanup(record);
  }

  async #cleanup(record: RecordOfMove) {
    const { ref, tip, source } = record.saved;
    const budget = this.#cleanupBudget();
    const git = new MoveGit(budget.run, source.root);
    try {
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
        if (symbolic.code !== 1) throw unsafe();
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
    let scratch: string | undefined;
    try {
      await unchanged(turn, budget, saved);
      if (!temp) {
        scratch = await mkdtemp(join(source.gitDir, "whaleshark-clear-"));
        const clean = changes.map((c) => ({ ...c }));
        await checkoutBase(git, head.commit, clean, scratch, files);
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
          join(temp ?? scratch!, "source-index"),
          () => unchanged(turn, budget, saved),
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
      const confirm = async () => {
        budget.check();
        if ((await statAt(index + ".lock")) || (await stamp(index)) !== indexStamp) throw changed();
      };
      const base = join(temp ?? scratch!, "base");
      for (let at = record.cleared; at < ordered.length; at++) {
        budget.check();
        const i = ordered[at];
        const { path, work, clean } = changes[i];
        try {
          if (!left.has(i) && !same(await files.read(source.root, path), clean)) {
            await files.replace(
              source.root,
              path,
              work,
              clean,
              join(base, path),
              false,
              folders.has(path),
              changes[i].sourceFolder,
              confirm,
            );
          }
        } catch (error) {
          if (error instanceof MethodError && error.code === errorCode.timedOut) throw error;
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
      if (sqliteResultCode(error) !== undefined) throw error;
      for (const i of ordered.slice(record.cleared)) left.add(i);
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
    record.leftovers = [...left];
    await verify(this.#cleanupBudget(), saved);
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
      left: listed([...left].map((i) => changes[i].path.slice(prefix.length))),
      submodules: listed(saved.submodules),
    };
  }
}
