import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type Result } from "@whaleshark/protocol";
import type { Files } from "./files-methods.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import { inTransaction, SessionStore, type StoredWorktree } from "./session-store.ts";
import { scheduled } from "./schedules/delivery.ts";
import { activeSender, type Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import type { RemovalOptions, Worktrees } from "./worktrees.ts";

export const maxWorktreeStarts = 4;
export const worktreeStartsBusyMessage =
  "Four worktrees are being made already. Try again when one is ready.";
export const maxKeptFingerprints = 100;
export const fingerprintKeptMs = 10 * 60_000;
export const uncheckedRemovalMessage = "Check the worktree again before removing it";

export interface SessionWorktreesOptions {
  db: DatabaseSync;
  sessions: Pick<
    Sessions,
    "reserve" | "start" | "worktreeOf" | "removeWorktree" | "checkWorktrees"
  >;
  worktrees: Pick<Worktrees, "create" | "rollBack" | "check" | "remove">;
  files: Pick<Files, "forget">;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  moves?: import("./git-move.ts").SessionMoves;
  recovered?: () => void;
}

type StartParams = ParsedParams<"sessions.start">;
type WantedWorktree = NonNullable<StartParams["worktree"]>;

/**
 * At most 4 starts with a worktree run at once, waiting for their repository's turn included. A
 * removal takes a fingerprint that `worktrees.check` gave for the same session within the last 10
 * minutes, among the latest 100 it gave.
 */
export class SessionWorktrees {
  #options: SessionWorktreesOptions;
  #store: SessionStore;
  #starting = new Set<string>();
  #rolledBack: Promise<unknown> = Promise.resolve();
  #fingerprints: { fingerprint: string; session: string; at: number }[] = [];

  constructor(options: SessionWorktreesOptions) {
    this.#options = options;
    this.#store = new SessionStore(options.db);
  }

  /**
   * Starts a session in a new worktree: its record is written `creating` before `worktree add`,
   * and becomes `ready` in the transaction that inserts the session. A failed creation fails with
   * the worktree module's error and leaves no record behind, unless the roll-back failed too. While
   * `recover` rolls back what earlier starts left, the start waits for it.
   */
  async start(
    params: StartParams & { worktree: WantedWorktree },
  ): Promise<Result<"sessions.start">> {
    if (this.#starting.size >= maxWorktreeStarts) {
      throw new MethodError(errorCode.gitBusy, worktreeStartsBusyMessage);
    }
    const release = this.#options.sessions.reserve();
    const id = randomUUID();
    this.#starting.add(id);
    try {
      return await this.#start(params, params.worktree, release, id);
    } finally {
      this.#starting.delete(id);
      release();
    }
  }

  async move(
    params: ParsedParams<"sessions.moveToWorktree">,
  ): Promise<Result<"sessions.moveToWorktree">> {
    const { moves } = this.#options;
    if (!moves) throw new Error("Moves are unavailable");
    const id = randomUUID();
    if (this.#starting.size >= maxWorktreeStarts) {
      moves.refused(id, params.session);
      throw new MethodError(errorCode.gitBusy, worktreeStartsBusyMessage);
    }
    this.#starting.add(id);
    try {
      return await moves.move(id, params, this.#rolledBack);
    } finally {
      this.#starting.delete(id);
    }
  }

  async recover(): Promise<void> {
    const moves = this.#options.moves?.pending();
    const left = new Map<string, StoredWorktree[]>();
    for (const stored of this.#store.worktreesIn(["creating"])) {
      if (moves?.ids.has(stored.id)) continue;
      left.set(stored.repository, [...(left.get(stored.repository) ?? []), stored]);
    }
    this.#rolledBack = Promise.all([
      moves?.recover(),
      Promise.all(
        [...left.values()].map(async (records) => {
          for (const stored of records) {
            const plan = { ...stored, commit: stored.baseCommit };
            if (await this.#rollBack(stored.project, plan)) {
              this.#options.log(
                `Rolled back the worktree ${stored.id} that a start left unfinished`,
              );
            }
          }
        }),
      ),
    ]);
    await this.#rolledBack;
    await this.#options.sessions.checkWorktrees();
    this.#options.recovered?.();
  }

  details(params: ParsedParams<"sessions.worktree">): Result<"sessions.worktree"> {
    const { worktree } = this.#options.sessions.worktreeOf(params.session, "allowed");
    const stored = this.#store.worktree(worktree.id);
    if (stored === undefined) throw new Error(`The worktree ${worktree.id} has no record`);
    return {
      folder: worktree.folder,
      sessionFolder: worktree.sessionFolder,
      branch: worktree.branch,
      base: { given: stored.base, commit: stored.baseCommit },
      state: worktree.state,
      created: stored.created,
    };
  }

  async check(params: ParsedParams<"worktrees.check">): Promise<Result<"worktrees.check">> {
    const { project, worktree } = this.#options.sessions.worktreeOf(params.session, "refused");
    const check = await this.#options.worktrees.check(project, worktree);
    this.#keep(check.fingerprint, params.session);
    return check;
  }

  async remove(params: ParsedParams<"worktrees.remove">): Promise<Result<"worktrees.remove">> {
    const { session, fingerprint } = params;
    const { worktree } = this.#options.sessions.worktreeOf(session, "refused");
    const now = this.#options.clock.now();
    const checked = this.#fingerprints.some(
      (kept) =>
        kept.fingerprint === fingerprint &&
        kept.session === session &&
        now - kept.at <= fingerprintKeptMs,
    );
    if (!checked) throw new MethodError(errorCode.invalidParams, uncheckedRemovalMessage);
    const result = await this.removeChecked(session, worktree.id, {
      fingerprint,
      deleteUnpushed: params.deleteUnpushedBranch ?? false,
    });
    if (!result.removed) {
      this.#keep(result.check.fingerprint, session);
      return { removed: false, check: result.check };
    }
    return { removed: true, ...(result.folderLeft && { folderLeft: true }) };
  }

  starting(id: string) {
    return this.#starting.has(id);
  }

  async removeChecked(session: string, id: string, options: Omit<RemovalOptions, "close">) {
    const { worktree } = this.#options.sessions.worktreeOf(session, "refused");
    if (worktree.id !== id) throw new MethodError(errorCode.notFound, "The worktree changed.");
    const result = await this.#options.sessions.removeWorktree(
      session,
      (project, current, close) =>
        this.#options.worktrees.remove(project, current, { ...options, close }),
      options.cleanup ? "preserve" : "close",
    );
    if (result.removed) this.#options.files.forget(worktree.folder);
    return result;
  }

  async #start(
    params: StartParams,
    wanted: WantedWorktree,
    release: () => void,
    id: string,
  ): Promise<Result<"sessions.start">> {
    const { db, worktrees, sessions, clock, log } = this.#options;
    await this.#rolledBack;
    activeSender(params);
    const made = await worktrees.create({
      id,
      check: () => activeSender(params),
      project: params.project,
      base: wanted.base,
      ...(wanted.branch === undefined ? {} : { branch: wanted.branch }),
      ...(wanted.hint === undefined ? {} : { hint: wanted.hint }),
      planned: (plan) => {
        activeSender(params);
        inTransaction(db, () =>
          this.#store.insertWorktree({
            id,
            project: params.project,
            session: null,
            repository: plan.repository,
            folder: plan.folder,
            sessionFolder: plan.sessionFolder,
            branch: plan.branch,
            base: wanted.base,
            baseCommit: plan.commit,
            state: "creating",
            created: clock.now(),
            removed: null,
            lastTurnEnd: null,
          }),
        );
      },
      undone: () => this.#forget(id),
    });
    try {
      const delivery = scheduled(params);
      if (delivery?.validateFolder) await delivery.validateFolder();
      release();
      const { session } = sessions.start(params, {
        id,
        branch: made.branch,
        state: "ready",
        folder: made.folder,
        sessionFolder: made.sessionFolder,
        repository: made.repository,
      });
      log(
        session.data.startedBy == null && session.data.schedule === undefined
          ? `Started session ${session.id} in a new worktree on the branch ${quote(made.branch, 255)}`
          : `Started session ${session.id} in a new worktree`,
      );
      return { session, copied: made.copy };
    } catch (error) {
      await this.#rollBack(params.project, made);
      if (!(error instanceof MethodError)) this.#options.fail(error);
      throw error;
    }
  }

  async #rollBack(project: string, plan: Parameters<Worktrees["rollBack"]>[1]): Promise<boolean> {
    try {
      await this.#options.worktrees.rollBack(project, plan);
    } catch (error) {
      this.#options.log(
        `Could not roll back the worktree ${plan.id}, so it is tried again at the next start: ${error instanceof MethodError ? error.code : errorCode.internal}`,
      );
      return false;
    }
    return this.#forget(plan.id);
  }

  #forget(id: string): boolean {
    try {
      inTransaction(this.#options.db, () => this.#store.deleteWorktree(id));
      return true;
    } catch (error) {
      this.#options.fail(error);
      return false;
    }
  }

  #keep(fingerprint: string, session: string): void {
    this.#fingerprints.push({ fingerprint, session, at: this.#options.clock.now() });
    if (this.#fingerprints.length > maxKeptFingerprints) this.#fingerprints.shift();
  }
}
