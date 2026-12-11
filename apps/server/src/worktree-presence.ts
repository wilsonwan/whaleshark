import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

/** How long a presence check may take before the worktree counts as present. */
export const presenceLimitMs = 2000;

const maxLinkFileBytes = 8192;

export function worktreeMissing(folder: string): MethodError {
  return new MethodError(
    errorCode.worktreeMissing,
    `This session's worktree is gone: ${Array.from(folder).slice(0, 200).join("")}. Remove it to clear Git's record of it, or start a new session`,
  );
}

export function worktreeRemoved(): MethodError {
  return new MethodError(
    errorCode.worktreeRemoved,
    "This session's worktree was removed. Start a new session to keep working",
  );
}

/** The file system calls of a presence check. A test gives slow or failing ones. */
export interface PresenceFiles {
  isFolder(path: string): Promise<boolean>;
  /** The start of a file, read without following a link; it rejects for a link. */
  readStart(path: string, max: number): Promise<Buffer>;
  realPath(path: string): Promise<string>;
}

export const systemPresenceFiles: PresenceFiles = {
  isFolder: async (path) => (await lstat(path)).isDirectory(),
  async readStart(path, max) {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const buffer = Buffer.alloc(max);
      const { bytesRead } = await handle.read(buffer, 0, max, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
  realPath: (path) => realpath(path),
};

export interface PresenceOptions {
  clock: SessionClock;
  log: (line: string) => void;
  files?: PresenceFiles;
}

/**
 * Whether a worktree's folder is still a linked worktree of its repository, by the file system
 * alone: the folder is a folder, its `.git` file names an administrative folder, and that folder
 * is in the repository's `worktrees` folder. A check that takes longer than 2 seconds counts the
 * worktree as present, and is logged.
 */
export class WorktreePresence {
  #options: PresenceOptions;
  #files: PresenceFiles;

  constructor(options: PresenceOptions) {
    this.#options = options;
    this.#files = options.files ?? systemPresenceFiles;
  }

  async present(worktree: { folder: string; repository: string }): Promise<boolean> {
    const { clock, log } = this.#options;
    let timer: unknown;
    const late = new Promise<"late">((settle) => {
      timer = clock.setTimeout(() => settle("late"), presenceLimitMs);
    });
    const probe = this.#probe(worktree);
    try {
      const outcome = await Promise.race([probe, late]);
      if (outcome !== "late") return outcome;
      probe.catch(() => {});
      log(
        `The check of the worktree ${quote(worktree.folder, 200)} took more than ${presenceLimitMs / 1000} seconds, so it counts as present`,
      );
      return true;
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async #probe(worktree: { folder: string; repository: string }): Promise<boolean> {
    try {
      if (!(await this.#files.isFolder(worktree.folder))) return false;
      const link = await this.#files.readStart(join(worktree.folder, ".git"), maxLinkFileBytes);
      const admin = /^gitdir: (.+)\n?$/.exec(link.toString("utf8"))?.[1];
      if (admin === undefined) return false;
      const real = await this.#files.realPath(resolve(worktree.folder, admin));
      return dirname(real) === join(worktree.repository, "worktrees");
    } catch (error) {
      if (isSystemError(error)) return false;
      throw error;
    }
  }
}
