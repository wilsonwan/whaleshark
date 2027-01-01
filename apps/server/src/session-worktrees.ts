import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  type ParsedParams,
  type Result,
  type WorktreeSetupStep,
} from "@whaleshark/protocol";
import { branchNaming, type BranchNamingSettings } from "./branch-naming.ts";
import type { Files } from "./files-methods.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import {
  inDurableTransaction,
  inTransaction,
  SessionStore,
  type StoredWorktree,
  type SessionWorktree,
} from "./session-store.ts";
import { scheduled } from "./schedules/delivery.ts";
import { activeSender, type Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import type { WorktreeSetups } from "./worktree-setups.ts";
import type { WorktreeClaim, WorktreePreparations } from "./worktree-preparation.ts";
import type { CreatedWorktree, RemovalOptions, Worktrees } from "./worktrees.ts";

export const maxWorktreeStarts = 4;
export const worktreeStartsBusyMessage =
  "Four worktrees are being made already. Try again when one is ready.";
/** How long a start waits for the branch's name once its worktree is made. */
export const branchNameGraceMs = 10_000;
export const maxKeptFingerprints = 100;
export const fingerprintKeptMs = 10 * 60_000;
export const uncheckedRemovalMessage = "Check the worktree again before removing it";

export interface SessionWorktreesOptions {
  checkAgent?: (params: StartParams) => void;
  db: DatabaseSync;
  sessions: Pick<
    Sessions,
    "reserve" | "start" | "branchName" | "worktreeOf" | "removeWorktree" | "checkWorktrees"
  >;
  worktrees: Pick<
    Worktrees,
    "restore" | "remember" | "create" | "rename" | "rollBack" | "check" | "remove"
  >;
  files: Pick<Files, "forget">;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  settings: () => BranchNamingSettings;
  preparations?: WorktreePreparations;
  moves?: import("./git-move.ts").SessionMoves;
  recovered?: () => void;
  setups?: Pick<WorktreeSetups, "permission" | "start">;
}

interface AskedName {
  name: Promise<string | undefined>;
  cancel: () => void;
}

type StartParams = ParsedParams<"sessions.start"> & {
  comparison?: { id: string; commit: string; position: number };
};
type WantedWorktree = NonNullable<StartParams["worktree"]>;

/** The fingerprints given with the latest 100 checks, each for one session and for 10 minutes. */
export class KeptFingerprints {
  #clock: SessionClock;
  #kept: { fingerprint: string; session: string; at: number }[] = [];

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  keep(fingerprint: string, session: string): void {
    this.#kept.push({ fingerprint, session, at: this.#clock.now() });
    if (this.#kept.length > maxKeptFingerprints) this.#kept.shift();
  }

  /** Fails with `invalid_params` for a fingerprint that is not kept for the session. */
  require(fingerprint: string, session: string): void {
    const now = this.#clock.now();
    const found = this.#kept.some(
      (kept) =>
        kept.fingerprint === fingerprint &&
        kept.session === session &&
        now - kept.at <= fingerprintKeptMs,
    );
    if (!found) throw new MethodError(errorCode.invalidParams, uncheckedRemovalMessage);
  }
}

/**
 * At most 4 starts with a worktree run at once, waiting for their repository's turn included. A
 * removal takes a fingerprint that `worktrees.check` gave for the same session within the last 10
 * minutes, among the latest 100 it gave.
 */
export class SessionWorktrees {
  #options: SessionWorktreesOptions;
  #store: SessionStore;
  #remembering = new Set<Promise<void>>();
  #starting = new Set<string>();
  #rolledBack: Promise<unknown> = Promise.resolve();
  #fingerprints: KeptFingerprints;

  constructor(options: SessionWorktreesOptions) {
    this.#options = options;
    this.#store = new SessionStore(options.db);
    this.#fingerprints = new KeptFingerprints(options.clock);
  }

  /**
   * Starts a session in a new worktree: its record is written `creating` before `worktree add`,
   * and becomes `ready` in the transaction that inserts the session. A failed creation fails with
   * the worktree module's error and leaves no record behind, unless the roll-back failed too. While
   * `recover` rolls back what earlier starts left, the start waits for it.
   */
  async start(
    params: StartParams & { worktree: WantedWorktree },
    owner?: object,
  ): Promise<Result<"sessions.start">> {
    if (this.#starting.size >= maxWorktreeStarts) {
      throw new MethodError(errorCode.gitBusy, worktreeStartsBusyMessage);
    }
    const release = this.#options.sessions.reserve();
    const claim =
      owner && params.worktree.preparation
        ? this.#options.preparations?.claim(
            owner,
            params.project,
            params.worktree.base,
            params.worktree.preparation,
          )
        : undefined;
    const id = claim?.id ?? randomUUID();
    this.#starting.add(id);
    try {
      return await this.#start(params, params.worktree, release, id, claim);
    } finally {
      claim?.finish();
      this.#starting.delete(id);
      release();
    }
  }

  remember(tree: SessionWorktree) {
    const saving = this.#options.worktrees
      .remember(tree, (tip) => {
        if (this.#store.worktree(tree.id)?.branch === tree.branch)
          this.#store.rememberTip(tree.id, tip);
      })
      .catch(() => this.#options.log(`Could not read the branch tip of worktree ${tree.id}.`));
    this.#remembering.add(saving);
    void saving.finally(() => this.#remembering.delete(saving));
  }

  async finish() {
    await Promise.all(this.#remembering);
  }

  async restore(session: string, project: string, tree: SessionWorktree) {
    if (this.#starting.size >= maxWorktreeStarts)
      throw new MethodError(errorCode.gitBusy, worktreeStartsBusyMessage);
    const { id, branch } = tree;
    this.#starting.add(id);
    try {
      await this.#rolledBack;
      const started = this.#options.clock.now();
      const steps: WorktreeSetupStep[] = [];
      const restored = await this.#options.worktrees.restore(
        project,
        tree,
        () => this.#store.worktreeRecovery(id),
        (step) => steps.push(step),
      );
      if (!restored) return;
      this.#options.files.forget(tree.folder);
      this.#store.rememberTip(id, restored.commit);
      return {
        notice: restored.recreated
          ? `Restored the worktree and recreated \`${branch}\` from its last known commit \`${restored.commit.slice(0, 7)}\`.`
          : `Restored the worktree on \`${branch}\`.`,
        setup: () => {
          try {
            this.#options.setups?.start(session, id, project, undefined, started, steps, true);
          } catch {
            this.#options.log(`Could not record setup for worktree ${id}.`);
          }
        },
      };
    } finally {
      this.#starting.delete(id);
    }
  }

  async move(
    params: ParsedParams<"sessions.moveToWorktree">,
    origin: "manual" | "after-turn" = "manual",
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
      return await moves.move(id, params, this.#rolledBack, origin);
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
      this.#options.preparations?.recover(),
      Promise.all(
        [...left.values()].map(async (records) => {
          for (const stored of records) {
            const plan = {
              ...stored,
              commit: stored.baseCommit,
              recoveryProject: stored.project,
              rename: this.#store.pendingRename(stored.id),
            };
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
    this.#fingerprints.keep(check.fingerprint, params.session);
    return check;
  }

  async remove(params: ParsedParams<"worktrees.remove">): Promise<Result<"worktrees.remove">> {
    const { session, fingerprint } = params;
    const { worktree } = this.#options.sessions.worktreeOf(session, "refused");
    this.#fingerprints.require(fingerprint, session);
    const result = await this.removeChecked(session, worktree.id, {
      fingerprint,
      deleteUnpushed: params.deleteUnpushedBranch ?? false,
    });
    if (!result.removed) {
      this.#fingerprints.keep(result.check.fingerprint, session);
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
        this.#options.worktrees.remove(project, current, {
          ...options,
          close,
          remember: (tip) => this.#store.rememberTip(id, tip),
        }),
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
    claim?: WorktreeClaim,
  ): Promise<Result<"sessions.start">> {
    const { db, worktrees, sessions, clock, log } = this.#options;
    await this.#rolledBack;
    this.#options.checkAgent?.(params);
    const source = activeSender(params);
    const permission = this.#options.setups?.permission(source);
    const started = clock.now();
    const steps: WorktreeSetupStep[] = [];
    const naming =
      wanted.branch === undefined && this.#askName(params.agent, params.project, wanted.hint ?? "");
    const creation = worktrees.create({
      claim,
      id,
      check: () => {
        this.#options.checkAgent?.(params);
        return activeSender(params);
      },
      measured: (step) => steps.push(step),
      project: params.project,
      base: wanted.base,
      pinnedCommit: params.comparison?.commit,
      comparison: params.from?.source,
      ...(wanted.branch === undefined ? {} : { branch: wanted.branch }),
      ...(wanted.hint === undefined ? {} : { hint: wanted.hint }),
      planned: (plan, repositoryId) => {
        activeSender(params);
        inDurableTransaction(db, () => {
          this.#store.insertWorktree(
            {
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
            },
            repositoryId,
          );
        });
      },
      undone: () => this.#forget(id),
    });
    let made = await creation.catch((error: unknown) => {
      if (naming) naming.cancel();
      throw error;
    });
    let result: Result<"sessions.start">;
    try {
      if (naming) made = { ...made, branch: await this.#nameBranch(params.project, made, naming) };
      activeSender(params);
      const delivery = scheduled(params);
      if (delivery?.validateFolder) await delivery.validateFolder();
      release();
      result = sessions.start(params, {
        id,
        branch: made.branch,
        state: "ready",
        folder: made.folder,
        sessionFolder: made.sessionFolder,
        repository: made.repository,
      });
    } catch (error) {
      await this.#rollBack(params.project, made);
      if (!(error instanceof MethodError)) this.#options.fail(error);
      throw error;
    }
    const { session } = result;
    log(
      session.data.startedBy == null && session.data.schedule === undefined
        ? `Started session ${session.id} in a new worktree on the branch ${quote(made.branch, 255)}`
        : `Started session ${session.id} in a new worktree`,
    );
    try {
      this.#options.setups?.start(session.id, id, params.project, permission, started, steps);
    } catch {
      log(`Could not record setup for worktree ${id}.`);
    }
    return { session, copied: made.copy };
  }

  #askName(agent: string, project: string, hint: string): AskedName | undefined {
    if (hint.trim() === "") return undefined;
    const { sessions, settings } = this.#options;
    const { instructions, read } = branchNaming(settings());
    const controller = new AbortController();
    const answer = sessions.branchName(agent, project, hint, instructions, controller.signal);
    return {
      name: answer.then((text) => (text === undefined ? undefined : read(text))),
      cancel: () => controller.abort(),
    };
  }

  /** The worktree's branch once it has the asked name, or its own when there is none to use. */
  async #nameBranch(project: string, made: CreatedWorktree, asked: AskedName): Promise<string> {
    const { clock, log, worktrees } = this.#options;
    const madeAt = clock.now();
    const timer = clock.setTimeout(asked.cancel, branchNameGraceMs);
    const name = await asked.name;
    clock.clearTimeout(timer);
    log(
      `Waited ${clock.now() - madeAt} ms for the name of a new worktree's branch, ${name === undefined ? "and none came" : "and it came"}`,
    );
    if (name === undefined) return made.branch;
    try {
      return await worktrees.rename(project, made, name, (branch) =>
        inDurableTransaction(this.#options.db, () => {
          this.#store.setWorktreeBranch(made.id, branch);
        }),
      );
    } catch (error) {
      if (!(error instanceof MethodError) || error.code === errorCode.storageFull) throw error;
      log(`Kept the first name of a new worktree's branch: ${error.code}`);
      return made.branch;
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
}
