import { programs, type Programs } from "../program.ts";
import { localFolder } from "../host-paths.ts";
import { realpath } from "node:fs/promises";
import type { RunGit } from "../git-run.ts";
import type { GitTargets } from "../git-target.ts";
import { outputLines, outsideWorkingTree } from "../git-target.ts";
import type { SessionClock } from "../timeline.ts";
import type { Folder } from "./file-points.ts";

const timeLimitMs = 10_000;

export interface WorkingTreeOptions {
  system?: Programs;
  git: RunGit;
  targets: Pick<GitTargets, "folder">;
  clock: SessionClock;
  trusted: (session: string) => boolean;
}

/**
 * The working tree of Git that a session works in. Null when Git says that it works in none, and
 * undefined when that could not be found out.
 */
export function workingTrees({
  git,
  targets,
  clock,
  trusted,
  system = programs,
}: WorkingTreeOptions) {
  return async (session: string): Promise<Folder | null | undefined> => {
    try {
      const working = localFolder(
        await realpath(localFolder(await targets.folder({ session }), system)),
        system,
      );
      const output = await git({
        cwd: working,
        args: [
          "rev-parse",
          "--path-format=absolute",
          "--show-toplevel",
          "--git-dir",
          "--git-common-dir",
        ],
        startedAt: clock.now(),
        timeLimitMs,
        maxStdout: 64 * 1024,
        overflow: "fail",
        localOnly: true,
      });
      if (output.code !== 0)
        return outsideWorkingTree(output.stderr) === undefined ? undefined : null;
      const [root, gitDir, repository] = outputLines(output.stdout, 3);
      if (!root || !gitDir || !repository) return undefined;
      for (const path of [root, gitDir, repository]) localFolder(path, system);
      return {
        root: await realpath(root),
        gitDir: await realpath(gitDir),
        repository: await realpath(repository),
        working,
        trusted: trusted(session),
      };
    } catch {
      return undefined;
    }
  };
}
