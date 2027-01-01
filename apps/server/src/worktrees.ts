import { gitFolderMode } from "./private-files.ts";
import { branchNaming, type BranchNamingSettings } from "./branch-naming.ts";
import type { CleanupWindow } from "./cleanup-window.ts";
import { fileIdentity, statAt } from "./git-move-files.ts";
import { baseRemote, remoteHead, remoteNames } from "./git-remote.ts";
import { createHash, type Hash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  readlink,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import {
  errorCode,
  hostPathKey,
  hostPathKind,
  joinHostPath,
  hostParent,
  hostBasename,
  isInsideHostFolder,
  maxBaseNameBytes,
  maxBranchNameBytes,
  maxLocalBases,
  maxRemoteBases,
  type ParsedParams,
  type ProjectWorktreeSettings,
  type Result,
  type SettingsValues,
  type WorktreeBase,
  type WorktreeSetupStep,
  byteLength,
  gitOperations,
} from "@whaleshark/protocol";
import { isSystemError, osReason } from "./exit.ts";
import type { FilesSystem } from "./files-system.ts";
import { removeFolderTree } from "./folder-removal.ts";
import { localFolder } from "./host-paths.ts";
import { programs, type Programs } from "./program.ts";
import { gitMessage, type GitCommand, type GitOutput, type RunGit } from "./git-run.ts";
import { decodePath, maxStatusOutputBytes, operationFiles, readOperation } from "./git-status.ts";
import {
  checkExit,
  decodeLine,
  hiddenFolders,
  maxSmallOutputBytes,
  outputLines,
  refCommit,
  type GitTargets,
  type Run,
} from "./git-target.ts";
import { authenticationMessage, withoutRemotes, type GitWriteSlots } from "./git-write.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";
import {
  changedIgnored,
  copyIgnored,
  type CopyResult,
  type IgnoredPaths,
} from "./worktree-copy.ts";
import { branchFolderName, repositoryFolderName, suffixed } from "./worktree-names.ts";
import { linkedRecord, markFile } from "./worktree-presence.ts";
import { windowsWorktreeFiles, type WorktreeFiles } from "./windows-worktree-files.ts";
import {
  WindowsRemoval,
  blocked,
  windowsOwnership,
  optionalEntry,
  maxRecordsRead,
  maxRecordFileBytes,
} from "./worktree-removal.ts";
import {
  RetainedPreparation,
  type PreparedTree,
  type TemporaryTree,
  type WorktreeClaim,
} from "./worktree-preparation.ts";
import { WorktreeTurns } from "./worktree-turns.ts";

export const readTimeLimitMs = 30_000;
export const fetchTimeLimitMs = 120_000;
export const addTimeLimitMs = 300_000;
export const createTimeLimitMs = 420_000;
export const removeTimeLimitMs = 300_000;
export const checkTimeLimitMs = 60_000;
/** How long the clean-up after a failed `worktree add` has, apart from the creation's own limit. */
export const cleanUpTimeLimitMs = 60_000;
export const maxListingBytes = 8 * 1024 * 1024;
export const maxCheckPaths = 20;
export const maxUnpushedCounted = 1000;
export const maxUnpushedListed = 10;
export const maxSubjectCharacters = 200;
export const maxLockReasonCharacters = 200;
export { maxRecordsRead };

export const notARepositoryMessage = "This folder is not in a Git repository";
export const tooManyChangesMessage =
  "This worktree has too many changes to check here. Remove it in a terminal.";
export const tooManyIgnoredMessage =
  "This worktree has too many ignored files to compare here. Remove it in a terminal.";
export const submodulesMessage =
  "A submodule is checked out in this worktree, so it is not removed: its own Git folder, with any commits made in it, would go too.";
export const fetchTimedOutMessage = "The fetch did not finish within 2 minutes and was stopped.";

// Git's own refusals of `worktree remove` without `--force`. It checks for submodules before it
// checks for changed or untracked files, so the second means there are no submodules.
const gitSubmodulesRefusal = "working trees containing submodules cannot be moved or removed";
const gitUncleanRefusal = "contains modified or untracked files, use --force to delete it";

const incompleteCheckMessage = "The worktree could not be checked completely.";

/** What `rev-parse -q --verify` exits with when the name is unknown; a failure of Git gives another. */
const noSuchRevisionExit = 1;
const maxLockFileBytes = 4096;
const controlCharacters = /\p{Cc}/gu;
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const copyLimits = { files: "file count", bytes: "byte", time: "time" };

type GitOperation = (typeof gitOperations)[number];

export interface WorktreeRecord {
  /** The id `create` was given, which marks the worktree as this record's. */
  id: string;
  /** The worktree's top folder, a real path. */
  folder: string;
  branch: string;
  /** The real path of the repository's common Git folder. */
  repository: string;
}

interface RollBackPlan extends WorktreeRecord {
  commit: string;
  recoveryProject?: string;
  rename?: { original: string | undefined; resolve: (branch: string) => void };
}

export interface PlannedWorktree extends WorktreeRecord {
  sessionFolder: string;
  commit: string;
}

export interface WorktreeCreation {
  pinnedCommit?: string;
  claim?: WorktreeClaim;
  id: string;
  measured?: (step: WorktreeSetupStep) => void;
  check?: () => void;
  project: string;
  base: WorktreeBase;
  comparison?: { remote: string; base: string };
  /** A given name, used as it is. Without it, the name is formed from `hint`. */
  branch?: string;
  hint?: string;
  /**
   * Called in the repository's turn just before `worktree add`, in the same tick as the last look
   * at `held`. When it throws, the creation fails with its error and nothing was made.
   */
  planned?: (plan: PlannedWorktree, repositoryId: string) => void | Promise<void>;
  copied?: (path: Buffer, identity: string) => void;
  madeBranch?: (plan: PlannedWorktree) => Promise<void>;
  /** Called in the same turn when the creation failed and nothing that `planned` announced is left. */
  undone?: () => void;
}

export interface MoveTurn {
  source: Located;
  locate(): Promise<Located>;
  create(params: Omit<WorktreeCreation, "project" | "base">): Promise<CreatedWorktree>;
  undo(
    plan: PlannedWorktree,
    cleanup: RunGit,
    confirm: (admin?: string) => Promise<void>,
  ): Promise<void>;
}

export interface CreatedWorktree extends WorktreeRecord {
  /** The folder a session works in: the worktree's folder plus the project's path in its repository. */
  sessionFolder: string;
  commit: string;
  copy: CopyResult;
}

export interface ListedPaths {
  count: number;
  /** At most 20, relative to the worktree's top folder. */
  paths: string[];
}

export interface WorktreeCheck {
  /** Whether the folder exists and is still a linked worktree of the repository. */
  present: boolean;
  changed: ListedPaths;
  untracked: ListedPaths;
  ignoredChanged: ListedPaths;
  unpushed: {
    /** At most 1,000. */
    count: number;
    /** Whether there are more than 1,000. */
    more: boolean;
    /** The newest 10. */
    commits: { id: string; subject: string }[];
  };
  operation: GitOperation | null;
  locked: { reason: string } | null;
  /** Whether Git keeps a submodule's own Git folder in the worktree's record: removal is then refused. */
  submodules: boolean;
  branch: {
    name: string;
    /** Null when the branch no longer exists. */
    tip: string | null;
    /**
     * Whether a removal deletes it: when it exists, nothing is in `unpushed`, and no other record
     * or worktree uses it.
     */
    delete: boolean;
  };
  head: string | null;
  /** The same for two checks that see the same state. */
  fingerprint: string;
}

export interface RemovalOptions {
  fingerprint: string;
  deleteUnpushed: boolean;
  close?: () => Promise<void>;
  remember?: (tip: string) => void;
  cleanup?: {
    window: CleanupWindow;
    started(): void;
    confirm(check: WorktreeCheck): Promise<boolean>;
    ready(): boolean;
  };
}

export type RemovalResult =
  | {
      removed: true;
      branchDeleted: boolean;
      /** Whether something is still at the worktree's path. */
      folderLeft: boolean;
    }
  | { removed: false; check: WorktreeCheck };

export interface HeldWorktreeNames {
  folder(folder: string, except?: string): boolean;
  /** Whether a record other than the one with the id `except` holds the branch. */
  branch(repository: string, branch: string, except: string): boolean;
}

export interface WorktreesOptions {
  system?: Programs;
  windowsFiles?: WorktreeFiles;
  runGit: RunGit;
  clock: SessionClock;
  targets: GitTargets;
  slots: GitWriteSlots;
  files: FilesSystem;
  projects: {
    paths(): Iterable<string>;
    worktreeSettings(id: string): ProjectWorktreeSettings;
  };
  settings: () => Pick<SettingsValues, "worktreeFolder" | "prepareWorktrees"> &
    BranchNamingSettings;
  /** The folders and branches of worktrees not removed yet, which no new worktree is given. */
  held: HeldWorktreeNames;
  dataDir: string;
  log: (line: string) => void;
}

export function worktreeFolder(setting: string | null, dataDir: string, system = programs): string {
  localFolder(setting ?? dataDir, system);
  if (
    system.windows &&
    hostPathKind(setting ?? dataDir) === "drive" &&
    !/[/\\]\.{1,2}(?:[/\\]|$)/.test(setting ?? dataDir)
  )
    return setting ?? joinHostPath(dataDir, "worktrees");
  return setting === null ? join(dataDir, "worktrees") : resolve(setting);
}

export async function prepareWorktreeFolders(place: { base: string; folder: string }) {
  try {
    await mkdir(place.base, { recursive: true, mode: gitFolderMode(place.base) });
    await mkdir(place.folder, { recursive: true, mode: gitFolderMode(place.folder) });
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw new MethodError(
      errorCode.gitFailed,
      `The worktree folder could not be made: ${osReason(error)}. Choose another worktree folder in the settings.`,
    );
  }
}

export interface Located {
  gitDir: string;
  folder: string;
  /** The working tree's top folder, a real path. */
  root: string;
  /** The real path of the common Git folder, which names the repository. */
  common: string;
  /** The project's folder relative to `root`; empty when it is `root`. */
  sessionPath: string;
  folders: string[];
}

interface OwnLimit {
  ms: number;
  timedOut: () => MethodError;
}

const readLimitMessage = "Git did not answer within 30 seconds.";

const readLimit: OwnLimit = {
  ms: readTimeLimitMs,
  timedOut: () => new MethodError(errorCode.timedOut, readLimitMessage),
};

class Budget {
  removal?: WindowsRemoval;
  readonly end: number;
  readonly timedOut: () => MethodError;
  #runGit: RunGit;
  #clock: SessionClock;
  #window: CleanupWindow | undefined;

  constructor(
    runGit: RunGit,
    clock: SessionClock,
    end: number,
    timedOut: () => MethodError,
    window?: CleanupWindow,
  ) {
    this.#runGit = runGit;
    this.#clock = clock;
    this.#window = window;
    this.end = Math.min(end, window?.end ?? Infinity);
    this.timedOut = timedOut;
  }

  get signal() {
    return this.#window?.signal;
  }

  within(limitMs: number, timedOut: () => MethodError): Budget {
    const end = this.#clock.now() + limitMs;
    return end < this.end
      ? new Budget(this.#runGit, this.#clock, end, timedOut, this.#window)
      : new Budget(this.#runGit, this.#clock, this.end, this.timedOut, this.#window);
  }

  async git(
    command: Omit<GitCommand, "startedAt" | "timeLimitMs">,
    own: OwnLimit = readLimit,
  ): Promise<GitOutput> {
    const now = this.#clock.now();
    const left = this.end - now;
    this.#window?.check();
    if (this.#window && left <= 0) throw this.timedOut();
    const ownFirst = own.ms < left;
    try {
      return await this.#runGit({
        ...command,
        ...(this.#window && { signal: this.#window.signal, localOnly: true }),
        startedAt: now,
        timeLimitMs: ownFirst ? own.ms : left,
      });
    } catch (error) {
      if (error instanceof MethodError && error.code === errorCode.timedOut) {
        throw ownFirst ? own.timedOut() : this.timedOut();
      }
      throw error;
    }
  }

  readonly run: Run = (command) => this.git(command);
}

function timedOut(message: string): () => MethodError {
  return () => new MethodError(errorCode.timedOut, message);
}

const addTimedOut = timedOut("Git did not make the worktree within 5 minutes, and was stopped.");

/**
 * Worktree changes take turns per repository; reads never wait for a turn.
 */
export class Worktrees {
  #options: WorktreesOptions;
  #turns: WorktreeTurns;
  #system: Programs;
  #windowsFiles: WorktreeFiles;

  constructor(options: WorktreesOptions) {
    this.#options = options;
    this.#turns = new WorktreeTurns(options.clock);
    this.#windowsFiles = options.windowsFiles ?? windowsWorktreeFiles;
    this.#system = options.system ?? options.targets.system ?? programs;
  }

  #removal(budget: Budget, folder: string) {
    return (budget.removal ??= new WindowsRemoval(folder, {
      files: this.#windowsFiles,
      clock: this.#options.clock,
      end: budget.end,
      signal: budget.signal,
    }));
  }

  #ownership(budget: Budget, tree: WorktreeRecord) {
    return this.#removal(budget, tree.folder).attempt(() =>
      windowsOwnership(this.#windowsFiles, tree, lockReason(tree.id), markFile),
    );
  }

  #local(tree: WorktreeRecord & { sessionFolder?: string }) {
    localFolder(tree.folder, this.#system);
    localFolder(tree.repository, this.#system);
    if (tree.sessionFolder) localFolder(tree.sessionFolder, this.#system);
  }

  #preparationBudget(end: number, discarding = false) {
    const filters = new Set<string>();
    const run: RunGit = (command) =>
      this.#options.runGit({
        ...command,
        localOnly: true,
        args: [
          "--no-replace-objects",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.untrackedCache=false",
          "-c",
          "core.splitIndex=false",
          "-c",
          "submodule.recurse=false",
          "-c",
          "status.submoduleSummary=false",
          "-c",
          "maintenance.auto=false",
          "-c",
          "gc.auto=0",
          "-c",
          "checkout.workers=1",
          "-c",
          "core.ignoreStat=false",
          // With an empty command and a required filter, Git refuses files that need conversion.
          // Cleanup can compare and restore raw blobs without invoking any filter.
          ...Array.from(filters).flatMap((filter) => [
            "-c",
            filter + ".process=",
            "-c",
            filter + ".smudge=",
            "-c",
            filter + ".clean=",
            "-c",
            filter + (discarding ? ".required=false" : ".required=true"),
          ]),
          ...command.args,
        ],
      });
    const budget = new Budget(run, this.#options.clock, end, addTimedOut);
    return { budget, check: (cwd: string) => safeConfiguration(budget, cwd, filters) };
  }

  async prepare(
    request: ParsedParams<"worktrees.prepare">,
    id: string,
    record: (tree: TemporaryTree) => boolean,
  ) {
    const { clock } = this.#options;
    const { budget, check } = this.#preparationBudget(clock.now() + addTimeLimitMs);
    const located = await this.#locate(budget, request.project);
    return this.#turns.take(located.common, budget.end, budget.timedOut, async () => {
      const place = await this.#place(located);
      const conditional = await check(located.root);
      const lookup = new Budget(this.#options.runGit, clock, budget.end, addTimedOut);
      if (await hasCheckoutHook(lookup, located.root)) return;
      const commit = await this.#baseCommit(budget, located, request.base);
      const files = await localCommand(budget, located.root, ["ls-tree", "-r", "-z", commit]);
      if (nulRecords(files).some((line) => line.toString("ascii", 0, 6) === "160000")) return;
      await mkdir(place.folder, { recursive: true, mode: 0o700 });
      const folder = join(place.folder, ".prepare-" + id);
      if (
        (await realpath(place.folder)) !== place.folder ||
        (await exists(folder)) ||
        this.#options.held.folder(folder)
      )
        return;
      const tree = {
        id,
        repository: located.common,
        root: located.root,
        folder,
        sessionPath: located.sessionPath,
        commit,
      };
      if (!record(tree)) return;
      const before = clock.now();
      const added = await budget.git(
        {
          cwd: located.root,
          args: [
            "worktree",
            "add",
            "--detach",
            ...(conditional ? ["--no-checkout"] : []),
            "--lock",
            "--reason",
            lockReason(id),
            "--end-of-options",
            folder,
            commit,
          ],
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
        },
        { ms: addTimeLimitMs, timedOut: addTimedOut },
      );
      if (added.code !== 0) throw folderLeft();
      if (conditional) {
        await check(folder);
        await localCommand(budget, folder, ["read-tree", "-m", "-u", "HEAD"], {
          ms: addTimeLimitMs,
          timedOut: addTimedOut,
        });
      }
      const elapsedMs = Math.max(0, clock.now() - before);
      const admin = await preparationRecord(tree);
      await writeFile(join(admin, markFile), id, { flag: "wx" });
      return { ...tree, elapsedMs };
    });
  }

  async discard(tree: TemporaryTree) {
    const { budget, check } = this.#preparationBudget(
      this.#options.clock.now() + cleanUpTimeLimitMs,
      true,
    );
    await this.#turns.take(tree.repository, budget.end, budget.timedOut, async () => {
      const current = { ...tree, branch: "" };
      if (!(await exists(tree.folder)) && !(await findRecord(current))) return;
      const admin = await this.#checkPreparation(budget, check, tree, true);
      if (!(await exists(join(admin, markFile))))
        await writeFile(join(admin, markFile), tree.id, { flag: "wx" });
      if (await exists(join(admin, "locked")))
        await localCommand(budget, tree.root, [
          "worktree",
          "unlock",
          "--end-of-options",
          tree.folder,
        ]);
      await localCommand(budget, tree.root, [
        "worktree",
        "remove",
        "--end-of-options",
        tree.folder,
      ]);
    });
  }

  async #checkPreparation(
    budget: Budget,
    check: (cwd: string) => Promise<boolean>,
    tree: TemporaryTree,
    recovering: boolean,
  ) {
    const admin = await preparationRecord(tree);
    if (!recovering && !(await exists(join(admin, markFile)))) throw folderLeft();
    if (
      (await realpath(tree.root)) !== tree.root ||
      (await realpath(tree.repository)) !== tree.repository ||
      (await exists(join(admin, "modules"))) ||
      (await exists(join(admin, "config.worktree")))
    )
      throw folderLeft();
    if (await check(tree.root)) await check(tree.folder);
    for (const cwd of [tree.root, tree.folder]) {
      const common = await localCommand(budget, cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]);
      if ((await realpath(outputLines(common, 1)[0]!)) !== tree.repository)
        throw new RetainedPreparation("The repository has changed.");
    }
    const head = await budget.git({
      cwd: tree.folder,
      args: ["symbolic-ref", "-q", "HEAD"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (head.code !== 1 || (await commitAt(budget, tree.folder, "HEAD")) !== tree.commit)
      throw new RetainedPreparation("HEAD is no longer detached at the prepared commit.");
    for (const [file] of operationFiles) if (await exists(join(admin, file))) throw folderLeft();
    if (
      recovering &&
      !(await exists(join(admin, "index"))) &&
      !(await exists(join(admin, markFile)))
    ) {
      await checkInitialCheckout(budget, tree.folder, tree.commit, this.#system, admin);
    } else {
      if (await exists(join(admin, "index.lock"))) throw folderLeft();
      const tracked = await localCommand(budget, tree.folder, ["ls-files", "-v", "--stage", "-z"]);
      if (
        nulRecords(tracked).some(
          (line) => !/^H (100644|100755|120000) /.test(line.toString("ascii", 0, 9)),
        )
      )
        throw new RetainedPreparation("The index has unexpected entries.");
      const status = await localCommand(budget, tree.folder, [
        "status",
        "--porcelain=v1",
        "-z",
        "--ignored",
        "--untracked-files=all",
        "--ignore-submodules=all",
        "--no-renames",
      ]);
      if (status.length)
        throw new RetainedPreparation("There are modified, untracked or ignored files.");
    }
    return admin;
  }

  async #adopt(
    start: Budget,
    located: Located,
    place: { folder: string },
    plan: PlannedWorktree,
    tree: PreparedTree,
  ) {
    if (
      !this.#options.settings().prepareWorktrees ||
      tree.id !== plan.id ||
      tree.repository !== located.common ||
      tree.root !== located.root ||
      tree.sessionPath !== located.sessionPath ||
      tree.commit !== plan.commit ||
      tree.folder !== join(place.folder, ".prepare-" + tree.id)
    )
      return false;
    const { budget, check } = this.#preparationBudget(start.end);
    const admin = await this.#checkPreparation(budget, check, tree, false).catch(() => null);
    if (!admin || !this.#options.settings().prepareWorktrees || (await exists(plan.folder)))
      return false;
    if ((await hasCheckoutHook(start, tree.root)) || (await hasCheckoutHook(start, tree.folder)))
      return false;
    const sessionFolder = join(tree.folder, tree.sessionPath);
    if (
      (await realpath(sessionFolder).catch(() => null)) !== sessionFolder ||
      !(await isFolder(sessionFolder))
    )
      return false;
    try {
      await localCommand(budget, tree.root, [
        "worktree",
        "unlock",
        "--end-of-options",
        tree.folder,
      ]);
      await localCommand(budget, tree.root, [
        "worktree",
        "move",
        "--end-of-options",
        tree.folder,
        plan.folder,
      ]);
    } catch (error) {
      if (!(await exists(plan.folder)) && (await exists(tree.folder))) return false;
      throw error;
    }
    await localCommand(budget, plan.folder, ["symbolic-ref", "HEAD", "refs/heads/" + plan.branch]);
    if (!(await isLinked(plan)) || (await commitAt(budget, plan.folder, "HEAD")) !== plan.commit)
      throw folderLeft();
    return true;
  }

  bases(params: ParsedParams<"worktrees.bases">): Promise<Result<"worktrees.bases">> {
    return this.#logged("bases", params.project, async () => {
      const budget = this.#budget(
        readTimeLimitMs,
        "Reading the bases did not finish within 30 seconds.",
      );
      const located = await this.#locate(budget, params.project, "bases");
      const defaults = this.#options.projects.worktreeSettings(params.project);
      const names = new NameCheck();
      const current = await this.#current(budget, located, names);
      const local = await this.#localBranches(budget, located, names);
      const remotes = await this.#remoteNames(budget, located);
      const remote = await this.#remoteBranches(budget, located, remotes, names);
      return {
        ...(located.sessionPath ? { insideRepository: true as const } : {}),
        current,
        local: local.bases,
        remote: remote.bases,
        default: await this.#defaultBase(
          budget,
          located,
          remotes,
          current.branch,
          defaults.defaultBase,
        ),
        truncated: local.truncated || remote.truncated || names.omitted > 0,
        omitted: names.omitted,
        defaults,
      };
    });
  }

  /**
   * Makes a worktree on a new branch, in the repository's turn, then copies the project's listed
   * ignored files into it. When it cannot be made whole, what was made is removed in the same turn,
   * before the failure is reported.
   */
  create(params: WorktreeCreation): Promise<CreatedWorktree> {
    return this.#logged("create", params.project, async () => {
      localFolder(this.#options.settings().worktreeFolder ?? this.#options.dataDir, this.#system);
      const runGit: RunGit = (command) => {
        params.check?.();
        return this.#options.runGit({ ...command, check: params.check });
      };
      const budget = this.#budget(
        createTimeLimitMs,
        "The worktree was not made within 7 minutes, and was stopped.",
        runGit,
      );
      const located = await this.#locate(budget, params.project);
      const place = await this.#place(located);
      const prepared = await params.claim?.ready;
      const made = await this.#turns.take(located.common, budget.end, budget.timedOut, async () => {
        return this.#createInTurn(budget, located, place, params, false, prepared);
      });
      return {
        ...made,
        copy: await this.#copy(located, made.sessionFolder, params.project, params),
      };
    });
  }

  async remember(worktree: WorktreeRecord, save: (tip: string) => void) {
    this.#local(worktree);
    const { repository, branch } = worktree;
    const budget = this.#budget(readTimeLimitMs, readLimitMessage, (command) =>
      this.#options.runGit({ ...command, localOnly: true }),
    );
    await this.#turns.take(repository, budget.end, budget.timedOut, async () => {
      const output = await budget.git({
        cwd: repository,
        args: ["--git-dir=.", "show-ref", "--verify", "--hash", `refs/heads/${branch}`],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      });
      const tip = commitIn(output);
      if (
        tip &&
        (await directBranch(budget.run, repository, branch)) &&
        (await commitAt(budget, repository, tip)) === tip
      )
        save(tip);
    });
  }

  restore(
    project: string,
    tree: WorktreeRecord & { sessionFolder: string },
    recovery: () => { tip: string | undefined; repositoryId: string | undefined },
    measured: (step: WorktreeSetupStep) => void,
  ) {
    return this.#logged("restore", project, async () => {
      this.#local(tree);
      const budget = this.#budget(
        createTimeLimitMs,
        "The worktree was not restored within 7 minutes.",
        (command) => this.#options.runGit({ ...command, localOnly: true }),
      );
      const { folder, sessionFolder, repository, id } = tree;
      return this.#turns.take(repository, budget.end, budget.timedOut, async () => {
        const located = await this.#locate(budget, project);
        const { tip, repositoryId } = recovery();
        if (
          hostPathKey(located.common) !== hostPathKey(repository) ||
          (repositoryId && !(await sameRepositoryInode(repository, repositoryId))) ||
          hostPathKey(join(folder, located.sessionPath)) !== hostPathKey(sessionFolder)
        )
          throw new MethodError(
            errorCode.worktreeMissing,
            "The project is in a different Git repository or subfolder.",
          );
        const parent = hostParent(folder);
        if (
          parent === null ||
          this.#options.held.folder(folder, id) ||
          hostPathKey(await futureRealPath(parent, this.#system)) !== hostPathKey(parent)
        )
          throw new MethodError(
            errorCode.conflict,
            "The original worktree path is held by another session or goes through a link.",
          );
        if (await exists(folder)) {
          if (
            (await linkedRecord(tree)) &&
            (await isFolder(sessionFolder)) &&
            hostPathKey(await realpath(sessionFolder)) === hostPathKey(sessionFolder)
          )
            return null;
          throw new MethodError(
            errorCode.conflict,
            "The original worktree path is occupied. Move its contents aside before trying again.",
          );
        }
        this.#checkPlace(located, folder);
        const { commit, recreated } = await this.#restoreCommit(budget, located, tree, tip);
        const before = this.#options.clock.now();
        const plan = { ...tree, commit };
        if (recreated)
          checkExit(await this.#makeBranch(budget, located, plan), { folders: located.folders });
        if (
          (await exists(folder)) ||
          hostPathKey(await futureRealPath(parent, this.#system)) !== hostPathKey(parent)
        )
          throw new MethodError(
            errorCode.conflict,
            "The original worktree path is no longer free.",
          );
        await this.#addWorktree(budget, located, plan, { restoring: true });
        measured({
          kind: "checkout",
          state: "succeeded",
          elapsedMs: Math.max(0, this.#options.clock.now() - before),
        });
        if (!(await linkedRecord(tree)))
          throw new MethodError(
            errorCode.gitFailed,
            "Git did not keep the restored worktree's ownership record.",
          );
        await this.#copy(located, sessionFolder, project, { measured });
        if (
          !(await linkedRecord(tree)) ||
          !(await isFolder(sessionFolder)) ||
          hostPathKey(await realpath(sessionFolder)) !== hostPathKey(sessionFolder)
        )
          throw new MethodError(
            errorCode.conflict,
            "The checkout changed during restoration. Check its folder and try again.",
          );
        return { commit, recreated };
      });
    });
  }

  async #restoreCommit(
    budget: Budget,
    located: Located,
    tree: WorktreeRecord,
    last: string | undefined,
  ) {
    const { branch } = tree;
    await this.#checkBranchName(budget, located, branch);
    const used = await this.#branchUse(budget, located, tree, false, true);
    if (used)
      throw new MethodError(errorCode.conflict, `Cannot restore ${branch} because ${used}.`);
    if (!(await directBranch(budget.run, located.root, branch)))
      throw new MethodError(errorCode.conflict, "The original branch points to another branch.");
    const tip = await refCommit(
      { run: budget.run, repository: located },
      `refs/heads/${branch}`,
      "exact",
    );
    const commit = tip ?? last;
    if (
      !commit ||
      !commitId.test(commit) ||
      (await commitAt(budget, located.root, commit)) !== commit
    )
      throw new MethodError(
        errorCode.worktreeMissing,
        tip === null
          ? `The branch ${branch} is gone and its last known commit cannot be recovered locally.`
          : `The tip of ${branch} is not a commit available locally.`,
      );
    if (located.sessionPath) {
      const subfolder = this.#system.windows
        ? located.sessionPath.replaceAll("\\", "/")
        : located.sessionPath;
      const path = await budget.git({
        cwd: located.root,
        args: ["cat-file", "-t", `${commit}:${subfolder}`],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      });
      if (path.code !== 0 || outputLines(path.stdout, 1)[0] !== "tree")
        throw new MethodError(
          errorCode.worktreeMissing,
          "The branch no longer contains the project's subfolder.",
        );
    }
    return { commit, recreated: tip === null };
  }

  async comparisonCommit(project: string, base: WorktreeBase) {
    const budget = this.#budget(createTimeLimitMs, "The base could not be prepared in time.");
    const located = await this.#locate(budget, project);
    return this.#turns.take(located.common, budget.end, budget.timedOut, async () => {
      if (base.kind === "remote" && base.fetch !== false)
        await this.#fetch(budget, located, base.remote, base.branch);
      return this.#baseCommit(budget, located, base);
    });
  }

  async #createInTurn(
    budget: Budget,
    located: Located,
    place: { base: string; folder: string },
    params: WorktreeCreation,
    moving = false,
    prepared?: PreparedTree,
  ) {
    const { base, comparison, measured } = params;
    const { clock } = this.#options;
    if (!params.pinnedCommit && base.kind === "remote" && base.fetch !== false) {
      const beforeFetch = clock.now();
      if (comparison && (comparison.remote !== base.remote || comparison.base !== base.branch))
        await this.#fetch(budget, located, comparison.remote, comparison.base);
      await this.#fetch(budget, located, base.remote, base.branch);
      measured?.({
        kind: "fetch",
        state: "succeeded",
        elapsedMs: Math.max(0, clock.now() - beforeFetch),
      });
    }
    const commit = params.pinnedCommit ?? (await this.#baseCommit(budget, located, params.base));
    const branch =
      params.branch === undefined
        ? await this.#formBranch(budget, located, params.id, params.hint ?? "")
        : await this.#checkBranch(budget, located, params.id, params.branch);
    for (let i = branch.indexOf("/"); i >= 0; i = branch.indexOf("/", i + 1)) {
      const parent = branch.slice(0, i);
      if (await this.#commit(budget, located, `refs/heads/${parent}`)) throw branchExists(parent);
    }
    params.check?.();
    const plan = await this.#plan(params, located, place, branch, commit);
    let result: GitOutput | undefined;
    try {
      const beforeCheckout = clock.now();
      result = await this.#makeBranch(budget, located, plan);
      if (result.code === 0) {
        await params.madeBranch?.(plan);
        const reused = prepared && (await this.#adopt(budget, located, place, plan, prepared));
        if (reused) params.claim?.used();
        else await this.#addWorktree(budget, located, plan, { check: params.check });
        if (
          !(await isFolder(plan.sessionFolder)) ||
          hostPathKey(await realpath(plan.sessionFolder)) !== hostPathKey(plan.sessionFolder)
        ) {
          throw new MethodError(
            errorCode.notFound,
            "The chosen base does not have this folder, so a session cannot start there.",
          );
        }
        measured?.({
          kind: "checkout",
          state: "succeeded",
          elapsedMs: reused ? prepared.elapsedMs : Math.max(0, clock.now() - beforeCheckout),
        });
        params.check?.();
      }
    } catch (error) {
      if (moving) throw error;
      const mayHaveBranch =
        result?.code === 0 || (error instanceof MethodError && error.code === errorCode.timedOut);
      if (!mayHaveBranch || (await this.#cleanUp(located, plan))) params.undone?.();
      throw error;
    }
    if (result.code !== 0) {
      if (!moving) params.undone?.();
      if ((await commitAt(budget, located.root, `refs/heads/${branch}`)) !== null)
        throw branchExists(branch);
      throw new MethodError(errorCode.gitFailed, gitMessage(result.stderr, [], located.folders));
    }
    return plan;
  }

  async moveTurn<T>(
    project: string,
    run: RunGit,
    deadline: number,
    expired: () => MethodError,
    work: (turn: MoveTurn) => Promise<T>,
  ): Promise<T> {
    const budget = new Budget(run, this.#options.clock, deadline, expired);
    const first = await this.#locate(budget, project);
    return this.#options.slots.hold(first.gitDir, () =>
      this.#turns.take(first.common, deadline, expired, async () => {
        const locate = () => this.#locate(budget, project);
        const source = await locate();
        if (
          hostPathKey(source.gitDir) !== hostPathKey(first.gitDir) ||
          hostPathKey(source.root) !== hostPathKey(first.root) ||
          hostPathKey(source.common) !== hostPathKey(first.common) ||
          source.sessionPath !== first.sessionPath
        )
          throw new MethodError(
            errorCode.changed,
            "Files changed during the move. Nothing was moved. Try again.",
          );
        return work({
          source,
          locate,
          create: async (params) => {
            const creation = budget.within(createTimeLimitMs, expired);
            const check = () => {
              if (this.#options.clock.now() >= creation.end) throw expired();
            };
            const plan = await this.#createInTurn(
              creation,
              source,
              await this.#place(source),
              { ...params, project, base: { kind: "current" }, check },
              true,
            );
            const copy = await this.#copy(
              source,
              plan.sessionFolder,
              project,
              { check, copied: params.copied },
              creation.run,
            );
            check();
            return { ...plan, copy };
          },
          undo: async (plan, cleanup, confirm) => {
            if (hostPathKey(plan.repository) !== hostPathKey(source.common)) throw folderLeft();
            await this.#undo(
              new Budget(
                cleanup,
                this.#options.clock,
                this.#options.clock.now() + cleanUpTimeLimitMs,
                expired,
              ),
              source,
              plan,
              confirm,
            );
          },
        });
      }),
    );
  }

  /**
   * Renames the branch of a worktree the create operation made, in the repository's turn, to
   * `name`, or to the first suffix of it that is free, and returns the branch's name. `record` is
   * called with the new name before Git renames, and with the old one again when Git did not.
   */
  rename(
    project: string,
    worktree: WorktreeRecord,
    name: string,
    record: (branch: string) => void,
  ): Promise<string> {
    return this.#logged("branch rename", project, async () => {
      this.#local(worktree);
      const budget = this.#budget(readTimeLimitMs, readLimitMessage);
      const located = await this.#locate(budget, project);
      const { id, branch, repository } = worktree;
      return this.#turns.take(repository, budget.end, budget.timedOut, async () => {
        await this.#checkBranchName(budget, located, name);
        const free = await this.#freeBranch(budget, located, id, name, branch);
        if (free === branch) return branch;
        record(free);
        try {
          const renamed = await budget.git({
            cwd: located.root,
            args: ["branch", "-m", "--end-of-options", branch, free],
            maxStdout: maxSmallOutputBytes,
            overflow: "drop",
          });
          checkExit(renamed, { folders: located.folders });
        } catch (error) {
          const old = `refs/heads/${branch}`;
          if ((await commitAt(this.#cleanUpBudget(), located.root, old)) === null) return free;
          record(branch);
          throw error;
        }
        return free;
      });
    });
  }

  /**
   * Undoes a creation that `planned` announced, in the repository's turn, as a failed creation is
   * undone: the folder and Git's record of it go when they are this record's, an empty folder goes
   * too, and the branch is deleted only while its tip is still `commit` and no other record or
   * worktree uses it; a branch kept is logged. Running it again changes nothing more. It throws when a step could not run, or
   * something it had to remove is still there.
   */
  rollBack(project: string, plan: RollBackPlan): Promise<void> {
    return this.#logged("roll-back", project, async () => {
      this.#local(plan);
      const located = await this.#locate(this.#budget(readTimeLimitMs, readLimitMessage), project);
      if (hostPathKey(located.common) !== hostPathKey(plan.repository)) {
        throw new MethodError(
          errorCode.notFound,
          "This worktree belongs to a different Git repository. Check that you chose the right folder.",
        );
      }
      const budget = this.#cleanUpBudget();
      await this.#turns.take(plan.repository, budget.end, budget.timedOut, () =>
        this.#undo(budget, located, plan),
      );
    });
  }

  /** Checks what removing a worktree the create operation made would lose, within 60 seconds. */
  check(project: string, worktree: WorktreeRecord, window?: CleanupWindow): Promise<WorktreeCheck> {
    return this.#logged("check", project, async () => {
      this.#local(worktree);
      const budget = this.#budget(
        checkTimeLimitMs,
        "The check did not finish within 60 seconds.",
        this.#options.runGit,
        window,
      );
      const located = await this.#locate(budget, project);
      return this.#check(budget, located, project, worktree);
    });
  }

  /**
   * Removes a worktree the create operation made, when a new check gives `fingerprint`; otherwise
   * it removes nothing and returns the new check. It holds the worktree's write slot, then waits
   * for the repository's turn. `close` is called in the turn once nothing refuses the removal, and
   * the worktree is checked once more after it.
   */
  remove(
    project: string,
    worktree: WorktreeRecord,
    options: RemovalOptions,
  ): Promise<RemovalResult> {
    options.cleanup?.started();
    return this.#logged("remove", project, async () => {
      this.#local(worktree);
      const budget = this.#budget(
        removeTimeLimitMs,
        "The removal did not finish within 5 minutes and was stopped.",
        this.#options.runGit,
        options.cleanup?.window,
      );
      const located = await this.#locate(budget, project);
      const inspected = await this.#inspect(budget, worktree);
      const inTurn = () =>
        this.#turns.take(
          worktree.repository,
          budget.end,
          budget.timedOut,
          () => this.#removeInTurn(budget, located, project, worktree, options),
          options.cleanup?.window.signal,
        );
      return inspected === null ? inTurn() : this.#options.slots.hold(inspected.gitDir, inTurn);
    });
  }

  #budget(
    limitMs: number,
    message: string,
    runGit = this.#options.runGit,
    window?: CleanupWindow,
  ): Budget {
    const { clock } = this.#options;
    return new Budget(runGit, clock, clock.now() + limitMs, timedOut(message), window);
  }

  async #logged<T>(what: string, project: string, work: () => Promise<T>): Promise<T> {
    const { clock, log } = this.#options;
    const startedAt = clock.now();
    let outcome: string = "ok";
    try {
      return await work();
    } catch (error) {
      outcome = error instanceof MethodError ? error.code : errorCode.internal;
      throw error;
    } finally {
      log(
        `Worktree ${what} for the project ${quote(project, 200)} ended with ${outcome} after ${clock.now() - startedAt} ms`,
      );
    }
  }

  async #locate(budget: Budget, project: string, forMethod?: "bases"): Promise<Located> {
    const { targets } = this.#options;
    const folder = localFolder(await targets.folder({ project }, this.#system), this.#system);
    const repository = await targets.discover(budget.run, folder, this.#system);
    if (repository === "git-directory" && forMethod === "bases")
      throw new MethodError(
        errorCode.gitFailed,
        "This is Git’s own folder. Choose the folder that contains your project files.",
      );
    if (repository === null || repository === "git-directory")
      throw new MethodError(errorCode.notARepository, notARepositoryMessage);
    localFolder(repository.root, this.#system);
    localFolder(repository.gitDir, this.#system);
    const folders = hiddenFolders(folder, repository.root);
    const output = await budget.git({
      cwd: folder,
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(output, { folders });
    const [common] = outputLines(output.stdout, 1);
    if (common) localFolder(common, this.#system);
    const actual = localFolder(await realpath(folder), this.#system);
    const sessionPath =
      hostPathKey(repository.root) === hostPathKey(actual) ? "" : relative(repository.root, actual);
    if (
      common === undefined ||
      !isAbsolute(common) ||
      sessionPath.startsWith("..") ||
      isAbsolute(sessionPath)
    ) {
      throw new MethodError(
        errorCode.gitFailed,
        "Git gave the repository's folder in a form the server cannot read.",
      );
    }
    return {
      folder,
      gitDir: repository.gitDir,
      root: repository.root,
      common: localFolder(await realpath(common), this.#system),
      sessionPath,
      folders,
    };
  }

  async #current(
    budget: Budget,
    located: Located,
    names: NameCheck,
  ): Promise<Result<"worktrees.bases">["current"]> {
    const symbolic = await budget.git({
      cwd: located.folder,
      args: ["symbolic-ref", "-q", "HEAD"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    const [ref] = symbolic.code === 0 ? outputLines(symbolic.stdout, 1) : [];
    const branch =
      ref === undefined ? null : names.keep(Buffer.from(ref.slice("refs/heads/".length)));
    const short = await budget.git({
      cwd: located.folder,
      args: ["rev-parse", "-q", "--verify", "--short", "HEAD"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    const [commit] = short.code === 0 ? outputLines(short.stdout, 1) : [];
    return { branch: branch ?? null, commit: commit ?? null };
  }

  async #localBranches(
    budget: Budget,
    located: Located,
    names: NameCheck,
  ): Promise<{ bases: { branch: string }[]; truncated: boolean }> {
    const listing = await this.#listRefs(budget, located, "refs/heads/");
    const bases: { branch: string }[] = [];
    let truncated = listing.cut;
    for (const ref of listing.refs) {
      const branch = names.keep(ref.name.subarray("refs/heads/".length));
      if (branch === undefined) continue;
      if (bases.length === maxLocalBases) {
        truncated = true;
        break;
      }
      bases.push({ branch });
    }
    return { bases, truncated };
  }

  async #remoteBranches(
    budget: Budget,
    located: Located,
    remotes: readonly string[],
    names: NameCheck,
  ): Promise<{ bases: { remote: string; branch: string }[]; truncated: boolean }> {
    const listing = await this.#listRefs(budget, located, "refs/remotes/");
    const longestFirst = [...remotes].sort((a, b) => b.length - a.length);
    const bases: { remote: string; branch: string }[] = [];
    let truncated = listing.cut;
    for (const ref of listing.refs) {
      if (ref.symbolic) continue;
      const text = names.keep(ref.name.subarray("refs/remotes/".length));
      if (text === undefined) continue;
      const remote =
        longestFirst.find((name) => text.startsWith(`${name}/`)) ??
        text.slice(0, Math.max(0, text.indexOf("/")));
      const branch = text.slice(remote.length + 1);
      if (remote === "" || branch === "" || remote.startsWith("-") || branch.startsWith("-")) {
        names.omitted++;
        continue;
      }
      if (bases.length === maxRemoteBases) {
        truncated = true;
        break;
      }
      bases.push({ remote, branch });
    }
    return { bases, truncated };
  }

  async #listRefs(
    budget: Budget,
    located: Located,
    prefix: string,
  ): Promise<{ refs: { name: Buffer; symbolic: boolean }[]; cut: boolean }> {
    const output = await budget.git({
      cwd: located.root,
      args: ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(symref)", prefix],
      maxStdout: maxListingBytes,
      overflow: "cut",
    });
    checkExit(output, { folders: located.folders });
    const refs: { name: Buffer; symbolic: boolean }[] = [];
    let start = 0;
    for (
      let end = output.stdout.indexOf(0x0a);
      end !== -1;
      end = output.stdout.indexOf(0x0a, start)
    ) {
      const line = output.stdout.subarray(start, end);
      start = end + 1;
      const nul = line.indexOf(0);
      if (nul === -1) continue;
      refs.push({ name: line.subarray(0, nul), symbolic: nul < line.length - 1 });
    }
    return { refs, cut: output.cut };
  }

  async #remoteNames(budget: Budget, located: Located): Promise<string[]> {
    return remoteNames((command) => budget.git(command), located.root, located);
  }

  async #defaultBase(
    budget: Budget,
    located: Located,
    remotes: readonly string[],
    current: string | null,
    stored: WorktreeBase | null,
  ): Promise<WorktreeBase> {
    if (stored !== null && (await this.#baseExists(budget, located, stored))) return stored;
    const remote = await baseRemote(
      { run: (command) => budget.git(command), repository: located },
      remotes,
      current,
    );
    if (remote !== undefined) {
      const branch = await remoteHead((command) => budget.git(command), located.root, remote);
      if (branch !== "" && fitsName(branch) && fitsName(remote)) {
        return { kind: "remote", remote, branch, fetch: true };
      }
    }
    return { kind: "current" };
  }

  async #baseExists(budget: Budget, located: Located, base: WorktreeBase): Promise<boolean> {
    return (await this.#commit(budget, located, baseRevision(base))) !== null;
  }

  async #commit(budget: Budget, located: Located, revision: string): Promise<string | null> {
    return commitAt(budget, revision === "HEAD" ? located.folder : located.root, revision);
  }

  async #baseCommit(budget: Budget, located: Located, base: WorktreeBase): Promise<string> {
    const commit = await this.#commit(budget, located, baseRevision(base));
    if (commit !== null) return commit;
    throw new MethodError(
      errorCode.notFound,
      base.kind === "current"
        ? "The folder has no commit yet, so a worktree cannot start from it."
        : base.kind === "local"
          ? `No local branch is named ${shown(base.branch)}.`
          : `The remote ${shown(base.remote)} has no branch ${shown(base.branch)}.`,
    );
  }

  async #fetch(budget: Budget, located: Located, remote: string, branch: string): Promise<void> {
    if (!(await this.#remoteNames(budget, located)).includes(remote)) {
      throw new MethodError(errorCode.notFound, `No remote is named ${shown(remote)}.`);
    }
    const urls = await this.#remoteUrls(budget, located, remote);
    const output = await budget.git(
      {
        cwd: located.root,
        args: [
          "fetch",
          "--no-tags",
          "--no-write-fetch-head",
          "--no-recurse-submodules",
          "--end-of-options",
          remote,
          `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
        ],
        maxStdout: maxSmallOutputBytes,
        overflow: "drop",
      },
      {
        ms: fetchTimeLimitMs,
        timedOut: () => new MethodError(errorCode.fetchFailed, fetchTimedOutMessage),
      },
    );
    if (output.code === 0) return;
    if (output.stderr.includes("couldn't find remote ref")) {
      throw new MethodError(
        errorCode.notFound,
        `The remote ${shown(remote)} has no branch ${shown(branch)}.`,
      );
    }
    throw new MethodError(
      errorCode.fetchFailed,
      authenticationMessage(output.stderr, remote) ??
        gitMessage(withoutRemotes(output.stderr, urls), [], located.folders),
    );
  }

  async #remoteUrls(budget: Budget, located: Located, remote: string): Promise<string[]> {
    const urls: string[] = [];
    for (const push of [false, true]) {
      const output = await budget.git({
        cwd: located.root,
        args: [
          "remote",
          "get-url",
          ...(push ? ["--push"] : []),
          "--all",
          "--end-of-options",
          remote,
        ],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      });
      if (output.code === 0) urls.push(...output.stdout.toString("utf8").split("\n"));
    }
    return urls;
  }

  async #checkBranchName(budget: Budget, located: Located, branch: string): Promise<void> {
    const invalid = () =>
      new MethodError(errorCode.invalidBranch, `${shown(branch)} is not a valid branch name.`);
    if (branch.includes("\0")) throw invalid();
    const size = byteLength(branch);
    if (size === 0 || size > maxBranchNameBytes || branch.startsWith("-")) {
      throw new MethodError(
        errorCode.invalidBranch,
        `A branch name has 1 to ${maxBranchNameBytes} bytes and does not start with a dash.`,
      );
    }
    const output = await budget.git({
      cwd: located.root,
      args: ["check-ref-format", "--branch", branch],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (output.code !== 0) {
      throw new MethodError(
        errorCode.invalidBranch,
        gitMessage(output.stderr, [], located.folders),
      );
    }
    if (outputLines(output.stdout, 1)[0] !== branch) throw invalid();
  }

  async #branchTaken(
    budget: Budget,
    located: Located,
    candidate: string,
    remotes: readonly string[],
  ) {
    const output = await budget.git({
      cwd: located.root,
      args: [
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        `refs/heads/${candidate}`,
        ...remotes.map((remote) => `refs/remotes/${remote}/${candidate}`),
      ],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(output, { folders: located.folders });
    return output.stdout.length !== 0;
  }

  async #checkBranch(
    budget: Budget,
    located: Located,
    id: string,
    branch: string,
  ): Promise<string> {
    await this.#checkBranchName(budget, located, branch);
    if (await this.#branchTaken(budget, located, branch, [])) throw branchExists(branch);
    if (this.#options.held.branch(located.common, branch, id)) {
      throw new MethodError(
        errorCode.branchExists,
        `The branch ${shown(branch)} belongs to another session's worktree.`,
      );
    }
    return branch;
  }

  #formBranch(budget: Budget, located: Located, id: string, hint: string): Promise<string> {
    return this.#freeBranch(
      budget,
      located,
      id,
      branchNaming(this.#options.settings()).fallback(hint),
    );
  }

  /** The name, or the name with the first suffix that is not taken. `own` counts as not taken. */
  async #freeBranch(
    budget: Budget,
    located: Located,
    id: string,
    name: string,
    own?: string,
  ): Promise<string> {
    const remotes = await this.#remoteNames(budget, located);
    for (const candidate of suffixed(name)) {
      if (candidate === own) return candidate;
      if (this.#options.held.branch(located.common, candidate, id)) continue;
      if (!(await this.#branchTaken(budget, located, candidate, remotes))) return candidate;
    }
    throw new MethodError(
      errorCode.branchExists,
      `The branches ${shown(name)} and ${shown(name)}-2 to -99 are all taken.`,
    );
  }

  async #place(located: Located): Promise<{ base: string; folder: string }> {
    const { settings, dataDir } = this.#options;
    const base = worktreeFolder(settings().worktreeFolder, dataDir, this.#system);
    const folder = join(
      await futureRealPath(base, this.#system),
      repositoryFolderName(located.root),
    );
    this.#checkPlace(located, folder);
    return { base, folder };
  }

  #checkPlace(located: Located, folder: string) {
    const { projects } = this.#options;
    if (isInsideHostFolder(folder, located.root)) {
      throw new MethodError(
        errorCode.notAllowed,
        "The worktree folder is inside this repository's working tree, so a worktree cannot go there. Choose another worktree folder in the settings.",
      );
    }
    for (const path of projects.paths()) {
      if (isInsideHostFolder(folder, path)) {
        throw new MethodError(
          errorCode.notAllowed,
          "The worktree folder is inside a folder that you added, so a worktree cannot go there. Choose another worktree folder in the settings.",
        );
      }
    }
  }

  async #plan(
    params: WorktreeCreation,
    located: Located,
    place: { base: string; folder: string },
    branch: string,
    commit: string,
  ): Promise<PlannedWorktree> {
    await prepareWorktreeFolders(place);
    if (!(await lstat(place.folder)).isDirectory()) {
      throw new MethodError(
        errorCode.gitFailed,
        "Something other than a folder is at this repository's place in the worktree folder.",
      );
    }
    const repositoryId = await fileIdentity(located.common);
    if (!repositoryId) throw new MethodError(errorCode.notARepository, notARepositoryMessage);
    const name = branchFolderName(branch);
    for (const candidate of suffixed(name)) {
      const folder = join(place.folder, candidate);
      if ((await exists(folder)) || this.#options.held.folder(folder)) continue;
      const plan = {
        id: params.id,
        folder,
        branch,
        repository: located.common,
        sessionFolder: join(folder, located.sessionPath),
        commit,
      };
      await params.planned?.(plan, repositoryId);
      return plan;
    }
    throw new MethodError(
      errorCode.gitFailed,
      `The worktree folder is full of folders named ${name}, up to ${name}-99.`,
    );
  }

  #makeBranch(budget: Budget, located: Located, plan: PlannedWorktree): Promise<GitOutput> {
    return budget.git({
      cwd: located.root,
      args: ["branch", "--no-track", "--end-of-options", plan.branch, plan.commit],
      maxStdout: maxSmallOutputBytes,
      overflow: "drop",
    });
  }

  async #addWorktree(
    budget: Budget,
    located: Located,
    plan: PlannedWorktree,
    { check, restoring }: { check?: () => void; restoring?: boolean },
  ): Promise<void> {
    const { folder } = plan;
    const folders = [...located.folders, ...hiddenFolders(folder)];
    // Git writes the lock's reason before it makes the folder, so it tells whose worktree this is
    // until the mark is written.
    const added = await budget.git(
      {
        cwd: located.root,
        args: [
          "worktree",
          "add",
          "--lock",
          "--reason",
          lockReason(plan.id),
          ...(restoring ? ["--no-guess-remote"] : []),
          "--end-of-options",
          folder,
          plan.branch,
        ],
        maxStdout: maxSmallOutputBytes,
        overflow: "drop",
      },
      { ms: addTimeLimitMs, timedOut: addTimedOut },
    );
    checkExit(added, { folders });
    const owned = this.#system.windows ? await this.#ownership(budget, plan) : undefined;
    const record = owned ? owned.record : await findRecord(plan);
    if (owned && (!owned.linked || owned.lock !== lockReason(plan.id))) throw blocked(plan.folder);
    if (record === null) {
      throw new MethodError(errorCode.gitFailed, "Git kept no record of the new worktree.");
    }
    check?.();
    if (restoring) {
      const { branch, commit } = plan;
      if (hostPathKey(await realpath(folder)) !== hostPathKey(folder))
        throw new MethodError(
          errorCode.conflict,
          "The original worktree path now goes through a link.",
        );
      const head = await budget.git({
        cwd: folder,
        args: ["symbolic-ref", "-q", "--no-recurse", "HEAD"],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      });
      if (
        head.code !== 0 ||
        outputLines(head.stdout, 1)[0] !== `refs/heads/${branch}` ||
        (await commitAt(budget, folder, "HEAD")) !== commit
      )
        throw new MethodError(
          errorCode.gitFailed,
          "The restored worktree or its branch could not be verified.",
        );
    }
    await writeFile(
      join(record, markFile),
      plan.id,
      this.#system.windows || restoring ? { flag: "wx" } : undefined,
    );
    const unlocked = await budget.git({
      cwd: located.root,
      args: ["worktree", "unlock", "--end-of-options", folder],
      maxStdout: maxSmallOutputBytes,
      overflow: "drop",
    });
    checkExit(unlocked, { folders });
  }

  #cleanUpBudget(): Budget {
    return this.#budget(cleanUpTimeLimitMs, "The clean-up did not finish within 60 seconds.");
  }

  async #undo(
    budget: Budget,
    located: Located,
    plan: RollBackPlan,
    confirm?: (admin?: string) => Promise<void>,
  ): Promise<void> {
    this.#local(plan);
    const owned = this.#system.windows ? await this.#ownership(budget, plan) : undefined;
    if (plan.rename && (owned ? owned.linked && owned.marked : await linkedRecord(plan))) {
      const head = await budget.git({
        cwd: plan.folder,
        args: ["symbolic-ref", "-q", "--no-recurse", "HEAD"],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      });
      const ref = head.code === 0 ? outputLines(head.stdout, 1)[0] : undefined;
      const branch = ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined;
      const { original } = plan.rename;
      if (original !== undefined || (branch && branch !== plan.branch)) {
        if (!branch || (await commitAt(budget, plan.folder, "HEAD")) !== plan.commit)
          throw folderLeft();
        if (original !== undefined) {
          if (branch !== original && branch !== plan.branch) throw folderLeft();
        } else if (
          ![...suffixed(branchFolderName(branch))].includes(basename(plan.folder)) ||
          (await branchTip(budget, located, plan.branch)) !== null ||
          !(await directBranch(budget.run, located.root, branch))
        )
          throw folderLeft();
        plan.rename.resolve(branch);
        plan = { ...plan, branch };
      }
    } else if (plan.rename?.original !== undefined) throw folderLeft();
    const { folder, branch, commit } = plan;
    if (confirm && (await exists(folder))) throw folderLeft();
    const canRemove = async () => {
      const record = owned ? owned.record : await findRecord(plan);
      if (record === null || !(owned ? owned.linked : await linksTo(folder, record))) return false;
      const interrupted =
        (owned !== undefined || plan.recoveryProject !== undefined) &&
        !(await exists(join(record, "index"))) &&
        (owned !== undefined || (await exists(join(record, "index.lock")))) &&
        !(await exists(join(record, markFile))) &&
        (owned ? owned.lock : (await readLock(record))?.reason.trim()) === lockReason(plan.id);
      if ((await checkRecord(budget, located.root, record, branch, commit, interrupted)) !== null)
        throw folderLeft();
      if (plan.recoveryProject !== undefined) {
        if (await exists(join(record, "modules"))) throw folderLeft();
        const tree = await budget.git({
          cwd: folder,
          args: ["ls-tree", "-rz", "HEAD"],
          maxStdout: maxStatusOutputBytes,
          overflow: "fail",
        });
        if (tree.code !== 0) throw folderLeft();
        for (const line of nulRecords(tree.stdout)) {
          if (!line.toString("ascii", 0, 7).startsWith("160000 ")) continue;
          const path = decodePath(line.subarray(line.indexOf(9) + 1));
          if (!path) throw folderLeft();
          const sub = join(folder, path);
          if ((await exists(sub)) && (!(await isFolder(sub)) || !(await isEmptyFolder(sub))))
            throw folderLeft();
        }
      }
      if (interrupted) await checkInitialCheckout(budget, folder, commit, this.#system);
      else if (plan.recoveryProject !== undefined) {
        const { output, tracked } = await this.#readStatus(budget, folder, located.folders, true);
        if (tracked.stdout.length) throw folderLeft();
        const ignored = new Set<string>();
        for (const line of nulRecords(output.stdout)) {
          if (owned && line.toString("ascii", 0, 5) === "1 .D ") continue;
          if (line[0] !== 0x21) throw folderLeft();
          ignored.add(line.subarray(2).toString("latin1"));
        }
        if (ignored.size) {
          await this.#ignoredChanged(
            budget,
            located,
            plan.recoveryProject,
            plan,
            located.folders,
            createHash("sha256"),
            ignored,
          );
          if (ignored.size) throw folderLeft();
        }
      }
      return true;
    };
    if (owned) {
      if (owned.folder && !owned.linked) throw blocked(folder);
      if (owned.record) {
        const record = owned.record;
        const verify = async () => {
          const current = await this.#ownership(budget, plan);
          if (
            JSON.stringify(current) !== JSON.stringify(owned) ||
            (current.lock !== null && current.lock !== lockReason(plan.id))
          )
            throw blocked(folder);
          if (confirm) await confirm(record);
          else if (owned.linked) {
            if (!(await canRemove())) throw blocked(folder);
          } else if ((await checkRecord(budget, located.root, record, branch, commit)) !== null)
            throw blocked(folder);
          return true;
        };
        await verify();
        await this.#removal(budget, folder).remove(owned, verify);
      }
    } else {
      if (!confirm && (await canRemove())) {
        const removed = await budget.git({
          cwd: located.root,
          args: ["worktree", "remove", "--force", "--force", "--end-of-options", folder],
          maxStdout: maxSmallOutputBytes,
          overflow: "drop",
        });
        if (removed.code !== 0) {
          if (await canRemove()) await removeFolderTree(folder).catch(() => {});
          if (await exists(folder)) throw folderLeft();
        }
      }
      const record = await findRecord(plan);
      if (record !== null) {
        if (confirm) await confirm(record);
        else if (
          (await removalRecord(plan)) !== null ||
          (await checkRecord(budget, located.root, record, branch)) !== null
        )
          throw folderLeft();
        await removeFolderTree(record).catch(() => {});
      }
      if (!confirm) await rmdir(folder).catch(() => {});
      if ((record !== null && (await exists(record))) || (await isEmptyFolder(folder))) {
        throw folderLeft();
      }
    }
    const tip = await branchTip(budget, located, branch);
    if (tip === null) return;
    const kept =
      tip === commit ? await this.#branchUse(budget, located, plan, false) : "it moved on";
    if (kept !== null) {
      if (confirm) throw folderLeft();
      return this.#logKept(plan, kept);
    }
    const deletion = await branchDeletion(budget.run, located.root, branch, commit, false);
    await confirm?.();
    if (!deletion) return this.#logKept(plan, "its deletion could not be verified");
    await budget.git(deletion);
    if ((await branchTip(budget, located, branch)) === commit) {
      throw new MethodError(errorCode.gitFailed, "The worktree's branch could not be deleted.");
    }
  }

  async #branchUse(
    budget: Budget,
    located: Located,
    worktree: WorktreeRecord,
    own: boolean,
    restoring = false,
  ): Promise<string | null> {
    const { id, folder, branch, repository } = worktree;
    if (this.#options.held.branch(repository, branch, id)) return "another session holds it";
    const output = await budget.git({
      cwd: located.root,
      args: ["worktree", "list", "--porcelain"],
      maxStdout: maxListingBytes,
      overflow: "fail",
    });
    checkExit(output, { folders: located.folders });
    let at = "";
    for (const line of output.stdout.toString("utf8").split("\n")) {
      if (line.startsWith("worktree ")) {
        at = line.slice("worktree ".length);
        if (restoring && hostPathKey(at) === hostPathKey(folder))
          throw new MethodError(
            errorCode.conflict,
            "Git already has a worktree registered at the original path.",
          );
      }
      if (
        line === `branch refs/heads/${branch}` &&
        !(own && hostPathKey(at) === hostPathKey(folder))
      ) {
        return "it is checked out in another worktree";
      }
    }
    return null;
  }

  #logKept(worktree: WorktreeRecord, reason: string): void {
    this.#options.log(`Kept the branch of the worktree ${worktree.id}: ${reason}`);
  }

  async #cleanUp(located: Located, plan: PlannedWorktree): Promise<boolean> {
    try {
      await this.#undo(this.#cleanUpBudget(), located, plan);
      return true;
    } catch (error) {
      this.#options.log(
        `The clean-up after a failed worktree add ended with ${error instanceof MethodError ? error.code : errorCode.internal}`,
      );
      return false;
    }
  }

  async #copy(
    located: Located,
    target: string,
    project: string,
    { check, copied, measured }: Pick<WorktreeCreation, "check" | "copied" | "measured">,
    run?: Run,
  ): Promise<CopyResult> {
    const { files, clock, log, projects, runGit } = this.#options;
    const ignored = ignoredIn(
      run ??
        ((command) =>
          runGit({ ...command, check, startedAt: clock.now(), timeLimitMs: readTimeLimitMs })),
      located.folder,
      located.folders,
    );
    const before = clock.now();
    try {
      const entries = projects.worktreeSettings(project).copyIgnored;
      const { unreadable, ...result } = await copyIgnored({
        check,
        copied,
        ...(run && { protectedFolders: [this.#options.dataDir, located.common, located.gitDir] }),
        files,
        clock,
        log,
        source: located.folder,
        target,
        entries,
        ignored,
      });
      if (entries.length) {
        const elapsedMs = Math.max(0, clock.now() - before);
        const problems = [];
        if (result.limit)
          problems.push(`Copying stopped at the ${copyLimits[result.limit]} limit.`);
        if (unreadable) problems.push("Some matching files could not be read or written.");
        if (problems.length)
          measured?.({ kind: "copy", state: "failed", elapsedMs, reason: problems.join(" ") });
        else if (result.files) measured?.({ kind: "copy", state: "succeeded", elapsedMs });
        else
          measured?.({
            kind: "copy",
            state: "skipped",
            elapsedMs,
            reason: result.skippedCount
              ? "Matching paths were skipped."
              : "No matching files were found.",
          });
      }
      return result;
    } catch (error) {
      measured?.({
        kind: "copy",
        state: "failed",
        elapsedMs: Math.max(0, clock.now() - before),
        reason: "Copying files stopped.",
      });
      log(
        `Copying ignored files into a new worktree stopped with ${error instanceof MethodError ? error.code : errorCode.internal}`,
      );
      return { files: 0, bytes: 0, skipped: [], skippedCount: 0, limit: null };
    }
  }

  async #inspect(
    budget: Budget,
    worktree: WorktreeRecord,
    owned?: ReturnType<typeof windowsOwnership>,
  ): Promise<{ gitDir: string; record: string } | null> {
    const ownership =
      owned ?? (this.#system.windows ? await this.#ownership(budget, worktree) : undefined);
    const record = ownership
      ? ownership.linked && ownership.marked
        ? ownership.record
        : null
      : await removalRecord(worktree);
    if (record === null) return null;
    const repository = await this.#options.targets.repository(
      budget.run,
      worktree.folder,
      this.#system,
    );
    if (
      ownership &&
      (!repository ||
        hostPathKey(repository.gitDir) !== hostPathKey(record) ||
        hostPathKey(repository.root) !== hostPathKey(worktree.folder))
    )
      throw blocked(worktree.folder);
    if (repository === null || hostPathKey(repository.root) !== hostPathKey(worktree.folder))
      return null;
    return { gitDir: repository.gitDir, record };
  }

  async #check(
    outer: Budget,
    located: Located,
    project: string,
    worktree: WorktreeRecord,
  ): Promise<WorktreeCheck> {
    if (hostPathKey(located.common) !== hostPathKey(worktree.repository)) {
      throw new MethodError(
        errorCode.notFound,
        "This worktree belongs to a different Git repository. Check that you chose the right folder.",
      );
    }
    const budget = outer.within(
      checkTimeLimitMs,
      timedOut("The check did not finish within 60 seconds."),
    );
    const hash = createHash("sha256");
    const folders = [...located.folders, ...hiddenFolders(worktree.folder)];
    const owned = this.#system.windows ? await this.#ownership(outer, worktree) : undefined;
    if (owned) {
      budget.removal = outer.removal;
      hash.update(JSON.stringify(owned));
    }
    const inspected = await this.#inspect(budget, worktree, owned);
    const present = inspected !== null;
    const empty = (): ListedPaths => ({ count: 0, paths: [] });
    let changed = empty();
    let untracked = empty();
    let ignoredChanged = empty();
    let operation: GitOperation | null = null;
    let head: string | null = null;
    if (present) {
      ({ changed, untracked } = await this.#status(budget, worktree.folder, folders, hash));
      ignoredChanged = await this.#ignoredChanged(
        budget,
        located,
        project,
        worktree,
        folders,
        hash,
      );
      operation = await readOperation(budget.run, worktree.folder, folders, this.#system);
      head = await commitAt(budget, worktree.folder, "HEAD");
    }
    const record = owned
      ? owned.record
      : (inspected?.record ?? (await findRecord(worktree, this.#system)));
    if (!present && record !== null) {
      operation = await checkRecord(budget, located.root, record, worktree.branch);
    }
    const locked = owned
      ? owned.lock === null
        ? null
        : { reason: cleanText(Buffer.from(owned.lock), maxLockReasonCharacters) }
      : record === null
        ? null
        : await readLock(record);
    const submodules = record !== null && (await isFolder(join(record, "modules")));
    const tip = await branchTip(budget, located, worktree.branch);
    const unpushed = await this.#unpushed(
      budget,
      present ? worktree.folder : located.root,
      [...(present ? ["HEAD"] : []), ...(tip === null ? [] : [`refs/heads/${worktree.branch}`])],
      worktree.branch,
      folders,
    );
    const fields = {
      present,
      changed,
      untracked,
      ignoredChanged,
      unpushed,
      operation,
      locked,
      submodules,
      branch: {
        name: worktree.branch,
        tip,
        delete:
          tip !== null &&
          unpushed.count === 0 &&
          !unpushed.more &&
          (await directBranch(budget.run, located.root, worktree.branch)) &&
          (await this.#branchUse(budget, located, worktree, record !== null)) === null,
      },
      head,
    };
    hash.update(JSON.stringify(fields));
    return { ...fields, fingerprint: hash.digest("hex") };
  }

  async #readStatus(
    budget: Budget,
    folder: string,
    folders: readonly string[],
    includeIgnored: boolean,
  ) {
    const output = await budget.git({
      cwd: folder,
      args: [
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        ...(includeIgnored ? ["--ignored"] : []),
        "--no-renames",
        "--ignore-submodules=none",
      ],
      maxStdout: maxStatusOutputBytes,
      overflow: "cut",
    });
    if (output.cut) throw new MethodError(errorCode.tooLarge, tooManyChangesMessage);
    checkExit(output, { folders });
    const tracked = await budget.git({
      cwd: folder,
      args: ["ls-files", "-v", "-z"],
      filterStdout: hiddenTrackedRecords(folder),
      maxStdout: maxStatusOutputBytes,
      overflow: "cut",
    });
    if (tracked.cut) throw new MethodError(errorCode.tooLarge, tooManyChangesMessage);
    checkExit(tracked, { folders });
    return { output, tracked };
  }

  async #status(
    budget: Budget,
    folder: string,
    folders: readonly string[],
    hash: Hash,
  ): Promise<{ changed: ListedPaths; untracked: ListedPaths }> {
    const { output, tracked } = await this.#readStatus(budget, folder, folders, false);
    const hidden = new Map<string, Buffer>();
    for (const record of nulRecords(tracked.stdout)) {
      const path = record.subarray(2);
      hidden.set(path.toString("latin1"), record);
    }
    const changed = new PathList();
    const untracked = new PathList();
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const { stdout } = output;
    let start = 0;
    const next = (): Buffer | undefined => {
      const end = stdout.indexOf(0, start);
      if (end === -1) return undefined;
      const record = stdout.subarray(start, end);
      start = end + 1;
      return record;
    };
    for (let record = next(); record !== undefined; record = next()) {
      const type = record[0];
      hash.update(record).update("\0");
      let path: Buffer | undefined;
      if (type === 0x31) path = afterFields(record, 8);
      else if (type === 0x32) {
        path = afterFields(record, 9);
        next();
      } else if (type === 0x75) path = afterFields(record, 10);
      else if (type === 0x3f) path = record.subarray(2);
      if (path === undefined) continue;
      if (type === 0x3f) {
        if (path.at(-1) === 0x2f)
          throw new MethodError(errorCode.gitFailed, incompleteCheckMessage);
        untracked.add(path);
      } else {
        hidden.delete(path.toString("latin1"));
        changed.add(path);
        // Git reports replacements separately for both staged and unstaged deletions.
        if ((type === 0x31 || type === 0x32) && record.toString("ascii", 2, 4).includes("D"))
          continue;
      }
      await this.#hashFile(budget, hash, folder, path, buffer);
    }
    for (const record of hidden.values()) {
      const path = record.subarray(2);
      changed.add(path);
      hash.update(record).update("\0");
      await this.#hashFile(budget, hash, folder, path, buffer);
    }
    return { changed: changed.listed(), untracked: untracked.listed() };
  }

  async #hashFile(
    budget: Budget,
    hash: Hash,
    folder: string,
    path: Buffer,
    buffer: Buffer,
  ): Promise<void> {
    const { files, clock } = this.#options;
    if (this.#system.windows) {
      const name = decodePath(path);
      if (!name) throw blocked(folder);
      const removal = this.#removal(budget, folder);
      const digest = await removal.attempt(() =>
        optionalEntry(
          () => this.#windowsFiles.open(join(folder, name), "read"),
          (file) => {
            if (file.kind === "unknown") throw blocked(folder);
            if (file.kind !== "file") return [file.kind, file.identity, file.change].join("/");
            const contents = createHash("sha256");
            for (;;) {
              budget.signal?.throwIfAborted();
              if (clock.now() >= budget.end) throw budget.timedOut();
              const size = file.read(buffer);
              if (!size) break;
              contents.update(buffer.subarray(0, size));
            }
            return contents.digest("hex");
          },
        ),
      );
      hash.update(digest ?? "missing").update("\0");
      return;
    }
    const full = Buffer.concat([Buffer.from(folder + "/"), path]);
    if (clock.now() >= budget.end) throw budget.timedOut();
    try {
      const stat = await lstat(full).catch((error: unknown) => {
        if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR"))
          return null;
        throw error;
      });
      if (stat === null) {
        hash.update("missing\0");
        return;
      }
      hash.update(String(stat.mode)).update("\0");
      if (stat.isSymbolicLink()) {
        hash.update(await readlink(full, { encoding: "buffer" })).update("\0");
        return;
      }
      if (!stat.isFile()) return;
      const file = await files.open(full);
      try {
        if (!(await file.realPath()).equals(full) || (await file.stat()).kind !== "file")
          throw new MethodError(errorCode.gitFailed, incompleteCheckMessage);
        const contents = createHash("sha256");
        for (let position = 0; ;) {
          if (clock.now() >= budget.end) throw budget.timedOut();
          const read = await file.read(buffer, 0, buffer.length, position);
          if (read === 0) break;
          contents.update(buffer.subarray(0, read));
          position += read;
        }
        hash.update(contents.digest());
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error instanceof MethodError || !isSystemError(error)) throw error;
      throw new MethodError(errorCode.gitFailed, incompleteCheckMessage);
    }
  }

  async #ignoredChanged(
    budget: Budget,
    located: Located,
    project: string,
    worktree: WorktreeRecord,
    folders: readonly string[],
    hash: Hash,
    unmatched?: Set<string>,
  ): Promise<ListedPaths> {
    const { files, clock, projects } = this.#options;
    if (this.#system.windows && !projects.worktreeSettings(project).copyIgnored.length)
      return { count: 0, paths: [] };
    const session = join(worktree.folder, located.sessionPath);
    const prefix = located.sessionPath === "" ? "" : `${located.sessionPath}/`;
    const visited: Buffer[] = [];
    const result = await changedIgnored({
      files,
      clock,
      deadline: budget.end,
      worktree: session,
      project: located.folder,
      entries: projects.worktreeSettings(project).copyIgnored,
      ignored: ignoredIn(budget.run, session, folders),
      matched: (path) =>
        unmatched?.delete(Buffer.from(prefix).toString("latin1") + path.toString("latin1")),
      visit: (path) => visited.push(path),
    });
    if (!result.complete) throw new MethodError(errorCode.tooLarge, tooManyIgnoredMessage);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (const path of visited.sort((a, b) => Buffer.compare(a, b))) {
      hash.update("ignored\0").update(path).update("\0");
      await this.#hashFile(budget, hash, session, path, buffer);
    }
    return { count: result.count, paths: result.paths.map((path) => `${prefix}${path}`) };
  }

  async #unpushed(
    budget: Budget,
    cwd: string,
    revisions: readonly string[],
    branch: string,
    folders: readonly string[],
  ): Promise<WorktreeCheck["unpushed"]> {
    if (revisions.length === 0) return { count: 0, more: false, commits: [] };
    const elsewhere = ["--not", `--exclude=${branch}`, "--branches", "--remotes"];
    const counted = await budget.git({
      cwd,
      args: [
        "rev-list",
        "--count",
        `--max-count=${maxUnpushedCounted + 1}`,
        ...revisions,
        ...elsewhere,
      ],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(counted, { folders });
    const count = Number(outputLines(counted.stdout, 1)[0] ?? Number.NaN);
    if (!Number.isInteger(count)) {
      throw new MethodError(errorCode.gitFailed, "Git gave a count the server cannot read.");
    }
    const listed = await budget.git({
      cwd,
      args: [
        "log",
        "--no-show-signature",
        "--encoding=UTF-8",
        "-z",
        "--format=%h%x00%s",
        `--max-count=${maxUnpushedListed}`,
        ...revisions,
        ...elsewhere,
      ],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(listed, { folders });
    const fields = nulRecords(Buffer.concat([listed.stdout, Buffer.from([0])]));
    const commits: { id: string; subject: string }[] = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      commits.push({
        id: (fields[index] ?? Buffer.alloc(0)).toString("latin1"),
        subject: cleanText(fields[index + 1] ?? Buffer.alloc(0), maxSubjectCharacters),
      });
    }
    return {
      count: Math.min(count, maxUnpushedCounted),
      more: count > maxUnpushedCounted,
      commits,
    };
  }

  async #removeInTurn(
    outer: Budget,
    located: Located,
    project: string,
    worktree: WorktreeRecord,
    options: RemovalOptions,
  ): Promise<RemovalResult> {
    const check = await this.#check(outer, located, project, worktree);
    if (check.fingerprint !== options.fingerprint) return { removed: false, check };
    if (check.locked !== null) {
      throw new MethodError(
        errorCode.notAllowed,
        check.locked.reason === ""
          ? "Git has this worktree locked, so it is not removed. Unlock it in a terminal first."
          : `Git has this worktree locked, so it is not removed: ${check.locked.reason}`,
      );
    }
    if (check.submodules) throw new MethodError(errorCode.notAllowed, submodulesMessage);
    if (check.operation !== null) {
      throw new MethodError(
        errorCode.operationInProgress,
        `A ${check.operation} is in progress in this worktree, so it is not removed. Finish or abort it in a terminal, or ask the agent to.`,
      );
    }
    const { cleanup } = options;
    if (cleanup && !(await cleanup.confirm(check))) return { removed: false, check };
    if (options.close !== undefined) {
      if (cleanup) {
        cleanup.window.check();
        await cleanup.window.read(options.close());
      } else await options.close();
      const closed = await this.#check(outer, located, project, worktree);
      if (
        closed.fingerprint !== options.fingerprint ||
        (cleanup && !(await cleanup.confirm(closed)))
      )
        return { removed: false, check: closed };
    }
    const recheck = () => this.#check(outer, located, project, worktree);
    const owned = this.#system.windows ? await this.#ownership(outer, worktree) : undefined;
    if (cleanup && check.branch.tip) options.remember?.(check.branch.tip);
    const refused = await this.#removeWorktree(
      outer,
      located,
      worktree,
      check,
      recheck,
      cleanup,
      owned,
    );
    if (refused !== null) return { removed: false, check: refused };
    const { tip } = check.branch;
    return {
      removed: true,
      branchDeleted:
        (!owned || owned.marked) &&
        tip !== null &&
        (check.branch.delete || options.deleteUnpushed) &&
        (await this.#deleteBranch(outer, located, worktree, tip, options).catch(
          (error: unknown) => {
            if ((!cleanup && !owned) || !(error instanceof MethodError)) throw error;
            return false;
          },
        )),
      folderLeft: await exists(worktree.folder),
    };
  }

  async #removeWorktree(
    budget: Budget,
    located: Located,
    worktree: WorktreeRecord,
    check: WorktreeCheck,
    recheck: () => Promise<WorktreeCheck>,
    cleanup: RemovalOptions["cleanup"],
    owned: ReturnType<typeof windowsOwnership> | undefined,
  ): Promise<WorktreeCheck | null> {
    const { present } = check;
    if (owned) {
      let current = check;
      const verify = async () => {
        current = await recheck();
        if (current.fingerprint !== check.fingerprint) return false;
        if (cleanup && ((!present && owned.folder) || !(await cleanup.confirm(current))))
          return false;
        if (owned.record && !owned.marked) throw blocked(worktree.folder);
        if (
          present !== owned.linked ||
          JSON.stringify(owned) !== JSON.stringify(await this.#ownership(budget, worktree))
        )
          throw blocked(worktree.folder);
        if (present && owned.record) {
          if (await exists(join(owned.record, "index.lock"))) throw blocked(worktree.folder, true);
          if (!(await exists(join(owned.record, "index")))) throw blocked(worktree.folder);
          if (
            !current.head ||
            (current.head !== current.branch.tip &&
              !(await otherBranch(budget.run, located.root, "", current.head)))
          )
            throw blocked(worktree.folder);
          const staged = await budget.git({
            cwd: worktree.folder,
            args: ["diff-index", "--cached", "--quiet", "HEAD", "--"],
            maxStdout: 0,
            overflow: "fail",
          });
          if (staged.code === 1)
            throw new MethodError(
              errorCode.gitFailed,
              "Staged changes remain in " +
                worktree.folder +
                ". Commit or unstage them and try again.",
            );
          if (staged.code !== 0) throw blocked(worktree.folder);
        }
        return true;
      };
      if (!owned.record) return (await verify()) && (!cleanup || cleanup.ready()) ? null : current;
      const done = await this.#removal(budget, worktree.folder).remove(
        owned,
        verify,
        cleanup ? () => cleanup.ready() : undefined,
      );
      return done ? null : current;
    }
    const folders = [...located.folders, ...hiddenFolders(worktree.folder)];
    const asChecked = async () => ((await removalRecord(worktree)) !== null) === present;
    const remove = (force: boolean) =>
      budget.git(
        {
          cwd: located.root,
          args: [
            "worktree",
            "remove",
            ...(force ? ["--force"] : []),
            "--end-of-options",
            worktree.folder,
          ],
          maxStdout: maxSmallOutputBytes,
          overflow: "drop",
        },
        { ms: removeTimeLimitMs, timedOut: budget.timedOut },
      );
    if (
      cleanup &&
      present &&
      (await realpath(worktree.folder).catch(() => null)) !== worktree.folder
    )
      return check;
    if (!(await asChecked())) return cleanup ? check : recheck();
    if (!present) {
      const there = await exists(worktree.folder);
      const record = await findRecord(worktree, this.#system);
      if (cleanup && (there || (await exists(worktree.folder)) || !cleanup.ready())) return check;
      if (record === null) return null;
      if ((await checkRecord(budget, located.root, record, worktree.branch)) !== null)
        return recheck();
      // Git refuses to remove a worktree whose folder is there without its `.git` file, and has no
      // command that clears its record of one alone.
      if (there) {
        await removeRecord(record);
        return null;
      }
    }
    if (cleanup && !cleanup.ready()) return check;
    const gone = async () =>
      cleanup && !(await exists(worktree.folder)) && (await findRecord(worktree)) === null;
    let output: GitOutput;
    try {
      output = await remove(false);
    } catch (error) {
      if (error instanceof MethodError && (await gone())) return null;
      throw error;
    }
    if (output.code !== 0 && (await gone())) return null;
    if (output.code !== 0 && output.stderr.includes(gitSubmodulesRefusal)) {
      throw new MethodError(errorCode.notAllowed, submodulesMessage);
    }
    if (output.code !== 0 && output.stderr.includes(gitUncleanRefusal)) {
      if (cleanup) return check;
      const current = await recheck();
      if (current.fingerprint !== check.fingerprint) return current;
      if (!(await asChecked())) return recheck();
      output = await remove(true);
    }
    checkExit(output, { folders });
    return null;
  }

  async #deleteBranch(
    budget: Budget,
    located: Located,
    worktree: WorktreeRecord,
    tip: string,
    { cleanup, deleteUnpushed }: RemovalOptions,
  ): Promise<boolean> {
    const { branch } = worktree;
    const kept = await this.#branchUse(budget, located, worktree, false);
    if (kept !== null) {
      this.#logKept(worktree, kept);
      return false;
    }
    const ref = "refs/heads/" + branch;
    const cwd = located.root;
    const deletion = await branchDeletion(
      budget.run,
      cwd,
      branch,
      tip,
      deleteUnpushed && !this.#system.windows,
    );
    if (!deletion) return false;
    let deleted: GitOutput;
    try {
      deleted = await budget.git(deletion);
    } catch (error) {
      if (!cleanup || !(error instanceof MethodError)) throw error;
      return this.#branchGone(cwd, ref);
    }
    if (deleted.code !== 0) {
      if (cleanup && (await this.#branchGone(cwd, ref))) return true;
      this.#logKept(worktree, "it moved on, or Git could not delete it");
      return false;
    }
    await budget
      .git({
        cwd: located.root,
        args: ["config", "--remove-section", `branch.${branch}`],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
      })
      .catch((error: unknown) => {
        if (!cleanup) throw error;
      });
    return true;
  }

  async #branchGone(cwd: string, ref: string) {
    const { runGit, clock } = this.#options;
    const result = await runGit({
      cwd,
      args: ["show-ref", "--verify", "--quiet", ref],
      localOnly: true,
      startedAt: clock.now(),
      timeLimitMs: 1000,
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    return result.code === 1;
  }
}

export async function directBranch(run: Run, cwd: string, branch: string) {
  const result = await run({
    cwd,
    args: ["symbolic-ref", "-q", "refs/heads/" + branch],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  return result.code === 1;
}

export async function branchDeletion(
  run: Run,
  cwd: string,
  branch: string,
  tip: string,
  deleteUnpushed: boolean,
) {
  const ref = "refs/heads/" + branch;
  try {
    if (!(await directBranch(run, cwd, branch))) return;
    const verify = deleteUnpushed ? "" : await otherBranch(run, cwd, ref, tip);
    if (verify === undefined) return;
    return {
      cwd,
      args: ["update-ref", "--stdin", "-z"],
      input: Buffer.from(verify + "option no-deref\0delete " + ref + "\0" + tip + "\0"),
      maxStdout: maxSmallOutputBytes,
      overflow: "fail" as const,
    };
  } catch (error) {
    if (!(error instanceof MethodError)) throw error;
  }
}

async function otherBranch(run: Run, cwd: string, ref: string, tip: string) {
  const output = await run({
    cwd,
    args: [
      "for-each-ref",
      "--contains=" + tip,
      "--format=%(objectname)%00%(refname)%00%(symref)",
      "refs/heads/",
      "refs/remotes/",
    ],
    maxStdout: maxListingBytes,
    overflow: "fail",
  });
  if (output.code !== 0 || output.cut) return;
  const listing = decodeLine(output.stdout);
  if (!listing?.endsWith("\n")) return;
  for (const line of listing.split("\n")) {
    const [id, name, symbolic, ...rest] = line.split("\0");
    if (!name || name === ref || symbolic !== "" || rest.length || !id || !commitId.test(id))
      continue;
    if (name.startsWith("refs/heads/") || name.startsWith("refs/remotes/"))
      return "verify " + name + "\0" + id + "\0";
  }
}

class NameCheck {
  omitted = 0;

  keep(bytes: Buffer): string | undefined {
    const name = bytes.length <= maxBaseNameBytes ? decodeLine(bytes) : undefined;
    if (name === undefined || name === "" || /\p{Cc}/u.test(name)) {
      this.omitted++;
      return undefined;
    }
    return name;
  }
}

class PathList {
  #count = 0;
  #paths: string[] = [];

  add(path: Buffer): void {
    this.#count++;
    if (this.#paths.length === maxCheckPaths) return;
    const text = decodePath(path);
    if (text !== undefined) this.#paths.push(text);
  }

  listed(): ListedPaths {
    return { count: this.#count, paths: this.#paths };
  }
}

function baseRevision(base: WorktreeBase): string {
  if (base.kind === "current") return "HEAD";
  if (base.kind === "local") return `refs/heads/${base.branch}`;
  return `refs/remotes/${base.remote}/${base.branch}`;
}

async function branchTip(budget: Budget, located: Located, branch: string): Promise<string | null> {
  const output = await readCommit(budget, located.root, `refs/heads/${branch}`);
  if (output.code !== noSuchRevisionExit) checkExit(output, { folders: located.folders });
  return commitIn(output);
}

async function commitAt(budget: Budget, cwd: string, revision: string): Promise<string | null> {
  return commitIn(await readCommit(budget, cwd, revision));
}

function readCommit(budget: Budget, cwd: string, revision: string): Promise<GitOutput> {
  return budget.git({
    cwd,
    args: ["rev-parse", "-q", "--verify", `${revision}^{commit}`],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
}

function commitIn(output: GitOutput): string | null {
  const [id] = output.code === 0 ? outputLines(output.stdout, 1) : [];
  return id !== undefined && commitId.test(id) ? id : null;
}

/**
 * Answers from one `ls-files` listing of the ignored files under `cwd`, made on the first call,
 * because `check-ignore` refuses the runner's `--literal-pathspecs`.
 */
function ignoredIn(run: Run, cwd: string, folders: readonly string[]): IgnoredPaths {
  let listing: Promise<ReadonlySet<string>> | undefined;
  const list = async (): Promise<ReadonlySet<string>> => {
    const output = await run({
      cwd,
      args: ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (output.code !== 0) {
      throw new MethodError(errorCode.gitFailed, gitMessage(output.stderr, [], folders));
    }
    return new Set(nulRecords(output.stdout).map((record) => record.toString("latin1")));
  };
  return async (paths) => {
    listing ??= list();
    const listed = await listing;
    const ignored = new Set<string>();
    for (const path of paths) {
      const name = path.toString("latin1");
      if (listed.has(name) || listed.has("./") || ignoredFolder(listed, name)) ignored.add(name);
    }
    return ignored;
  };
}

function ignoredFolder(listed: ReadonlySet<string>, path: string): boolean {
  for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
    if (listed.has(path.slice(0, slash + 1))) return true;
  }
  return false;
}

function hiddenTrackedRecords(folder: string) {
  const root = Buffer.from(folder + "/");
  let tail = Buffer.alloc(0);
  return async (chunk: Buffer) => {
    const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    const end = data.lastIndexOf(0) + 1;
    tail = Buffer.from(data.subarray(end));
    // Git uses lowercase for assume-unchanged and S for skip-worktree.
    const hidden = nulRecords(data).filter((record) =>
      /[a-zS]/.test(record.toString("ascii", 0, 1)),
    );
    const kept: Buffer[] = [];
    for (let from = 0; from < hidden.length; from += 64) {
      const batch = hidden.slice(from, from + 64);
      const present = await Promise.all(
        batch.map((record) =>
          record[0] === 0x53
            ? exists(Buffer.concat([root, record.subarray(2)]))
            : Promise.resolve(true),
        ),
      );
      for (const [i, record] of batch.entries()) {
        if (present[i]) kept.push(record, Buffer.alloc(1));
      }
    }
    return Buffer.concat(kept);
  };
}

function nulRecords(output: Buffer): Buffer[] {
  const records: Buffer[] = [];
  let start = 0;
  for (let end = output.indexOf(0, start); end !== -1; end = output.indexOf(0, start)) {
    records.push(output.subarray(start, end));
    start = end + 1;
  }
  return records;
}

function afterFields(record: Buffer, count: number): Buffer | undefined {
  let start = 0;
  for (let field = 0; field < count; field++) {
    const space = record.indexOf(0x20, start);
    if (space === -1) return undefined;
    start = space + 1;
  }
  return record.subarray(start);
}

function cleanText(bytes: Buffer, max: number): string {
  return Array.from(new TextDecoder().decode(bytes).replace(controlCharacters, ""))
    .slice(0, max)
    .join("")
    .trim();
}

function fitsName(name: string): boolean {
  return byteLength(name) <= maxBaseNameBytes && !/\p{Cc}/u.test(name);
}

function shown(name: string): string {
  return Array.from(name.replace(controlCharacters, "")).slice(0, 200).join("");
}

async function sameRepositoryInode(repository: string, saved: string) {
  const stat = await statAt(repository);
  // The device number in a saved device/inode pair can change when the filesystem is remounted.
  return stat !== null && stat.isDirectory() && saved.endsWith(`/${stat.ino}`);
}

export async function isFolder(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false;
    throw error;
  }
}

async function exists(path: string | Buffer): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

async function futureRealPath(path: string, system: Programs): Promise<string> {
  const missing: string[] = [];
  for (let current = path; ;) {
    try {
      return join(localFolder(await realpath(current), system), ...missing);
    } catch (error) {
      const parent = hostParent(current);
      if (!isSystemError(error) || error.code !== "ENOENT" || parent === null) throw error;
      missing.unshift(hostBasename(current));
      current = parent;
    }
  }
}

async function readSmallFile(path: string, max: number): Promise<Buffer | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(max);
    const { bytesRead } = await handle.read(buffer, 0, max, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readLock(admin: string): Promise<{ reason: string } | null> {
  const bytes = await readSmallFile(join(admin, "locked"), maxLockFileBytes);
  return bytes === null ? null : { reason: cleanText(bytes, maxLockReasonCharacters) };
}

export function lockReason(id: string): string {
  return `Whaleshark is making the worktree ${id}`;
}

export async function findRecord(
  worktree: WorktreeRecord,
  system = programs,
  files = windowsWorktreeFiles,
): Promise<string | null> {
  if (system.windows)
    return windowsOwnership(files, worktree, lockReason(worktree.id), markFile).record;
  const records = join(worktree.repository, "worktrees");
  let folder;
  try {
    folder = await opendir(records, { bufferSize: 256 });
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
  let read = 0;
  for await (const entry of folder) {
    if (++read > maxRecordsRead) break;
    if (!entry.isDirectory()) continue;
    const record = join(records, entry.name);
    const content = async (name: string) =>
      (await readSmallFile(join(record, name), maxRecordFileBytes).catch(() => null))?.toString(
        "utf8",
      );
    const named = (await content("gitdir"))?.trim();
    if (named === undefined || resolve(record, named) !== join(worktree.folder, ".git")) continue;
    const own =
      (await content(markFile)) === worktree.id ||
      (await content("locked"))?.trim() === lockReason(worktree.id);
    return own ? record : null;
  }
  return null;
}

export async function isLinked(
  worktree: WorktreeRecord,
  system = programs,
  files = windowsWorktreeFiles,
): Promise<boolean> {
  if (system.windows)
    return windowsOwnership(files, worktree, lockReason(worktree.id), markFile).linked;
  const record = await findRecord(worktree, system, files);
  return record !== null && linksTo(worktree.folder, record);
}

async function linksTo(folder: string, record: string): Promise<boolean> {
  const link = await readSmallFile(join(folder, ".git"), maxRecordFileBytes).catch(() => null);
  const named = /^gitdir: (.+)\n?$/.exec(link?.toString("utf8") ?? "")?.[1];
  if (named === undefined) return false;
  return (await realpath(resolve(folder, named)).catch(() => undefined)) === record;
}

function branchExists(branch: string): MethodError {
  return new MethodError(errorCode.branchExists, `A branch is already named ${shown(branch)}.`);
}

function folderLeft(): MethodError {
  return new MethodError(errorCode.gitFailed, "The worktree's folder could not be removed.");
}

async function removalRecord(worktree: WorktreeRecord): Promise<string | null> {
  try {
    return await linkedRecord(worktree, undefined, "removal");
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw new MethodError(errorCode.gitFailed, incompleteCheckMessage);
  }
}

async function checkInitialCheckout(
  budget: Budget,
  folder: string,
  commit: string,
  system: Programs,
  restoreIndexIn?: string,
) {
  const temp = await mkdtemp(join(tmpdir(), "whaleshark-checkout-"));
  try {
    const git = async (...args: string[]) => {
      const result = await budget.git({
        cwd: folder,
        indexFile: join(temp, "index"),
        localOnly: true,
        args: ["-c", "core.hooksPath=" + temp, "-c", "core.splitIndex=false", ...args],
        maxStdout: maxStatusOutputBytes,
        overflow: "fail",
      });
      if (result.code !== 0) throw folderLeft();
      return result.stdout;
    };
    await git("read-tree", commit);
    const status = await git(
      "status",
      "--porcelain=v1",
      "-z",
      "--ignored",
      "--untracked-files=all",
      "--ignore-submodules=none",
      "--no-renames",
    );
    // Git lists files that checkout had not yet written as unstaged deletions.
    const missing = nulRecords(status);
    if (missing.some((line) => line.toString("ascii", 0, 3) !== " D ")) throw folderLeft();
    if (restoreIndexIn) {
      const indexFile = join(temp, "index");
      if (missing.length) {
        const result = await budget.git({
          cwd: folder,
          indexFile,
          localOnly: true,
          args: ["checkout-index", "-z", "--stdin"],
          input: Buffer.concat(missing.flatMap((line) => [line.subarray(3), Buffer.from([0])])),
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
        });
        if (result.code !== 0) throw folderLeft();
      }
      await copyFile(indexFile, join(restoreIndexIn, "index"), constants.COPYFILE_EXCL);
    }
  } finally {
    if (system.windows) {
      for (const name of ["index", "index.lock"]) {
        const path = join(temp, name);
        if (await exists(path)) await unlink(path);
      }
      await rmdir(temp);
    } else await removeFolderTree(temp);
  }
}

async function checkRecord(
  budget: Budget,
  root: string,
  record: string,
  branch: string,
  originalCommit?: string,
  interrupted = false,
): Promise<GitOperation | null> {
  for (const [file, operation] of operationFiles) {
    if (await exists(join(record, file))) return operation;
  }
  const git = (...args: string[]) =>
    budget.git({
      cwd: root,
      args: [`--git-dir=${record}`, ...args],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
  const head = await git("symbolic-ref", "-q", "HEAD");
  // Git follows a branch that stands for another branch, also in what it says of HEAD.
  const alias = await git("symbolic-ref", "-q", `refs/heads/${branch}`);
  const target = alias.code === 0 ? alias.stdout.toString("utf8") : `refs/heads/${branch}\n`;
  if (interrupted) {
    if (
      head.code !== 0 ||
      head.stdout.toString("utf8") !== `refs/heads/${branch}\n` ||
      commitIn(await git("rev-parse", "--verify", "HEAD")) !== originalCommit
    )
      throw folderLeft();
    return null;
  }
  const expectedHead =
    (head.code === 0 && head.stdout.toString("utf8") === target) ||
    (head.code === 1 &&
      originalCommit !== undefined &&
      commitIn(await git("rev-parse", "--verify", "HEAD")) === originalCommit);
  if (
    !expectedHead ||
    !(await exists(join(record, "index"))) ||
    (await exists(join(record, "index.lock"))) ||
    (await git("diff-index", "--cached", "--quiet", "HEAD", "--")).code !== 0
  ) {
    throw new MethodError(errorCode.gitFailed, incompleteCheckMessage);
  }
  return null;
}

async function removeRecord(record: string): Promise<void> {
  try {
    await removeFolderTree(record);
  } catch {
    throw new MethodError(
      errorCode.gitFailed,
      "Git's record of the worktree could not be removed.",
    );
  }
}

async function isEmptyFolder(folder: string): Promise<boolean> {
  try {
    const entries = await opendir(folder);
    const first = await entries.read();
    await entries.close();
    return first === null;
  } catch {
    return false;
  }
}

async function localCommand(budget: Budget, cwd: string, args: string[], limit?: OwnLimit) {
  const result = await budget.git(
    { cwd, args, maxStdout: maxStatusOutputBytes, overflow: "fail" },
    limit,
  );
  if (result.code !== 0) throw folderLeft();
  return result.stdout;
}

// Unlike worktree add, git hook run exports GIT_DIR to the hook in a linked worktree.
async function hasCheckoutHook(budget: Budget, cwd: string) {
  const result = await budget.git({
    cwd,
    args: ["rev-parse", "--git-path", "hooks/post-checkout"],
    localOnly: true,
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  const [path] = result.code === 0 ? outputLines(result.stdout, 1) : [];
  if (!path) return true;
  try {
    await access(resolve(cwd, path), constants.X_OK);
    return true;
  } catch (error) {
    if (isSystemError(error) && ["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) return false;
    throw error;
  }
}

async function safeConfiguration(budget: Budget, root: string, filters: Set<string>) {
  const names = await localCommand(budget, root, [
    "config",
    "--null",
    "--name-only",
    "--list",
    "--includes",
  ]);
  let conditional = false;
  for (const record of nulRecords(names)) {
    const name = decodeLine(record);
    if (!name) throw folderLeft();
    if (/^includeif\./i.test(name)) conditional = true;
    if (/^filter\./i.test(name)) {
      const filter = /^(filter\.[a-z0-9_.-]+)\.[a-z0-9-]+$/i.exec(name);
      if (!filter) throw folderLeft();
      filters.add(filter[1]!);
    }
    if (
      /^(?:hook\.|extensions\.(?:worktreeconfig|partialclone)|remote\..*\.promisor|core\.(?:alternaterefscommand|sparsecheckout|worktree)|submodule\.(?!recurse$))/i.test(
        name,
      )
    )
      throw folderLeft();
  }
  return conditional;
}

async function preparationRecord(tree: TemporaryTree) {
  const current = { ...tree, branch: "" };
  if (
    basename(tree.folder) !== ".prepare-" + tree.id ||
    (await realpath(tree.folder)) !== tree.folder
  )
    throw folderLeft();
  const admin = await findRecord(current);
  if (!admin || (await realpath(admin)) !== admin || !(await linksTo(tree.folder, admin)))
    throw folderLeft();
  const lock = await readLock(admin);
  if (lock && lock.reason.trim() !== lockReason(tree.id)) throw folderLeft();
  if (await exists(join(admin, markFile))) {
    const mark = await readSmallFile(join(admin, markFile), maxRecordFileBytes);
    if (mark?.toString() !== tree.id) throw folderLeft();
  } else if (!lock) throw folderLeft();
  return admin;
}
