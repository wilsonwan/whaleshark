import type { MethodName } from "@whaleshark/protocol";

/** The methods that change files or a repository, which a stop of the server would leave half done. */
const changing = [
  "git.commit",
  "git.pull",
  "git.push",
  "git.switchBranch",
  "git.createBranch",
  "git.putOnGitHub",
  "git.startBranch",
  "pullRequests.publish",
  "sessions.delete",
  "sessions.moveToWorktree",
  "sessions.moveToFolder",
  "sessions.continueWithoutFolder",
  "sessions.start",
  "sessions.startComparison",
  "worktrees.cleanCaches",
  "sessions.setupAfterCleanup",
  "worktrees.cleanUp",
  "worktrees.remove",
] as const satisfies readonly MethodName[];

/** Counts the calls of these methods that have not ended. */
export class Underway {
  #calls = 0;

  get busy(): boolean {
    return this.#calls > 0;
  }

  count<T extends object>(handlers: T): T {
    const counted = { ...handlers } as Record<string, unknown>;
    for (const name of changing) {
      const handler = counted[name] as (...args: unknown[]) => unknown;
      counted[name] = async (...args: unknown[]) => {
        this.#calls++;
        try {
          return await handler(...args);
        } finally {
          this.#calls--;
        }
      };
    }
    return counted as T;
  }
}
