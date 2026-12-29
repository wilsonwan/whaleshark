import { lstat } from "node:fs/promises";
import type { Result } from "@whaleshark/protocol";
import { blocker, safeMessage, type CleanupChecks } from "./cleanup-check.ts";
import { CleanupWindow } from "./cleanup-window.ts";
import { isSystemError, osReason } from "./exit.ts";
import { MethodError } from "./method-error.ts";
import type { SessionStore, StoredWorktree } from "./session-store.ts";
import type { Sessions } from "./sessions.ts";
import { KeptFingerprints, type SessionWorktrees } from "./session-worktrees.ts";
import type { SessionClock } from "./timeline.ts";
import { linkedRecord, systemPresenceFiles } from "./worktree-presence.ts";
import { removeTimeLimitMs, type Worktrees } from "./worktrees.ts";

export const deletionCheckLimitMs = 15_000;
export const uncheckedInTimeMessage = "The worktree could not be checked in time.";

type Offer = NonNullable<Result<"sessions.privateFiles">["worktree"]>;
type Kept = NonNullable<Result<"sessions.delete">["keptWorktree"]>;

const uncheckedMessage = "The worktree could not be checked.";
const notRemovedMessage = "The worktree could not be removed.";
const changedMessage = "The worktree changed after it was checked.";
const lateRemovalMessage = "The worktree could not be removed in time.";
const filesLeftMessage = "Some of its files could not be deleted.";

interface Options {
  clock: SessionClock;
  sessions: Pick<Sessions, "worktreeUse">;
  store: Pick<SessionStore, "worktree">;
  sessionWorktrees: Pick<SessionWorktrees, "removeChecked">;
  worktrees: Pick<Worktrees, "check">;
  checks: Pick<CleanupChecks, "inspect">;
  log: (line: string) => void;
}

async function somethingAt(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return !isSystemError(error) || (error.code !== "ENOENT" && error.code !== "ENOTDIR");
  }
}

const candidate = (record: StoredWorktree, session: string) => ({
  ...record,
  session,
  lastUsed: 0,
});

/** What becomes of the worktree of a session that a person deletes. */
export class WorktreeDeletion {
  #options: Options;
  #offered: KeptFingerprints;
  #stop = new AbortController();
  #removing = new Set<Promise<unknown>>();

  constructor(options: Options) {
    this.#options = options;
    this.#offered = new KeptFingerprints(options.clock);
  }

  /** Never fails because of the worktree: a failed check says that the worktree stays. */
  async offer(session: string): Promise<Offer | undefined> {
    const use = this.#options.sessions.worktreeUse(session);
    const record = use && this.#options.store.worktree(use.worktree.id);
    if (!record) return undefined;
    const { folder, branch } = record;
    if (use.shared) return { folder, branch, state: "shared" };
    const window = new CleanupWindow(this.#options.clock, deletionCheckLimitMs, this.#stop.signal);
    try {
      return { folder, branch, ...(await this.#check(record, session, window)) };
    } catch (error) {
      const message = window.expired
        ? uncheckedInTimeMessage
        : this.#reason(error, uncheckedMessage);
      return { folder, branch, state: "kept", message };
    } finally {
      window.close();
    }
  }

  async #check(
    record: StoredWorktree,
    session: string,
    window: CleanupWindow,
  ): Promise<Omit<Offer, "folder" | "branch">> {
    const { worktrees, checks } = this.#options;
    if (!(await window.read(linkedRecord(record, systemPresenceFiles, "removal"))))
      return { state: "missing" };
    const check = await window.read(worktrees.check(record.project, record, window));
    const files = check.changed.count + check.untracked.count + check.ignoredChanged.count;
    const commits = check.unpushed.count;
    if (files > 0) return { state: "changes", files, commits };
    const skip = await window.read(checks.inspect(candidate(record, session), check, window));
    if (skip) return { state: "kept", message: safeMessage(skip.message) };
    if (!check.present) return { state: "missing" };
    this.#offered.keep(check.fingerprint, session);
    return { state: "removable", commits, fingerprint: check.fingerprint };
  }

  /**
   * Fails unless `offer` gave the fingerprint for the session. The returned function removes the
   * worktree once the session is deleted, and says what is still there. It never fails.
   */
  accept(session: string, fingerprint: string): () => Promise<Kept | undefined> {
    this.#offered.require(fingerprint, session);
    const { sessions, store } = this.#options;
    const use = sessions.worktreeUse(session);
    const record = use && store.worktree(use.worktree.id);
    return async () => {
      if (!record) return undefined;
      const removal = this.#remove(record, fingerprint);
      this.#removing.add(removal);
      try {
        const message = await removal;
        if (!(await somethingAt(record.folder))) return undefined;
        this.#options.log(`The worktree ${record.id} of a deleted session stays`);
        return { folder: record.folder, message };
      } finally {
        this.#removing.delete(removal);
      }
    };
  }

  async close() {
    this.#stop.abort();
    await Promise.all(this.#removing);
  }

  /** Gives why the worktree stays, if it does. */
  async #remove(record: StoredWorktree, fingerprint: string): Promise<string> {
    const { clock, sessionWorktrees, checks } = this.#options;
    const window = new CleanupWindow(clock, removeTimeLimitMs, this.#stop.signal);
    let reason: string | undefined;
    try {
      const result = await sessionWorktrees.removeChecked(record.id, record.id, {
        fingerprint,
        deleteUnpushed: false,
        cleanup: {
          window,
          started: () => {},
          ready: () => !window.expired,
          confirm: async (check) => {
            const row = candidate(record, record.id);
            const skip = await window.read(checks.inspect(row, check, window));
            reason = skip?.message;
            return skip === undefined;
          },
        },
      });
      if (result.removed) return filesLeftMessage;
      return safeMessage(reason ?? blocker(result.check)?.message ?? changedMessage);
    } catch (error) {
      return window.expired ? lateRemovalMessage : this.#reason(error, notRemovedMessage);
    } finally {
      window.close();
    }
  }

  #reason(error: unknown, fallback: string) {
    if (error instanceof MethodError) return safeMessage(error.message) || fallback;
    this.#options.log(`A worktree of a session to delete stays: ${osReason(error)}`);
    return fallback;
  }
}
