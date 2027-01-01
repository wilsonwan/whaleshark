import { lstat, realpath } from "node:fs/promises";
import { programs, type Programs } from "./program.ts";
import { localFolder } from "./host-paths.ts";
import {
  windowsWorktreeFiles,
  type WorktreeEntry,
  type WorktreeFiles,
} from "./windows-worktree-files.ts";
import {
  byteLength,
  hostPathKey,
  errorCode,
  maxBaseNameBytes,
  type Result,
} from "@whaleshark/protocol";
import { findCaches } from "./worktree-caches.ts";
import { CleanupWindow } from "./cleanup-window.ts";
import { isSystemError } from "./exit.ts";
import { systemFiles } from "./files-system.ts";
import { chooseRemote, remoteHead } from "./git-remote.ts";
import { gitMessage, type RunGit } from "./git-run.ts";
import {
  checkExit,
  decodeLine,
  hiddenFolders,
  maxSmallOutputBytes,
  outputLines,
  type GitTargets,
  type Run,
} from "./git-target.ts";
import { refCommit } from "./git-write.ts";
import { ofBranch } from "./link-state.ts";
import { pullPlace } from "./link-store.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { StoredWorktree } from "./session-store.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { linkedRecord } from "./worktree-presence.ts";
import { directBranch, type WorktreeCheck } from "./worktrees.ts";

export type Candidate = StoredWorktree & { session: string; lastUsed: number; detached?: boolean };
export type Plan = Result<"worktrees.cleanupPlan">;
export type Proposal = Plan["proposed"][number];
export type Merge = Extract<Proposal, { why: "merged" }>["evidence"];
export type Skip = Pick<Plan["skipped"][number], "reason" | "message">;

const ignoredLimit = 32 * 1024 * 1024;
const tooMany = "Too many ignored files to look for nested repositories";
const unreadable = "The worktree could not be checked completely.";
const slash = Buffer.from("/");
const dotGit = Buffer.from(".git");

export function cleanupFailure(error: unknown): MethodError {
  if (error instanceof MethodError) return error;
  if (isSystemError(error) && !error.code.startsWith("ERR_SQLITE"))
    return new MethodError(errorCode.gitFailed, unreadable);
  throw error;
}

export function safeMessage(text: string, max = 200) {
  return Array.from(gitMessage(text)).slice(0, max).join("");
}

export function blocker(check: WorktreeCheck, allowChanges = false): Skip | undefined {
  if (!allowChanges && (check.changed.count || check.untracked.count || check.ignoredChanged.count))
    return { reason: "changes", message: "The worktree has uncommitted changes." };
  if (check.operation !== null)
    return { reason: "operation", message: "A Git operation is in progress." };
  if (check.locked !== null) return { reason: "locked", message: "Git has the worktree locked." };
  if (check.submodules)
    return { reason: "submodules", message: "The worktree has checked-out submodules." };
  if (check.present && (!check.head || check.head !== check.branch.tip)) return offBranch;
  if (check.branch.tip && !check.branch.delete && !check.unpushed.count && !check.unpushed.more)
    return { reason: "check_failed", message: "The branch is in use elsewhere." };
}

const offBranch: Skip = {
  reason: "not_on_branch",
  message: "HEAD is not on the worktree's branch.",
};

async function nestedPath(
  path: Buffer,
  prefix: string,
  window: CleanupWindow,
  device?: bigint,
): Promise<string | undefined> {
  window.check();
  const folder = await systemFiles.openFolder(path);
  try {
    if (!prefix && !(await folder.realPath()).equals(path))
      throw new MethodError(errorCode.gitFailed, unreadable);
    for await (const entry of folder.entries()) {
      window.check();
      if (entry.name.equals(dotGit)) {
        if (prefix) return prefix + ".git";
        continue;
      }
      if (entry.kind !== undefined && entry.kind !== "folder") continue;
      const child = Buffer.concat([folder.path, slash, entry.name]);
      if (entry.kind === undefined && (await systemFiles.lstat(child)).kind !== "folder") continue;
      if (device !== undefined && (await lstat(child, { bigint: true })).dev !== device)
        throw new MethodError(errorCode.gitFailed, unreadable);
      const found = await nestedPath(child, prefix + entry.name.toString() + "/", window, device);
      if (found) return found;
    }
  } finally {
    await folder.close();
  }
}

function nested(message: string): Skip {
  return {
    reason: "nested_repository",
    message: safeMessage("Nested Git repository at " + quote(message, 200)),
  };
}

function nestedWindows(
  entry: WorktreeEntry,
  prefix: string,
  window: CleanupWindow,
): string | undefined {
  try {
    window.check();
    if (entry.kind === "unknown" || (!prefix && entry.kind !== "directory"))
      throw new MethodError(errorCode.gitFailed, unreadable);
    if (entry.kind !== "directory") return;
    for (const name of entry.names()) {
      if (name.toLowerCase() === ".git") {
        if (prefix) return prefix + name;
        continue;
      }
      const result = nestedWindows(entry.open(name, "read"), prefix + name + "/", window);
      if (result) return result;
    }
  } finally {
    entry.close();
  }
}

async function ignored(
  run: Run,
  cwd: string,
  window: CleanupWindow,
  windowsFiles?: WorktreeFiles,
  device?: bigint,
): Promise<Skip | undefined> {
  const listing = await run({
    cwd,
    args: ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"],
    maxStdout: ignoredLimit,
    overflow: "cut",
  }).catch((error: unknown) => {
    if (
      error instanceof MethodError &&
      (error.code === errorCode.timedOut || error.code === errorCode.tooLarge)
    )
      throw new MethodError(error.code, tooMany);
    throw error;
  });
  if (listing.cut) return { reason: "check_failed", message: tooMany };
  checkExit(listing, { folders: hiddenFolders(cwd) });
  const { stdout } = listing;
  if (listing.stderr || (stdout.length && stdout.at(-1) !== 0))
    return { reason: "check_failed", message: unreadable };
  for (let start = 0; start < stdout.length;) {
    const end = stdout.indexOf(0, start);
    if (end <= start) return { reason: "check_failed", message: unreadable };
    if (stdout[end - 1] === 47)
      return nested(stdout.toString("utf8", start, Math.min(start + 800, end)));
    start = end + 1;
  }
  const found = windowsFiles
    ? nestedWindows(windowsFiles.open(cwd, "read"), "", window)
    : await nestedPath(Buffer.from(cwd), "", window, device);
  return found ? nested(found) : undefined;
}

export async function owned(record: StoredWorktree) {
  if (!(await linkedRecord(record))) return false;
  return hostPathKey(await realpath(record.folder)) === hostPathKey(record.folder);
}

function fits(name: string) {
  return name !== "" && byteLength(name) <= maxBaseNameBytes && !/\p{Cc}/u.test(name);
}

interface Options {
  system?: Programs;
  windowsFiles?: WorktreeFiles;
  clock: SessionClock;
  runGit: RunGit;
  targets: Pick<GitTargets, "folder" | "repository">;
  sessions: Pick<Sessions, "links">;
}

export class CleanupChecks {
  #options: Options;
  constructor(options: Options) {
    this.#options = options;
  }

  #run(window: CleanupWindow, ms: number): Run {
    return (command) => {
      window.check();
      const startedAt = this.#options.clock.now();
      return this.#options.runGit({
        ...command,
        localOnly: true,
        startedAt,
        timeLimitMs: Math.min(ms, window.end - startedAt),
        signal: window.signal,
      });
    };
  }

  async caches(record: Candidate, window: CleanupWindow, copies: readonly string[]) {
    return findCaches(record, copies, this.#run(window, 60000), window);
  }

  async inspect(
    record: Candidate,
    check: WorktreeCheck,
    window: CleanupWindow,
    allowChanges = false,
  ): Promise<Skip | undefined> {
    const blocked = blocker(check, allowChanges);
    if (blocked && blocked.reason !== "check_failed") return blocked;
    const system = this.#options.system ?? programs;
    localFolder(record.repository, system);
    const cwd = localFolder(record.folder, system);
    const run = this.#run(window, 60_000);
    if (!(await directBranch(run, record.repository, record.branch))) return offBranch;
    if (blocked) return blocked;
    if (!check.present) {
      try {
        await lstat(cwd);
      } catch (error) {
        if (isSystemError(error) && error.code === "ENOENT") return;
        throw error;
      }
      return { reason: "check_failed", message: "Something else is at the worktree's path." };
    }
    if (!(await owned(record))) return { reason: "check_failed", message: unreadable };
    const head = await run({
      cwd,
      args: ["symbolic-ref", "-q", "HEAD"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (head.code !== 0 || outputLines(head.stdout, 1)[0] !== "refs/heads/" + record.branch)
      return offBranch;
    const listing = new CleanupWindow(this.#options.clock, 60_000, window.signal, window.end);
    try {
      return await listing.read(
        ignored(
          this.#run(listing, 60_000),
          cwd,
          listing,
          system.windows ? (this.#options.windowsFiles ?? windowsWorktreeFiles) : undefined,
          allowChanges && !system.windows ? (await lstat(cwd, { bigint: true })).dev : undefined,
        ),
      );
    } catch (error) {
      if (listing.expired) throw new MethodError(errorCode.timedOut, tooMany);
      throw error;
    } finally {
      listing.close();
    }
  }

  async merged(record: Candidate, window: CleanupWindow) {
    const { targets, sessions } = this.#options;
    const run = this.#run(window, 10_000);
    const folder = await targets.folder({ project: record.project });
    const repository = await targets.repository(run, folder);
    if (!repository) return;
    const scene = { run, repository };
    const cwd = repository.root;
    const tip = await refCommit(scene, "refs/heads/" + record.branch, "exact");
    if (!tip || tip === record.baseCommit) return;
    const ancestor = async (target: string) =>
      (
        await run({
          cwd,
          args: ["merge-base", "--is-ancestor", tip, target],
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
        })
      ).code;
    if ((await ancestor(record.baseCommit)) !== 1) return;
    const matched = (evidence: Merge) => ({ tip, evidence });
    window.check();
    const checkout = { ...sessions.links.checkout(record.session), branch: record.branch };
    const pull = sessions.links
      .pulls(record.session)
      .map(pullPlace)
      .find(
        ({ state, link, ...place }) =>
          state === "merged" && link.pullRequest.headCommit === tip && ofBranch(place, checkout),
      );
    if (pull) return matched({ kind: "pullRequest", number: pull.number });
    const { base } = record;
    const baseRef =
      base.kind === "remote" && fits(base.remote) && fits(base.branch)
        ? `refs/remotes/${base.remote}/${base.branch}`
        : undefined;
    const inRef = async (ref: string) => {
      const target = await refCommit(scene, ref, "exact");
      if (target && (await ancestor(target)) === 0) return matched({ kind: "git", ref });
    };
    if (baseRef) {
      const found = await inRef(baseRef);
      if (found) return found;
    }
    const remotes = await run({
      cwd,
      args: ["remote"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    const names = decodeLine(remotes.stdout)?.split("\n").filter(Boolean);
    if (remotes.code !== 0 || !names?.length) return;
    const remote = await chooseRemote(scene, names, record.branch, "push").catch(
      (error: unknown) => {
        if (error instanceof MethodError && error.code === errorCode.noRemote) return;
        throw error;
      },
    );
    if (!remote || !fits(remote)) return;
    const branch = await remoteHead(run, cwd, remote);
    const ref = `refs/remotes/${remote}/${branch}`;
    if (fits(branch) && ref !== baseRef) return inRef(ref);
  }
}
