import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export const presenceLimitMs = 2000;

/**
 * A file the server writes into Git's record of a worktree it makes, holding the id of its own
 * record. Git removes it with its record, so a worktree made later at the same path has none.
 */
export const markFile = "whaleshark";

const maxLinkFileBytes = 8192;
const maxMarkBytes = 256;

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

export interface MadeWorktree {
  /** The id the worktree was marked with when it was made. */
  id: string;
  folder: string;
  repository: string;
}

function linkTarget(folder: string, link: string) {
  const named = /^gitdir: (.+)\n?$/.exec(link)?.[1];
  return named && resolve(folder, named);
}

/**
 * The folder Git keeps its record of a worktree in, when the worktree at `folder` is a linked
 * worktree of `repository` marked with `id`, and the record names `folder` in turn; otherwise null,
 * also when it cannot be read unless checking for removal.
 * With a previous repository, checks its old link against the
 * record in the new repository before repairing the link.
 */
export async function linkedRecord(
  worktree: MadeWorktree,
  files: PresenceFiles = systemPresenceFiles,
  purpose: "presence" | "removal" = "presence",
  previousRepository?: string,
): Promise<string | null> {
  try {
    if (!(await files.isFolder(worktree.folder))) return null;
    const path = join(worktree.folder, ".git");
    if (purpose === "removal" && (await files.isFolder(path))) return null;
    const link = await files.readStart(path, maxLinkFileBytes);
    const target = linkTarget(worktree.folder, link.toString("utf8"));
    if (!target) return null;
    const record = await files.realPath(
      previousRepository && dirname(target) === join(previousRepository, "worktrees")
        ? join(worktree.repository, "worktrees", basename(target))
        : target,
    );
    if (dirname(record) !== join(worktree.repository, "worktrees")) return null;
    const back = await files.readStart(join(record, "gitdir"), maxLinkFileBytes);
    if (resolve(record, back.toString("utf8").trim()) !== join(worktree.folder, ".git")) {
      return null;
    }
    const mark = await files.readStart(join(record, markFile), maxMarkBytes);
    return mark.toString("utf8") === worktree.id ? record : null;
  } catch (error) {
    if (isSystemError(error) && (purpose === "presence" || error.code === "ENOENT")) return null;
    throw error;
  }
}

export async function repairRecord(worktree: MadeWorktree, previousRepository: string) {
  if (await linkedRecord(worktree)) return true;
  const record = await linkedRecord(worktree, systemPresenceFiles, "presence", previousRepository);
  if (!record) return false;
  try {
    const link = await open(
      join(worktree.folder, ".git"),
      constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await link.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size >= maxLinkFileBytes) return false;
      const target = linkTarget(worktree.folder, await link.readFile("utf8"));
      if (target !== join(previousRepository, "worktrees", basename(record))) return false;
      const bytes = Buffer.from(`gitdir: ${record}\n`);
      await link.write(bytes, 0, bytes.length, 0);
      await link.truncate(bytes.length);
    } finally {
      await link.close();
    }
    return (await linkedRecord(worktree)) !== null;
  } catch (error) {
    if (isSystemError(error)) return false;
    throw error;
  }
}

export interface PresenceOptions {
  clock: SessionClock;
  log: (line: string) => void;
  files?: PresenceFiles;
}

/**
 * Whether a worktree's folder is still the linked worktree the server made, by the file system
 * alone, as `linkedRecord` reads it, and its session folder is a folder reached through no link. A
 * check that takes longer than 2 seconds counts the worktree
 * as present, and is logged.
 */
export class WorktreePresence {
  #options: PresenceOptions;
  #files: PresenceFiles;

  constructor(options: PresenceOptions) {
    this.#options = options;
    this.#files = options.files ?? systemPresenceFiles;
  }

  async present(worktree: MadeWorktree & { sessionFolder: string }): Promise<boolean> {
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
        `The check of the worktree ${worktree.id} took more than ${presenceLimitMs / 1000} seconds, so it counts as present`,
      );
      return true;
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async #probe(worktree: MadeWorktree & { sessionFolder: string }): Promise<boolean> {
    if ((await linkedRecord(worktree, this.#files)) === null) return false;
    const { sessionFolder } = worktree;
    try {
      return (
        (await this.#files.realPath(sessionFolder)) === sessionFolder &&
        (await this.#files.isFolder(sessionFolder))
      );
    } catch (error) {
      if (isSystemError(error)) return false;
      throw error;
    }
  }
}
