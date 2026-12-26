import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxKeptWorktreesListed,
  type KeptWorktrees,
  type ProjectRemoval,
} from "@whaleshark/protocol";
import type { Attachments } from "./attachments/attachments.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import {
  type DeletedProjectRecords,
  deleteProjectRecords,
  isRemovedProject,
  projectSessionIds,
} from "./project-records.ts";
import type { Projects } from "./projects.ts";
import type { Recordings } from "./recordings/recordings.ts";
import type { Schedules } from "./schedules/schedules.ts";
import { inTransaction } from "./session-store.ts";
import type { Screenshots } from "./devices/screenshots.ts";
import type { SessionWorktrees } from "./session-worktrees.ts";
import type { Sessions } from "./sessions.ts";
import type { Terminals } from "./terminals/terminals.ts";
import type { Variables } from "./variables.ts";
import type { WorktreeCheck, Worktrees } from "./worktrees.ts";

export interface ProjectRemovalsOptions {
  removed?: (project: string) => void;
  db: DatabaseSync;
  projects: Pick<Projects, "get" | "forget">;
  sessions: Pick<
    Sessions,
    | "runningIn"
    | "stopProject"
    | "releaseProject"
    | "forgetProject"
    | "worktreeOf"
    | "pages"
    | "builds"
    | "proofs"
  >;
  screenshots: Pick<Screenshots, "removeSessions">;
  recordings: Pick<Recordings, "removeSessions">;
  schedules: Pick<Schedules, "visible">;
  terminals: Pick<Terminals, "list">;
  closeTerminals: (target: { session: string } | { project: string }) => Promise<void>;
  worktrees: Pick<Worktrees, "check">;
  sessionWorktrees: Pick<SessionWorktrees, "removeChecked">;
  variables: Pick<Variables, "remove">;
  /** Lets go of the files kept for sessions in their repositories. It never rejects. */
  forgetFiles: (sessions: readonly string[]) => Promise<void>;
  attachments: Pick<Attachments, "removeFiles">;
  now: () => number;
  log: (line: string) => void;
}

interface Candidate {
  session: string;
  folder: string;
  branch: string;
}

type Verdict = { removable: true; fingerprint: string } | { removable: false; present: boolean };

/** Whether removing the worktree now would lose nothing: no change, no unpushed commit. */
export function losesNothing(check: WorktreeCheck): boolean {
  return (
    check.present &&
    check.changed.count === 0 &&
    check.untracked.count === 0 &&
    check.ignoredChanged.count === 0 &&
    check.unpushed.count === 0 &&
    !check.unpushed.more &&
    check.operation === null &&
    check.locked === null &&
    !check.submodules
  );
}

function keptList(kept: readonly Candidate[]): KeptWorktrees {
  return {
    count: kept.length,
    listed: kept.slice(0, maxKeptWorktreesListed).map(({ folder, branch }) => ({ folder, branch })),
  };
}

/**
 * Removes projects, and says beforehand what a removal would do. A removal of a project runs once
 * at a time: a second request for it waits for the first and gets its result.
 */
export class ProjectRemovals {
  #options: ProjectRemovalsOptions;
  #running = new Map<string, Promise<{ kept: KeptWorktrees }>>();

  constructor(options: ProjectRemovalsOptions) {
    this.#options = options;
  }

  async preview(id: string): Promise<ProjectRemoval> {
    const project = this.#project(id);
    const { db, sessions, schedules, terminals } = this.#options;
    const candidates = this.#worktrees(id);
    const verdicts = await Promise.all(candidates.map((candidate) => this.#check(id, candidate)));
    const ids = projectSessionIds(db, id);
    const kept = candidates.filter((_, index) => {
      const verdict = verdicts[index]!;
      return !verdict.removable && verdict.present;
    });
    const open = ids.reduce(
      (count, session) => count + terminals.list({ session }).length,
      terminals.list({ project: id }).length,
    );
    return {
      sessions: ids.length,
      running: sessions.runningIn(id),
      terminals: open,
      automations: schedules.visible(id).length,
      variables: project.env.length,
      worktrees: verdicts.filter((verdict) => verdict.removable).length,
      kept: keptList(kept),
    };
  }

  remove(id: string, confirmedSessions?: number): Promise<{ kept: KeptWorktrees }> {
    const running = this.#running.get(id);
    if (running) return running;
    if (isRemovedProject(this.#options.db, id)) return Promise.resolve({ kept: keptList([]) });
    this.#project(id);
    const removal = this.#remove(id, confirmedSessions).finally(() => this.#running.delete(id));
    this.#running.set(id, removal);
    return removal;
  }

  async #remove(id: string, confirmedSessions?: number): Promise<{ kept: KeptWorktrees }> {
    const { db, sessions, closeTerminals, log } = this.#options;
    const ids = projectSessionIds(db, id);
    if (confirmedSessions !== undefined && confirmedSessions !== ids.length)
      throw new MethodError(
        errorCode.changed,
        "The counts changed. Review them before you remove the folder.",
      );
    log(`Removing the project ${id} with ${ids.length} sessions`);
    await sessions.stopProject(id, ids);
    try {
      await closeTerminals({ project: id });
      for (const session of ids) await closeTerminals({ session });
      await this.#options.forgetFiles(ids);
      const kept = await this.#removeWorktrees(id);
      const deleted = inTransaction(db, () => deleteProjectRecords(db, id, this.#options.now()));
      sessions.forgetProject(id, deleted);
      this.#options.projects.forget(id);
      this.#options.removed?.(id);
      this.removeFiles(deleted);
      try {
        this.#options.variables.remove(id);
      } catch {
        log(`Cannot remove the secret variables of the project ${id}`);
      }
      log(
        `Removed the project ${id}: ${deleted.sessions.length} sessions, ${kept.length} worktrees kept on disk`,
      );
      return { kept: keptList(kept) };
    } catch (error) {
      sessions.releaseProject(id, ids);
      throw error;
    }
  }

  removeFiles(deleted: DeletedProjectRecords) {
    this.#options.attachments.removeFiles(deleted.attachments);
    this.#options.sessions.pages.removeFiles(deleted.pages);
    this.#options.sessions.builds.removeSessions(deleted.sessions);
    this.#options.sessions.proofs.removeSessions(deleted.sessions);
    this.#options.screenshots.removeSessions(deleted.sessions);
    this.#options.recordings.removeSessions(deleted.sessions);
  }

  async #removeWorktrees(project: string): Promise<Candidate[]> {
    const kept: Candidate[] = [];
    for (const candidate of this.#worktrees(project)) {
      const verdict = await this.#check(project, candidate);
      if (!verdict.removable) {
        if (verdict.present) kept.push(candidate);
        continue;
      }
      const { worktree } = this.#options.sessions.worktreeOf(candidate.session, "refused");
      const result = await this.#options.sessionWorktrees
        .removeChecked(candidate.session, worktree.id, {
          fingerprint: verdict.fingerprint,
          deleteUnpushed: false,
        })
        .catch((error: unknown) => {
          this.#options.log(
            `Kept the worktree of session ${candidate.session}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return { removed: false as const };
        });
      if (!result.removed) kept.push(candidate);
    }
    return kept;
  }

  async #check(project: string, candidate: Candidate): Promise<Verdict> {
    try {
      const { worktree } = this.#options.sessions.worktreeOf(candidate.session, "refused");
      const check = await this.#options.worktrees.check(project, worktree);
      return losesNothing(check)
        ? { removable: true, fingerprint: check.fingerprint }
        : { removable: false, present: check.present };
    } catch {
      return { removable: false, present: true };
    }
  }

  #worktrees(project: string): Candidate[] {
    return this.#options.db
      .prepare(
        `SELECT coalesce(session_id, id) AS session_id, folder, branch FROM worktrees
        WHERE project_id = ? AND state IN ('ready', 'missing')
        ORDER BY created, id`,
      )
      .all(project)
      .map((row) => ({
        session: String(row.session_id),
        folder: String(row.folder),
        branch: String(row.branch),
      }));
  }

  #project(id: string) {
    const project = this.#options.projects.get(id);
    if (!project)
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    return project;
  }
}
