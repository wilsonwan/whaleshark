import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type Result } from "@whaleshark/protocol";
import type { Files } from "./files-methods.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import { inTransaction, SessionStore } from "./session-store.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import type { CreatedWorktree, PlannedWorktree, Worktrees } from "./worktrees.ts";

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
  /** Escalates a database error, as the server does every one. */
  fail: (error: unknown) => void;
}

type StartParams = ParsedParams<"sessions.start">;
type WantedWorktree = NonNullable<StartParams["worktree"]>;

/**
 * Sessions in worktrees of their own: a start in a new worktree, the roll-back at start-up of the
 * worktrees a crash left `creating`, and the check and removal of a session's worktree. At most 4
 * starts with a worktree run at once, waiting for their repository's turn included, and each holds
 * a place under the limit on sessions until its session is inserted. A removal takes a fingerprint
 * that `worktrees.check` gave for the same session within the last 10 minutes, among the latest 100
 * it gave.
 */
export class SessionWorktrees {
  #options: SessionWorktreesOptions;
  #store: SessionStore;
  #starts = 0;
  #fingerprints: { fingerprint: string; session: string; at: number }[] = [];

  constructor(options: SessionWorktreesOptions) {
    this.#options = options;
    this.#store = new SessionStore(options.db);
  }

  /**
   * Starts a session in a new worktree: its record is written `creating` before `worktree add`,
   * and becomes `ready` in the transaction that inserts the session. A failed creation fails with
   * the worktree module's error and leaves no record behind, unless the roll-back failed too.
   */
  async start(
    params: StartParams & { worktree: WantedWorktree },
  ): Promise<Result<"sessions.start">> {
    if (this.#starts >= maxWorktreeStarts) {
      throw new MethodError(errorCode.gitBusy, worktreeStartsBusyMessage);
    }
    const release = this.#options.sessions.reserve();
    this.#starts++;
    try {
      return await this.#start(params, params.worktree, release);
    } finally {
      this.#starts--;
      release();
    }
  }

  /**
   * Rolls back every worktree a start left `creating`, then checks the worktree of every session
   * whose worktree is `ready` or `missing`.
   */
  async recover(): Promise<void> {
    for (const stored of this.#store.worktreesIn(["creating"])) {
      const plan = { ...stored, commit: stored.baseCommit };
      if (await this.#rollBack(stored.id, stored.project, plan)) {
        this.#options.log(
          `Rolled back the worktree ${quote(stored.folder, 200)} that a start left unfinished`,
        );
      }
    }
    await this.#options.sessions.checkWorktrees();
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
    const result = await this.#options.sessions.removeWorktree(session, (project, current) =>
      this.#options.worktrees.remove(project, current, {
        fingerprint,
        deleteUnpushed: params.deleteUnpushedBranch ?? false,
      }),
    );
    if (!result.removed) {
      this.#keep(result.check.fingerprint, session);
      return { removed: false, check: result.check };
    }
    this.#options.files.forget(worktree.folder);
    return { removed: true };
  }

  async #start(
    params: StartParams,
    wanted: WantedWorktree,
    release: () => void,
  ): Promise<Result<"sessions.start">> {
    const { db, worktrees, sessions, clock, log } = this.#options;
    const id = randomUUID();
    const written: { plan?: PlannedWorktree } = {};
    let made: CreatedWorktree;
    try {
      made = await worktrees.create({
        project: params.project,
        base: wanted.base,
        ...(wanted.branch === undefined ? {} : { branch: wanted.branch }),
        ...(wanted.hint === undefined ? {} : { hint: wanted.hint }),
        planned: (plan) => {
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
            }),
          );
          written.plan = plan;
        },
      });
    } catch (error) {
      if (written.plan !== undefined) await this.#rollBack(id, params.project, written.plan);
      throw error;
    }
    try {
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
        `Started session ${session.id} in a new worktree on the branch ${quote(made.branch, 255)}`,
      );
      return { session, copied: made.copy };
    } catch (error) {
      await this.#rollBack(id, params.project, made);
      if (!(error instanceof MethodError)) this.#options.fail(error);
      throw error;
    }
  }

  /**
   * Rolls back a worktree and deletes its record, or leaves the record `creating` for the next
   * start-up when the roll-back fails. It reports whether the record went.
   */
  async #rollBack(
    id: string,
    project: string,
    plan: Pick<PlannedWorktree, "folder" | "branch" | "repository" | "commit">,
  ): Promise<boolean> {
    try {
      await this.#options.worktrees.rollBack(project, plan);
    } catch (error) {
      this.#options.log(
        `Could not roll back the worktree ${quote(plan.folder, 200)}, so it is tried again at the next start: ${error instanceof MethodError ? error.code : errorCode.internal}`,
      );
      return false;
    }
    try {
      inTransaction(this.#options.db, () => this.#store.deleteWorktree(id));
    } catch (error) {
      this.#options.fail(error);
      return false;
    }
    return true;
  }

  #keep(fingerprint: string, session: string): void {
    this.#fingerprints.push({ fingerprint, session, at: this.#options.clock.now() });
    if (this.#fingerprints.length > maxKeptFingerprints) this.#fingerprints.shift();
  }
}
