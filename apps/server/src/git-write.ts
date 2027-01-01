import { StringDecoder } from "node:string_decoder";
import { createReadStream, existsSync } from "node:fs";
import { access, constants, realpath, copyFile, rename, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { isSystemError } from "./exit.ts";
import { lockCommitIndex } from "./git-commit-index.ts";
import { createHash } from "node:crypto";
import {
  errorCode,
  hostPathKey,
  gitCommitIdSchema,
  isBranchName,
  isGitPath,
  maxGitNameLength,
  type GitRepository,
  type GitTarget,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { diffCommand, summaryOptions } from "./git.ts";
import { gitMessage, type GitOutput, type RunGit } from "./git-run.ts";
import { chooseRemote, configValue, pushRemote } from "./git-remote.ts";
import { creationProgress, unfinishedCreation } from "./github-creation.ts";
import { grantScope } from "./forge-run.ts";
import { signInOptions } from "./forge-github-clone.ts";
import type { GitHub } from "./forge-github.ts";
import type { ForgeLocation, ForgeRequest, Forges } from "./forge.ts";
import { readStatus } from "./git-status.ts";
import { newFileSecrets } from "./likely-secrets.ts";
import {
  checkExit,
  hiddenFolders,
  maxSmallOutputBytes,
  outputLines,
  refCommit,
  type GitTargets,
  type Repository,
  type Run,
} from "./git-target.ts";
import { initGit } from "./new-folder.ts";
import { quote } from "./log.ts";
import { branchNaming, type BranchNamingSettings } from "./branch-naming.ts";
import { maxNameSuffix, suffixed } from "./worktree-names.ts";
import { MethodError } from "./method-error.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

const stageTimeLimitMs = 60_000;
const commitTimeLimitMs = 300_000;
export const remoteTimeLimitMs = 120_000;
const pushRefreshLimitMs = 5000;
const statusReserveMs = 5000;

export const writeBusyMessage =
  "Another Git action is running in this folder. Try again when it ends.";

const nothingStagedMessage = "Nothing is staged. Stage files first.";

const maxWriteStdoutBytes = 64 * 1024;
const maxRemoteLines = 10;
const maxRemoteLinesLength = 2000;

/**
 * The phrases of Git's and ssh's English messages that tell a failed sign-in or an untrusted host
 * key apart from other failures of a remote. The first phrase found decides.
 */
export const authenticationPhrases: readonly (readonly [string, "host-key" | "sign-in"])[] = [
  ["Host key verification failed", "host-key"],
  ["Authentication failed", "sign-in"],
  ["could not read Username", "sign-in"],
  ["could not read Password", "sign-in"],
  ["unable to get password from user", "sign-in"],
  ["terminal prompts disabled", "sign-in"],
  ["Permission denied (publickey", "sign-in"],
];

type WriteMethod =
  | "git.stage"
  | "git.unstage"
  | "git.commit"
  | "git.fetch"
  | "git.pull"
  | "git.push"
  | "git.branches"
  | "git.switchBranch"
  | "git.createBranch"
  | "git.putOnGitHub"
  | "git.startBranch";

const limits: Readonly<Record<WriteMethod, { ms: number; timedOut?: string }>> = {
  "git.stage": { ms: stageTimeLimitMs },
  "git.unstage": { ms: stageTimeLimitMs },
  "git.commit": {
    ms: commitTimeLimitMs,
    timedOut:
      "The commit did not finish within 5 minutes and was stopped. It may or may not have been made: the status shows where the branch is.",
  },
  "git.fetch": {
    ms: remoteTimeLimitMs,
    timedOut: "The fetch did not finish within 2 minutes and was stopped.",
  },
  "git.pull": {
    ms: remoteTimeLimitMs,
    timedOut:
      "The pull did not finish within 2 minutes and was stopped. Check the status before you try again.",
  },
  "git.putOnGitHub": { ms: remoteTimeLimitMs },
  "git.push": {
    ms: remoteTimeLimitMs,
    timedOut:
      "The push did not finish within 2 minutes and was stopped. It may have reached the remote: fetch to see where it stands.",
  },
  "git.branches": { ms: stageTimeLimitMs },
  "git.switchBranch": { ms: stageTimeLimitMs },
  "git.createBranch": { ms: stageTimeLimitMs },
  "git.startBranch": { ms: stageTimeLimitMs },
};

const operationNames: Readonly<Record<NonNullable<GitRepository["operation"]>, string>> = {
  merge: "A merge",
  rebase: "A rebase",
  "cherry-pick": "A cherry-pick",
  revert: "A revert",
  bisect: "A bisect",
};

/**
 * Holds the write slot of each repository's Git folder: one write at a time per Git folder, and a
 * second is refused, not queued.
 */
export class GitWriteSlots {
  #held = new Set<string>();
  #invalidate: (gitDir: string) => void;

  constructor(invalidate: (gitDir: string) => void = () => {}) {
    this.#invalidate = invalidate;
  }

  /** Runs `work` holding the slot of `gitDir`, or fails at once with `git_busy` when it is held. */
  async hold<T>(gitDir: string, work: () => Promise<T>): Promise<T> {
    const key = hostPathKey(gitDir);
    if (this.#held.has(key)) throw new MethodError(errorCode.gitBusy, writeBusyMessage);
    this.#held.add(key);
    this.#invalidate(gitDir);
    try {
      return await work();
    } finally {
      this.#held.delete(key);
      this.#invalidate(gitDir);
    }
  }
}

export interface GitWriterOptions {
  forges?: Forges;
  dataDir: string;
  runGit: RunGit;
  clock: SessionClock;
  targets: GitTargets;
  slots: GitWriteSlots;
  log: (line: string) => void;
  branchNaming: () => BranchNamingSettings;
}

interface Transfer {
  owner: object;
  controller: AbortController;
  push?: { remote: string; branch: string; head: string | null; accepted?: boolean };
}

interface Publication {
  github: GitHub;
  dataDir: string;
  request: () => ForgeRequest;
}

interface ToolPublication {
  check: () => void;
  pushed: () => void;
}

interface Scene {
  tool?: ToolPublication;
  transfer?: Transfer;
  fetchUrl?: string;
  pushUrls?: string[];
  run: Run;
  folder: string;
  repository: Repository;
  folders: readonly string[];
  remoteUrls: string[];
}

export class GitWriter {
  #options: GitWriterOptions;
  #destinations = new Map<string, { branch: string; commit: string; destination: string }>();
  #transfers = new Map<string, Transfer>();

  stop(run: string, owner: object = this) {
    const transfer = this.#transfers.get(run);
    if (transfer?.owner === owner) transfer.controller.abort();
    return {};
  }

  async #remote<T>(
    method: "git.fetch" | "git.pull" | "git.push",
    { target, run }: ParsedParams<"git.fetch">,
    owner: object,
    work: (scene: Scene) => Promise<T>,
  ) {
    if (!run) return this.#write(method, target, work);
    if (this.#transfers.has(run)) throw new MethodError(errorCode.gitBusy, writeBusyMessage);
    const transfer: Transfer = { owner, controller: new AbortController() };
    this.#transfers.set(run, transfer);
    try {
      return await this.#write(method, target, work, transfer);
    } finally {
      this.#transfers.delete(run);
    }
  }

  constructor(options: GitWriterOptions) {
    this.#options = options;
  }

  async init({ target }: ParsedParams<"git.init">): Promise<Result<"git.init">> {
    const { targets, slots, runGit, clock } = this.#options;
    const startedAt = clock.now();
    const cwd = await targets.folder(target);
    return slots.hold(join(cwd, ".git"), async () => {
      const folders = hiddenFolders(cwd);
      const run: Run = (command) =>
        runGit({ ...command, startedAt, timeLimitMs: initGit.timeLimitMs });
      if (await targets.discover(run, cwd))
        throw new MethodError(errorCode.gitFailed, "This folder already uses Git.");
      checkExit(await run({ cwd, ...initGit }), { folders });
      return {};
    });
  }

  async #checkStage(scene: Scene, { expected, paths }: ParsedParams<"git.stage">) {
    if (paths === undefined) {
      const unmerged = await git(scene, ["ls-files", "--unmerged", "-z"]);
      checkNoConflicts(unmerged.stdout.length > 0);
    }
    if (!expected && !paths) return;
    const folders = paths && new FolderFinder(paths);
    const before = await statusBefore(scene, folders && ((path) => folders.visit(path)));
    checkCheckout(before, expected);
    if (folders) checkPaths(before, folders);
    if (!expected?.repository) return;
    const { forges } = this.#options;
    if (!forges) throw new MethodError(errorCode.gitFailed, "Cannot check the push destination.");
    const target = await forges.forTarget(
      { ...scene, folders: [...scene.folders], branch: checkBranch(before) },
      forges.request(scene.folders),
    );
    checkDestination(expected.repository, target);
  }

  stage(params: ParsedParams<"git.stage">): Promise<Result<"git.stage">> {
    return this.#write("git.stage", params.target, async (scene) => {
      await this.#checkStage(scene, params);
      if (params.paths === undefined) {
        await stageAll(scene);
      } else {
        await git(scene, ["add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul"], {
          input: nulSeparated(params.paths),
          files: params.paths,
        });
      }
      return { status: await statusAfter(scene) };
    });
  }

  unstage(params: ParsedParams<"git.unstage">): Promise<Result<"git.unstage">> {
    return this.#write("git.unstage", params.target, async (scene) => {
      await this.#checkStage(scene, params);
      if (params.paths === undefined) {
        // A `git reset` without paths would also end a merge in progress.
        await git(scene, ["reset", "-q", "--", "."]);
      } else {
        await git(scene, ["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], {
          input: nulSeparated(params.paths),
          files: params.paths,
        });
      }
      return { status: await statusAfter(scene) };
    });
  }

  commit(params: ParsedParams<"git.commit">): Promise<Result<"git.commit">> {
    return this.#write("git.commit", params.target, async (scene) => {
      const prepared = await prepareCommit(
        scene,
        !!params.all,
        this.#options.dataDir,
        params.checkout,
      );
      const { branch } = prepared;
      const destination = branch === null ? undefined : await commitDestination(scene, branch);
      const commit = await commitStaged(
        scene,
        params.message,
        params.checkout?.index ? prepared : undefined,
      );
      const { gitDir } = scene.repository;
      this.#destinations.delete(gitDir);
      if (branch && destination) {
        this.#destinations.set(gitDir, { branch, commit, destination });
        if (this.#destinations.size > 128)
          this.#destinations.delete(this.#destinations.keys().next().value!);
      }
      return { commit, status: await statusAfter(scene) };
    });
  }

  fetch(params: ParsedParams<"git.fetch">, owner: object = this): Promise<Result<"git.fetch">> {
    const { clock, runGit } = this.#options;
    const refreshDeadline = clock.now() + remoteTimeLimitMs - statusReserveMs;
    return this.#remote("git.fetch", params, owner, async (scene) => {
      const before = await statusBefore(scene);
      const names = await remoteNames(scene);
      const remote = await selectRemote(scene, before.branch, "fetch", names);
      const output = await scene.run({
        cwd: scene.repository.root,
        args: ["fetch", "--no-write-fetch-head", "--end-of-options", remote],
        maxStdout: maxWriteStdoutBytes,
        overflow: "drop",
      });
      if (output.code !== 0) {
        throw authenticationFailure(output.stderr, remote) ?? failed(scene, output.stderr);
      }
      const startedAt = clock.now();
      const timeLimitMs = Math.min(pushRefreshLimitMs, refreshDeadline - startedAt);
      if (before.branch && before.head && timeLimitMs > 0) {
        const signal = scene.transfer?.controller.signal;
        const run: Run = (command) =>
          runGit({ ...command, startedAt, timeLimitMs, ...(signal && { signal }) });
        const refresh = { ...scene, run };
        try {
          const push = await pushRemote(refresh, names, before.branch);
          if (push && (push !== remote || (await narrowFetch(refresh, push))))
            await refreshPushBranch(refresh, push, before.branch);
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof MethodError)) throw error;
        }
      }
      return { status: await statusAfter(scene) };
    });
  }

  pull(params: ParsedParams<"git.pull">, owner: object = this): Promise<Result<"git.pull">> {
    return this.#remote("git.pull", params, owner, async (scene) => {
      const before = await statusBefore(scene);
      checkNoOperation(before);
      const branch = checkBranch(before);
      const { upstream } = before;
      if (upstream === null) {
        throw new MethodError(
          errorCode.noUpstream,
          "This branch has no upstream, so there is nothing to pull. Push it first.",
        );
      }
      const { remote, name: remoteName } = await upstreamRemote(scene, branch);
      const merge = await configValue(scene, `branch.${branch}.merge`);
      if (!merge) throw new MethodError(errorCode.noUpstream, "The upstream changed.");
      const run = (args: string[]) =>
        scene.run({
          cwd: scene.repository.root,
          args,
          maxStdout: maxWriteStdoutBytes,
          overflow: "drop",
        });
      const fetched = await run(["fetch", "--end-of-options", remoteName, merge]);
      if (fetched.code !== 0)
        throw authenticationFailure(fetched.stderr, remote) ?? failed(scene, fetched.stderr);
      checkCheckout(await statusBefore(scene), { root: before.root, branch, head: before.head });
      const output = await run([
        "merge",
        "--ff-only",
        "--no-autostash",
        "--no-overwrite-ignore",
        "FETCH_HEAD",
      ]);
      if (output.code !== 0) {
        const after = await statusAfter(scene);
        const now = after?.repository?.upstream;
        if (now?.ahead && now.behind) {
          throw new MethodError(
            errorCode.diverged,
            `${name(branch)} and ${name(now.name)} have each gained commits, so the pull cannot fast-forward. Merge or rebase in a terminal, or ask the agent to.`,
          );
        }
        throw failed(scene, output.stderr);
      }
      const head = await refCommit(scene, "HEAD");
      return { updated: head !== before.head, status: await statusAfter(scene) };
    });
  }

  push(
    params: ParsedParams<"git.push">,
    owner: object = this,
    publication?: Publication,
  ): Promise<Result<"git.push">> {
    return this.#remote("git.push", params, owner, async (scene) => {
      const before = await statusBefore(scene);
      const { expected, checkout } = params;
      checkCheckout(before, checkout, "The checkout changed. Nothing was pushed.");
      checkCheckout(
        before,
        expected,
        "Committed, but the repository, branch or commit changed. Nothing was pushed.",
      );
      checkNoOperation(before);
      const branch = checkBranch(before);
      const remote = await selectRemote(scene, branch, "push");
      if (expected) {
        const saved = this.#destinations.get(scene.repository.gitDir);
        if (
          saved?.commit !== expected.head ||
          saved.branch !== branch ||
          saved.destination !== (await pushDestination(scene, remote))
        ) {
          throw new MethodError(
            errorCode.gitFailed,
            "Committed, but the push destination changed. Nothing was pushed.",
          );
        }
      }
      if (scene.transfer) scene.transfer.push = { remote, branch, head: before.head };
      if (publication && remote === "origin") {
        const pending = unfinishedCreation(
          publication.dataDir,
          scene.repository.gitDir,
          params.target,
          scene.fetchUrl,
        );
        if (pending) return publishBranch(scene, before, branch, pending, publication);
      }
      const pushed = await pushBranch(
        scene,
        remote,
        branch,
        before.upstream !== null,
        expected?.head ?? checkout?.head,
        before.head ?? undefined,
      );
      return { ...pushed, status: await statusAfter(scene) };
    });
  }

  branches(params: ParsedParams<"git.branches">): Promise<Result<"git.branches">> {
    return this.#write("git.branches", params.target, async (scene) => ({
      branches: await branchChoices(scene, true, params.forComparison),
    }));
  }

  switchBranch(
    params: ParsedParams<"git.switchBranch"> | ParsedParams<"git.createBranch">,
    sessions: Pick<Sessions, "protectSource">,
  ): Promise<Result<"git.switchBranch">> {
    const method = "remote" in params ? "git.switchBranch" : "git.createBranch";
    return this.#write(method, params.target, async (scene) => {
      const { root, gitDir } = scene.repository;
      return sessions.protectSource(
        root,
        async (folder) =>
          (await this.#options.targets.repository(scene.run, folder))?.gitDir === gitDir,
        async () => {
          const changed = new Set<string>();
          const before = await statusBefore(scene, (path) => changed.add(path.toString()));
          checkNoOperation(before);
          if (!("remote" in params)) {
            if (!isBranchName(params.name))
              throw new MethodError(errorCode.invalidBranch, "Invalid branch name.");
            await createLocalBranch(scene, params.name);
            return { status: await statusAfter(scene) };
          }
          const { name, remote } = params;
          const choice = (await branchChoices(scene, false)).find(
            (branch) => branch.name === name && branch.remote === remote,
          );
          if (!choice)
            throw new MethodError(errorCode.invalidBranch, "This branch is no longer available.");
          if (choice.inUse)
            throw new MethodError(
              errorCode.gitBusy,
              "Another worktree is using this branch. Open that worktree or choose a different branch.",
            );
          const ref = remote === null ? `refs/heads/${name}` : `refs/remotes/${remote}/${name}`;
          const folder = relative(root, await realpath(scene.folder));
          if (folder) {
            const tree = await git(scene, ["ls-tree", "-d", "-z", ref, "--", folder]);
            if (!tree.stdout.length)
              throw new MethodError(
                errorCode.invalidBranch,
                "This branch does not contain the working folder.",
              );
          }
          const output = await scene.run({
            cwd: root,
            args: [
              "switch",
              "--quiet",
              "--no-overwrite-ignore",
              "--no-guess",
              "--no-recurse-submodules",
              ...(remote === null ? [name] : ["--track", "--create", name, ref]),
            ],
            maxStdout: maxWriteStdoutBytes,
            overflow: "drop",
          });
          if (output.code !== 0) {
            if (output.stderr.includes("would be overwritten")) {
              const files = await overwrittenPaths(scene, before.head, ref, changed);
              if (files.length)
                throw new MethodError(
                  errorCode.gitFailed,
                  "Git would overwrite these files:\n" + files.join("\n"),
                );
            }
            throw failed(scene, output.stderr);
          }
          return { status: await statusAfter(scene) };
        },
      );
    });
  }

  putOnGitHub(params: ParsedParams<"git.putOnGitHub">, publication: Publication) {
    return this.#write("git.putOnGitHub", params.target, async (scene) => {
      const before = await statusBefore(scene);
      checkCheckout(before, params.checkout, "The checkout changed. Nothing was pushed.");
      checkNoOperation(before);
      const branch = checkBranch(before);
      return publishBranch(scene, before, branch, params, publication);
    });
  }

  startBranch(params: ParsedParams<"git.startBranch">): Promise<Result<"git.startBranch">> {
    return this.#write("git.startBranch", params.target, async (scene) => {
      const before = await statusBefore(scene);
      checkNoOperation(before);
      const wanted = branchNaming(this.#options.branchNaming()).fallback(params.hint);
      for (const branch of suffixed(wanted)) {
        if (await branchExists(scene, branch)) continue;
        await createLocalBranch(scene, branch);
        return { branch, status: await statusAfter(scene) };
      }
      throw new MethodError(
        errorCode.invalidBranch,
        `The branches ${name(wanted)} to ${name(wanted)}-${maxNameSuffix} exist already.`,
      );
    });
  }

  async publish(
    location: Pick<Scene, "folder" | "repository" | "folders">,
    {
      signal,
      branch,
      remote,
      upstream,
      commit,
      committed,
      expected,
      verify,
      tool,
    }: {
      tool?: ToolPublication;
      signal: AbortSignal;
      branch: string;
      remote: string;
      upstream: boolean;
      commit: ParsedParams<"pullRequests.publish">["commit"];
      expected: ParsedParams<"pullRequests.publish">["expected"];
      committed: (id: string) => void;
      verify: () => Promise<string | null>;
    },
  ) {
    const { clock, runGit } = this.#options;
    const step = (method: WriteMethod): Scene => {
      const startedAt = clock.now();
      const run: Run = async (command) => {
        try {
          return await runGit({ ...command, startedAt, signal, timeLimitMs: limits[method].ms });
        } catch (error) {
          throw writeFailure(limits[method], error);
        }
      };
      return { ...location, run, remoteUrls: [] };
    };
    let destination: string | undefined;
    if (commit) {
      destination = await pushDestination(step("git.commit"), remote);
      let reviewed: ParsedParams<"git.commit">["checkout"] = expected;
      if (commit.all) {
        await verify();
        reviewed = await prepareCommit(step("git.stage"), true, this.#options.dataDir, expected);
      }
      await verify();
      committed(
        await commitStaged(
          step("git.commit"),
          commit.message,
          expected?.index ? reviewed : undefined,
        ),
      );
    }
    const head = await verify();
    if (!head) throw new MethodError(errorCode.gitFailed, "There is no commit to push.");
    const push = step("git.push");
    push.tool = tool;
    if (destination && destination !== (await pushDestination(push, remote))) {
      throw new MethodError(errorCode.gitFailed, "The checkout or push destination changed.");
    }
    return pushBranch(push, remote, branch, upstream, head);
  }

  async #write<T>(
    method: WriteMethod,
    target: GitTarget,
    work: (scene: Scene) => Promise<T>,
    transfer?: Transfer,
  ): Promise<T> {
    const { clock, runGit, targets, slots, log } = this.#options;
    const limit = limits[method];
    const startedAt = clock.now();
    const signal = transfer?.controller.signal;
    const run: Run = async (command) => {
      try {
        return await runGit({
          ...command,
          startedAt,
          timeLimitMs: limit.ms,
          ...(signal && { signal }),
        });
      } catch (error) {
        throw writeFailure(limit, error);
      }
    };
    let outcome: string = "ok";
    try {
      const folder = await targets.folder(target);
      const repository = await targets.repository(run, folder);
      if (repository === null) {
        throw new MethodError(errorCode.notARepository, "This folder is not in a Git repository.");
      }
      const scene: Scene = {
        run,
        folder,
        repository,
        folders: hiddenFolders(folder, repository.root),
        remoteUrls: [],
      };
      return await slots.hold(repository.gitDir, async () => {
        if (!transfer) return work(scene);
        scene.transfer = transfer;
        try {
          const result = await work(scene);
          transfer.controller.signal.throwIfAborted();
          return result;
        } catch (error) {
          if (!signal?.aborted || error !== signal.reason) throw error;
          const checking = clock.now();
          scene.run = (command) => runGit({ ...command, startedAt: checking, timeLimitMs: 5000 });
          throw await interrupted(method, scene, transfer);
        }
      });
    } catch (error) {
      const failure =
        signal?.aborted && error === signal.reason
          ? new MethodError(errorCode.gitInterrupted, stopped(method))
          : error;
      outcome = failure instanceof MethodError ? failure.code : errorCode.internal;
      throw failure;
    } finally {
      const kind = target.project === undefined ? "session" : "project";
      const id = target.project ?? target.session ?? "";
      log(
        `${method} on ${kind} ${quote(id, 200)} ended with ${outcome} after ${clock.now() - startedAt} ms`,
      );
    }
  }
}

function stopped(method: WriteMethod) {
  if (method === "git.pull") return "Pull stopped. Check the folder before you try again.";
  return method === "git.push" ? "Push stopped." : "Fetch stopped.";
}

async function narrowFetch(scene: Scene, remote: string) {
  return (
    (await configValue(scene, `remote.${remote}.fetch`)) !==
    `+refs/heads/*:refs/remotes/${remote}/*`
  );
}

async function refreshPushBranch(scene: Scene, remote: string, branch: string) {
  const ref = `refs/heads/${branch}`;
  const target = `refs/remotes/${remote}/${branch}`;
  if (await fetchBranch(scene, remote, `+${ref}:${target}`)) return;
  const remembered = await refCommit(scene, target, "exact");
  if (!remembered) return;
  const check = await scene.run({
    cwd: scene.repository.root,
    args: ["ls-remote", "--exit-code", "--refs", "--", remote, ref],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (check.code === 2) await git(scene, ["update-ref", "--no-deref", "-d", target, remembered]);
}

async function fetchBranch(scene: Scene, remote: string, ref: string) {
  const result = await scene
    .run({
      cwd: scene.repository.root,
      args: [
        "fetch",
        "--no-write-fetch-head",
        "--no-tags",
        "--no-prune",
        "--no-recurse-submodules",
        "--end-of-options",
        remote,
        ref,
      ],
      maxStdout: maxWriteStdoutBytes,
      overflow: "drop",
    })
    .catch(() => null);
  return result?.code === 0;
}

async function containsCommit(scene: Scene, head: string, tip: string) {
  const local = (args: string[]) =>
    scene.run({
      cwd: scene.repository.root,
      args,
      localOnly: true,
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
  const result = await local(["merge-base", "--is-ancestor", head, tip]);
  if (result.code === 0) return true;
  if (result.code !== 1) return null;
  const shallow = await local(["rev-parse", "--is-shallow-repository"]);
  return shallow.code === 0 && shallow.stdout.toString("utf8").trim() === "false" ? false : null;
}

async function interrupted(method: WriteMethod, scene: Scene, transfer: Transfer) {
  let message = stopped(method);
  if (transfer.push?.accepted) message = "The remote already has this commit.";
  else if (transfer.push) {
    const { head, branch, remote } = transfer.push;
    const urls = scene.pushUrls ?? [];
    const ref = `refs/heads/${branch}`;
    let unknown = !urls.length;
    let matched = 0;
    let stale = false;
    for (const url of urls) {
      try {
        const result = await scene.run({
          cwd: scene.repository.root,
          args: ["ls-remote", "--refs", "--", url, ref],
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
        });
        if (result.code !== 0 || !head) {
          unknown = true;
          continue;
        }
        const tip = result.stdout
          .toString("utf8")
          .split("\n")
          .find((line) => line.endsWith(`\t${ref}`))
          ?.split("\t")[0];
        if (!tip) continue;
        if (!gitCommitIdSchema.safeParse(tip).success) {
          unknown = true;
          continue;
        }
        const tracks = url === scene.fetchUrl;
        const fetched =
          (!tracks && tip === head) || (await fetchBranch(scene, tracks ? remote : url, ref));
        const contains = tip === head || (await containsCommit(scene, head, tip));
        if (contains) {
          matched++;
          if (tracks && !fetched) stale = true;
        } else if (contains === null) unknown = true;
      } catch {
        unknown = true;
      }
    }
    if (matched)
      message =
        matched === urls.length
          ? "The remote already has this commit."
          : "At least one remote already has this commit. Check the others.";
    else if (unknown) message = "The push may have reached the remote. Check the push destination.";
    if (stale) message += " The local count may be out of date.";
  } else if (method === "git.pull") {
    const repo = (await statusAfter(scene))?.repository;
    if (repo) {
      const { staged, unstaged, untracked, conflicted } = repo.counts;
      const count = (value: number) => (repo.complete ? value : `${value}+`);
      const state =
        !repo.complete || staged || unstaged || untracked || conflicted
          ? `${count(staged)} staged, ${count(unstaged)} unstaged, ${count(untracked)} untracked, ${count(conflicted)} in conflict.`
          : "The folder is clean.";
      const operation = repo.operation ? ` ${operationNames[repo.operation]} is in progress.` : "";
      message = `Pull stopped. ${repo.head ? "HEAD is at " + repo.head.slice(0, 7) + ". " : ""}${state}${operation}`;
    }
  }
  return new MethodError(errorCode.gitInterrupted, message);
}

function writeFailure(limit: { timedOut?: string }, error: unknown) {
  return limit.timedOut !== undefined &&
    error instanceof MethodError &&
    error.code === errorCode.timedOut
    ? new MethodError(errorCode.timedOut, limit.timedOut)
    : error;
}

/** Whether staging every change stages none, as the only ones left are left out. */
export function onlyLeftOut({ counts, entries }: GitRepository) {
  const left = entries.filter((entry) => entry.kind === "untracked" && entry.leftOut).length;
  return left > 0 && counts.untracked === left && !counts.staged && !counts.unstaged;
}

export function checkCommit(before: GitRepository, all: boolean) {
  if (all && !before.complete && before.counts.staged === 0) {
    throw new MethodError(
      errorCode.tooLarge,
      "The repository has too many changes to check what is staged. Stage files first, or use a terminal.",
    );
  }
  if (
    before.counts.staged === 0 &&
    (!all || (before.counts.unstaged === 0 && before.counts.untracked === 0))
  ) {
    throw new MethodError(
      errorCode.nothingToCommit,
      all ? "There are no changes to commit." : nothingStagedMessage,
    );
  }
  checkNoConflicts(before.counts.conflicted > 0);
}

function checkNoConflicts(conflicted: boolean) {
  if (conflicted) {
    throw new MethodError(
      errorCode.operationInProgress,
      "Some files are in conflict. Resolve and stage them first.",
    );
  }
}

async function diffRecords(scene: Scene, args: string[], visit: (record: string) => void) {
  const decoder = new StringDecoder("utf8");
  let partial = "";
  const output = await scene.run({
    cwd: scene.repository.root,
    args: [...diffCommand, ...summaryOptions, "--no-renames", "-z", ...args, "--"],
    maxStdout: 0,
    overflow: "drop",
    onStdout(chunk) {
      const records = (partial + decoder.write(chunk)).split("\0");
      partial = records.pop()!;
      for (const record of records) visit(record);
    },
  });
  if (output.code !== 0) throw failed(scene, output.stderr);
}

// Git cuts long lists in its switch error, even in the middle of a path.
async function overwrittenPaths(
  scene: Scene,
  head: string | null,
  ref: string,
  changed: Set<string>,
) {
  const candidates = new Map<string, string>();
  let status = "";
  await diffRecords(scene, ["--name-status", "--cached", ref], (record) => {
    if (!status) {
      status = record;
      return;
    }
    const added = status === "D";
    status = "";
    if (!isGitPath(record)) return;
    let path = record;
    while (added && !changed.has(path) && path.includes("/")) {
      path = path.slice(0, path.lastIndexOf("/"));
    }
    if (changed.has(path)) candidates.set(record, path);
    else if (added && existsSync(join(scene.repository.root, record)))
      candidates.set(record, record);
  });
  const files = new Set<string>();
  function include(path: string) {
    const file = candidates.get(path);
    if (file) files.add(/[\r\n\t]/.test(file) ? JSON.stringify(file) : file);
  }
  if (head === null) candidates.forEach((_, path) => include(path));
  else await diffRecords(scene, ["--name-only", head, ref], include);
  return [...files];
}

async function branchChoices(scene: Scene, sorted: boolean, forComparison = false) {
  const refs = await git(scene, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(symref)%00%(HEAD)%00%(if)%(worktreepath)%(then)yes%(end)",
    "refs/heads/",
    "refs/remotes/",
  ]);
  const local: Result<"git.branches">["branches"] = [];
  const remoteRefs: string[] = [];
  const recent = new Set<string>();
  for (const line of refs.stdout.toString().split("\n")) {
    const [ref, symbolic, head, used] = line.split("\0");
    if (!ref || symbolic || ref.includes("\uFFFD")) continue;
    if (ref.startsWith("refs/remotes/")) {
      remoteRefs.push(ref.slice("refs/remotes/".length));
      continue;
    }
    const name = ref.slice("refs/heads/".length);
    if (!isBranchName(name)) continue;
    if (head === "*") recent.add(name);
    local.push({ name, remote: null, inUse: head !== "*" && used === "yes" });
  }
  if (sorted && local.length > 1) {
    const log = await scene.run({
      cwd: scene.repository.root,
      args: ["log", "-g", "--format=%gs", "HEAD"],
      maxStdout: maxSmallOutputBytes,
      overflow: "cut",
    });
    for (const line of log.stdout.toString().split("\n")) {
      const match = /^checkout: moving from (\S+) to (\S+)$/.exec(line);
      if (match) {
        recent.add(match[2]!);
        recent.add(match[1]!);
      }
    }
    const rank = new Map(Array.from(recent, (name, index) => [name, index]));
    local.sort((a, b) => (rank.get(a.name) ?? rank.size) - (rank.get(b.name) ?? rank.size));
  }
  const names = new Set(local.map((branch) => branch.name));
  const remotes = remoteRefs.length
    ? (await remoteNames(scene)).sort((a, b) => b.length - a.length)
    : [];
  for (const ref of remoteRefs) {
    const remote = remotes.find((value) => ref.startsWith(value + "/"));
    if (!remote) continue;
    const name = ref.slice(remote.length + 1);
    if ((forComparison || !names.has(name)) && isBranchName(name))
      local.push({ name, remote, inUse: false });
  }
  return local;
}

async function branchExists(scene: Scene, branch: string) {
  const heads = await scene.run({
    cwd: scene.repository.root,
    args: [
      "for-each-ref",
      "--format=%(refname)",
      `refs/heads/${branch}`,
      `refs/remotes/*/${branch}`,
    ],
    maxStdout: maxSmallOutputBytes,
    overflow: "cut",
  });
  return heads.stdout.length > 0;
}

async function prepareCommit(
  scene: Scene,
  all: boolean,
  dataDir: string,
  checkout?: ParsedParams<"git.commit">["checkout"],
) {
  const lock = all ? await lockCommitIndex(dataDir, scene.repository.gitDir) : undefined;
  if (all && !lock) throw new MethodError(errorCode.gitBusy, writeBusyMessage);
  try {
    const before = await statusBefore(scene);
    checkCheckout(before, checkout, "The checkout changed. Refresh and try again.");
    checkNoOperation(before);
    checkCommit(before, all);
    if (!lock || before.counts.staged > 0) return before;
    const index = join(scene.repository.gitDir, "index");
    const { temporary } = lock;
    try {
      await copyFile(index, temporary, constants.COPYFILE_EXCL);
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ENOENT") throw error;
    }
    const staged: Scene = {
      ...scene,
      run: (command) => scene.run({ ...command, indexFile: temporary }),
    };
    await stageAll(staged);
    if (checkout?.index) before.index = (await statusBefore(staged)).index;
    await rename(temporary, index);
    return before;
  } finally {
    await lock?.release();
  }
}

const nul = Buffer.of(0);

/** Leaves out new files that most likely hold a secret. */
async function stageAll(scene: Scene) {
  const secrets = await newFileSecrets(scene.run, scene.repository, scene.folders);
  if (!secrets.length) {
    await git(scene, ["add", "--all"]);
    return;
  }
  const left = secrets.flatMap((path) => [Buffer.from(":(top,exclude,literal)"), path, nul]);
  await git(
    scene,
    ["--no-literal-pathspecs", "add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul"],
    { input: Buffer.concat([Buffer.from(":(top)"), nul, ...left]) },
  );
}

async function commitStaged(
  scene: Scene,
  message: string,
  reviewed?: ParsedParams<"git.commit">["checkout"],
) {
  if (reviewed) checkCheckout(await statusBefore(scene), reviewed);
  const output = await scene.run({
    cwd: scene.repository.root,
    args: ["-c", "core.abbrev=no", "commit", "--cleanup=whitespace", "--file=-"],
    input: Buffer.from(message),
    maxStdout: maxWriteStdoutBytes,
    overflow: "drop",
  });
  if (output.code !== 0) throw await commitFailure(scene, output);
  const commit = /^\[[^\n]*? ([0-9a-f]{40}|[0-9a-f]{64})\]/.exec(
    output.stdout.toString("utf8"),
  )?.[1];
  if (!commit) {
    throw new MethodError(
      errorCode.gitFailed,
      "Git committed, but the server could not read the commit's id.",
    );
  }
  return commit;
}

async function publishBranch(
  scene: Scene,
  before: GitRepository,
  branch: string,
  params: ParsedParams<"git.putOnGitHub">,
  { github, dataDir, request }: Publication,
) {
  if (!before.head) throw new MethodError(errorCode.gitFailed, "Make a commit first.");
  const key = scene.repository.gitDir;
  const path = params.owner + "/" + params.name;
  const url = "https://github.com/" + path + ".git";
  const receipt = creationProgress(dataDir, key, params);
  if (!receipt.pending && !before.noRemote)
    throw new MethodError(errorCode.gitFailed, "This folder already has a remote.");
  await github.createRepository(params, request(), receipt);
  let progress = "Created " + path + ". Could not set up origin.";
  try {
    const names = await remoteNames(scene);
    if (!names.length) await git(scene, ["remote", "add", "origin", url]);
    else if (names.length !== 1 || names[0] !== "origin")
      throw new MethodError(errorCode.gitFailed, "The remotes changed.");
    for (const flag of [[], ["--push"]]) {
      const result = await git(scene, ["remote", "get-url", ...flag, "--all", "origin"]);
      if (result.stdout.toString("utf8") !== url + "\n")
        throw new MethodError(errorCode.gitFailed, "The address of origin changed.");
    }
    progress = "Created " + path + " and added origin. Could not push.";
    const tool = await github.program(request());
    const pushed = await pushBranch(scene, "origin", branch, false, before.head, before.head, tool);
    receipt.clear();
    return { ...pushed, status: await statusAfter(scene) };
  } catch (error) {
    if (!(error instanceof MethodError)) throw error;
    throw new MethodError(error.code, progress + " " + error.message);
  }
}

async function pushBranch(
  scene: Scene,
  remote: string,
  branch: string,
  upstream: boolean,
  head?: string,
  remembered = head,
  githubTool?: Awaited<ReturnType<GitHub["program"]>>,
) {
  const ref = `refs/heads/${branch}`;
  const output = await scene.run({
    cwd: scene.repository.root,
    args: [
      "-c",
      `remote.${remote}.mirror=false`,
      ...(githubTool ? signInOptions(githubTool.command) : []),
      "push",
      "--porcelain",
      ...(scene.tool ? ["--no-follow-tags", "--recurse-submodules=no"] : []),
      ...(!upstream && !head ? ["--set-upstream"] : []),
      "--end-of-options",
      remote,
      `${head ?? ref}:${ref}`,
    ],
    check: scene.tool?.check,
    maxStdout: maxWriteStdoutBytes,
    overflow: "drop",
  });
  if (output.code !== 0 && githubTool) {
    const reason = output.stderr + "\n" + (pushedRefSummary(output.stdout, ref) ?? "");
    if (/workflow.*scope|without.*workflow/i.test(reason))
      throw new MethodError(errorCode.forgeNoPermission, grantScope(githubTool.env, "workflow"));
    if (/403|write access|permission to .* denied/i.test(output.stderr))
      throw new MethodError(errorCode.forgeNoPermission, grantScope(githubTool.env, "repo"));
    if (authenticationFailure(output.stderr, remote))
      throw new MethodError(errorCode.forgeSignedOut, "Sign in to GitHub again in Whaleshark.");
  }
  if (output.code !== 0) throw await pushFailure(scene, output, remote, ref);
  scene.tool?.pushed();
  if (scene.transfer?.push) scene.transfer.push.accepted = true;
  if (head && !upstream) {
    await git(scene, ["config", `branch.${branch}.remote`, remote]);
    await git(scene, ["config", "--replace-all", `branch.${branch}.merge`, ref]);
  }
  const target = `refs/remotes/${remote}/${branch}`;
  if (!upstream) {
    const tracking = await git(scene, ["for-each-ref", "--format=%(upstream)", ref]);
    if (tracking.stdout.toString("utf8").trim() === "") {
      await git(scene, ["config", "--add", `remote.${remote}.fetch`, `+${ref}:${target}`]);
      await git(scene, ["update-ref", target, remembered ?? ref]);
    }
  } else if (
    remembered &&
    (await refCommit(scene, target, "exact")) !== remembered &&
    (await narrowFetch(scene, remote))
  ) {
    await git(scene, ["update-ref", target, remembered]);
  }
  return { remote: name(remote), branch: name(branch) };
}

async function createLocalBranch(scene: Scene, branch: string) {
  await git(scene, [
    "switch",
    "--quiet",
    "--no-track",
    "--no-recurse-submodules",
    "--create",
    branch,
  ]);
}

async function git(
  scene: Scene,
  args: readonly string[],
  options: { input?: Uint8Array; files?: readonly string[] } = {},
): Promise<GitOutput> {
  const output = await scene.run({
    cwd: scene.repository.root,
    args,
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  if (output.code !== 0) throw failed(scene, output.stderr, options.files);
  return output;
}

function message(scene: Scene, stderr: string, files: readonly string[] = []): string {
  return gitMessage(withoutRemotes(stderr, scene.remoteUrls), files, scene.folders);
}

function failed(scene: Scene, stderr: string, files?: readonly string[]): MethodError {
  return new MethodError(errorCode.gitFailed, message(scene, stderr, files));
}

const minRemotePathLength = 4;

const urlPattern = /[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi;

/** The text with each of the remote's URLs, and any other URL, replaced by "the remote". */
export function withoutRemotes(text: string, urls: readonly string[]): string {
  let result = text;
  const replaced = urls.filter((url) => url.length >= minRemotePathLength);
  for (const url of replaced.sort((a, b) => b.length - a.length)) {
    result = result.replaceAll(url, () => "the remote");
  }
  return result.replace(urlPattern, "the remote");
}

function nulSeparated(paths: readonly string[]): Buffer {
  return Buffer.from(paths.map((path) => `${path}\0`).join(""));
}

async function statusBefore(
  scene: Scene,
  visitPath?: (path: Buffer) => void,
): Promise<GitRepository> {
  return (await readStatus(scene.run, scene.folder, scene.repository, visitPath)).repository;
}

async function statusAfter(scene: Scene): Promise<Result<"git.status"> | null> {
  try {
    return await readStatus(scene.run, scene.folder, scene.repository);
  } catch (error) {
    if (error instanceof MethodError) return null;
    throw error;
  }
}

export function checkNoOperation(repository: GitRepository): void {
  if (repository.operation === null) return;
  throw new MethodError(
    errorCode.operationInProgress,
    `${operationNames[repository.operation]} is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to.`,
  );
}

export function checkDestination(
  destination: NonNullable<ParsedParams<"git.stage">["expected"]>["repository"],
  { forge, repository }: Awaited<ReturnType<Forges["forTarget"]>>,
) {
  if (
    destination &&
    (destination.forge !== forge.id ||
      destination.owner !== repository.owner ||
      destination.name !== repository.name)
  )
    throw new MethodError(errorCode.gitFailed, "The checkout or push destination changed.");
}

export function checkCheckout(
  before: GitRepository,
  expected: ParsedParams<"git.commit">["checkout"],
  message = "The checkout or push destination changed.",
) {
  if (
    expected &&
    (expected.root !== before.root ||
      expected.branch !== before.branch ||
      expected.head !== before.head)
  )
    throw new MethodError(errorCode.gitFailed, message);
  if (expected?.index && expected.index !== before.index)
    throw new MethodError(
      errorCode.gitFailed,
      "The staged files changed. Review them and try again.",
    );
}

export function checkBranch(repository: GitRepository): string {
  if (repository.branch !== null) return repository.branch;
  throw new MethodError(
    errorCode.noBranch,
    "HEAD is not on a branch, so there is nothing to pull or push.",
  );
}

function checkPaths(repository: GitRepository, folders: FolderFinder): void {
  if (!repository.complete) {
    throw new MethodError(
      errorCode.tooLarge,
      "The repository has too many changes to check these paths. Stage or unstage them all at once, or use a terminal.",
    );
  }
  if (folders.found) {
    throw new MethodError(
      errorCode.notFound,
      "A path names a folder. Name each file in it instead.",
    );
  }
}

interface PathNode {
  children: Map<string, PathNode>;
  named: boolean;
}

class FolderFinder {
  #root: PathNode = { children: new Map(), named: false };
  found = false;

  constructor(paths: readonly string[]) {
    for (const path of paths) {
      let node = this.#root;
      for (const part of Buffer.from(path).toString("latin1").split("/")) {
        let child = node.children.get(part);
        if (child === undefined) {
          child = { children: new Map(), named: false };
          node.children.set(part, child);
        }
        node = child;
      }
      node.named = true;
    }
  }

  visit(path: Buffer): void {
    const text = path.toString("latin1");
    let node = this.#root;
    let start = 0;
    for (let slash = text.indexOf("/"); slash !== -1; slash = text.indexOf("/", start)) {
      const child = node.children.get(text.slice(start, slash));
      if (child === undefined) return;
      if (child.named) {
        this.found = true;
        return;
      }
      node = child;
      start = slash + 1;
    }
  }
}

export { refCommit };

const commitHooks = ["pre-commit", "prepare-commit-msg", "commit-msg"];

async function commitFailure(scene: Scene, output: GitOutput): Promise<MethodError> {
  // Git exits with 1 when a hook stopped the commit or when it found nothing to commit, and dies with 128 otherwise. It prints the nothing-to-commit line after the whole status, which can pass the output kept, so the status is read again instead.
  if (output.code === 1) {
    for (const hook of commitHooks) {
      if (await hookRuns(scene, hook)) {
        return new MethodError(
          errorCode.hookFailed,
          `A Git hook stopped the commit: ${message(scene, output.stderr)}`,
        );
      }
    }
    const after = await statusAfter(scene);
    if (after?.repository?.counts.staged === 0) {
      return new MethodError(errorCode.nothingToCommit, nothingStagedMessage);
    }
  }
  if (output.stderr.includes("failed to write commit object") && (await signsCommits(scene))) {
    return new MethodError(
      errorCode.signingFailed,
      "Git could not sign the commit. Unlock the signing key on this connection, or sign from a terminal, then try again.",
    );
  }
  return failed(scene, output.stderr);
}

async function signsCommits(scene: Scene): Promise<boolean> {
  const value = await configValue(scene, "commit.gpgSign", ["--type=bool"]);
  return value === "true";
}

async function remoteNames(scene: Scene): Promise<string[]> {
  const output = await git(scene, ["remote"]);
  return output.stdout
    .toString("utf8")
    .split("\n")
    .filter((line) => line !== "");
}

async function commitDestination(scene: Scene, branch: string) {
  try {
    const remote = await chooseRemote(scene, await remoteNames(scene), branch, "push");
    return await pushDestination(scene, remote);
  } catch (error) {
    if (error instanceof MethodError) return undefined;
    throw error;
  }
}

export async function toolPushDestination(location: ForgeLocation, remote: string) {
  return pushDestination({ ...location, remoteUrls: [] }, remote, true);
}

async function pushDestination(scene: Scene, remote: string, single = false) {
  const output = await git(scene, [
    "remote",
    "get-url",
    "--push",
    "--all",
    "--end-of-options",
    remote,
  ]);
  if (single && !outputLines(output.stdout, 1)[0])
    throw new MethodError(errorCode.gitFailed, "The push needs one destination.");
  return createHash("sha256").update(remote).update("\0").update(output.stdout).digest("hex");
}

async function selectRemote(
  scene: Scene,
  branch: string | null,
  purpose: "fetch" | "push",
  names?: string[],
): Promise<string> {
  const remote = await chooseRemote(scene, names ?? (await remoteNames(scene)), branch, purpose);
  return useRemote(scene, remote);
}

async function upstreamRemote(scene: Scene, branch: string) {
  const value = await configValue(scene, `branch.${branch}.remote`);
  if (value === undefined) throw new MethodError(errorCode.noUpstream, "The upstream changed.");
  if ((await remoteNames(scene)).includes(value))
    return { remote: await useRemote(scene, value), name: value };
  scene.remoteUrls.push(value);
  return { remote: "the remote", name: value };
}

async function useRemote(scene: Scene, remote: string): Promise<string> {
  for (const push of [false, true]) {
    const output = await scene.run({
      cwd: scene.repository.root,
      args: ["remote", "get-url", ...(push ? ["--push"] : []), "--all", "--end-of-options", remote],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (output.code !== 0) continue;
    const urls = output.stdout.toString("utf8").split("\n").filter(Boolean);
    if (push) scene.pushUrls = urls;
    else if (urls[0]) scene.fetchUrl = urls[0];
    scene.remoteUrls.push(...urls);
  }
  return remote;
}

function authenticationFailure(stderr: string, remote: string): MethodError | undefined {
  const message = authenticationMessage(stderr, remote);
  if (message === undefined) return undefined;
  return new MethodError(errorCode.authenticationFailed, message);
}

/**
 * The message for people when Git's standard error says it could not sign in to the remote or
 * did not trust its SSH host key, else undefined.
 */
export function authenticationMessage(stderr: string, remote: string): string | undefined {
  const kind = authenticationPhrases.find(([phrase]) => stderr.includes(phrase))?.[1];
  if (kind === undefined) return undefined;
  return kind === "host-key"
    ? `The SSH host key of ${name(remote)} is not trusted on this connection. Connect once with ssh in a terminal to check it.`
    : `Git could not sign in to ${name(remote)}. Set up a credential helper or an SSH key that works without a prompt on this connection, then try again.`;
}

async function pushFailure(
  scene: Scene,
  output: GitOutput,
  remote: string,
  ref: string,
): Promise<MethodError> {
  const signIn = authenticationFailure(output.stderr, remote);
  if (signIn !== undefined) return signIn;
  const summary = pushedRefSummary(output.stdout, ref);
  if (summary?.startsWith("[remote rejected]")) {
    const lines = remoteLines(scene, output.stderr);
    return new MethodError(
      errorCode.rejected,
      lines === "" ? "The remote refused the push." : `The remote refused the push:\n${lines}`,
    );
  }
  if (summary?.startsWith("[rejected]")) {
    return new MethodError(
      errorCode.rejected,
      "The remote has commits this branch does not, so it refused the push. Pull first, then push again.",
    );
  }
  // Git runs `pre-push` after it matched the refs and before it sends them, so a failing hook leaves no line for the ref and an exit code of 1; a push that fails before the hook dies with 128. The hook's standard output is Git's.
  if (output.code === 1 && summary === undefined && (await hookRuns(scene, "pre-push"))) {
    const hookOutput = [
      output.stdout.toString("utf8"),
      ...output.stderr
        .split("\n")
        .filter((line) => !line.startsWith("error: failed to push some refs")),
    ].join("\n");
    return new MethodError(
      errorCode.hookFailed,
      `A Git hook stopped the push: ${message(scene, hookOutput)}`,
    );
  }
  return failed(scene, output.stderr);
}

function pushedRefSummary(stdout: Buffer, ref: string): string | undefined {
  for (const line of stdout.toString("utf8").split("\n")) {
    const [, refs, summary] = line.split("\t");
    if (refs?.endsWith(`:${ref}`) && summary !== undefined) return summary;
  }
  return undefined;
}

type HookLocation = Pick<Scene, "run" | "repository">;

async function hookPath({ run, repository: { root } }: HookLocation, hook: string) {
  const output = await run({
    cwd: root,
    args: ["rev-parse", "--git-path", "hooks/" + hook],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  const [name] = output.code === 0 ? outputLines(output.stdout, 1) : [];
  return !name || isAbsolute(name) ? name : `${root}/${name}`;
}

async function prePushSource(location: HookLocation): Promise<"file" | "command" | "disabled"> {
  const { run, repository } = location;
  const options = {
    cwd: repository.root,
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  } as const;
  const failed = () => new MethodError(errorCode.gitFailed, "Cannot inspect configured Git hooks.");
  const list = await run({
    ...options,
    args: ["hook", "list", "--show-scope", "-z", "pre-push"],
  });
  // Older Git has no hook command or only supports 'hook run'. Neither runs configured hooks.
  if (
    list.code === 1 ||
    (list.code === 129 &&
      list.stderr.includes("usage: git hook run") &&
      !list.stderr.includes("git hook list"))
  )
    return "file";
  if (list.code !== 0) throw failed();
  const entries = list.stdout.toString().split("\0");
  if (entries.includes("event-disabled\thook from hookdir")) return "disabled";
  const names = entries
    .filter((entry) => entry && entry !== "hook from hookdir")
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  if (!names.length) return "file";
  // Git's status prefixes can also be part of a configured hook's name.
  if (
    names.every((name) => name.startsWith("event-disabled\t")) &&
    (await configValue(location, "hook.pre-push.enabled", ["--type=bool"])) === "false"
  )
    // A Git that lists the file without that mark still runs it.
    return entries.includes("hook from hookdir") ? "file" : "disabled";
  if (names.some((name) => !name.startsWith("disabled\t"))) return "command";
  const events = await run({
    ...options,
    args: ["config", "-z", "--name-only", "--get-regexp", "^hook\\..*\\.event$", "^pre-push$"],
  });
  if (events.code !== 0) throw failed();
  const keys = new Set(events.stdout.toString().split("\0"));
  return names.some((name) => keys.has(`hook.${name}.event`)) ? "command" : "file";
}

/** Null means a configured command cannot be represented by a list of hook paths. */
export async function prePushHooks(location: HookLocation, signal: AbortSignal) {
  const source = await prePushSource(location);
  if (source === "disabled") return [];
  if (source === "command") return null;
  const path = await hookPath(location, "pre-push");
  if (!path) throw new MethodError(errorCode.gitFailed, "Cannot resolve the pre-push hook.");
  const info = await stat(path, { bigint: true }).catch((error: unknown) => {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) return;
    throw error;
  });
  if (!info) return [];
  try {
    await access(path, constants.X_OK);
  } catch (error) {
    if (isSystemError(error) && error.code === "EACCES") return [];
    throw error;
  }
  if (!info.isFile())
    throw new MethodError(errorCode.gitFailed, "Cannot inspect the pre-push hook.");
  const target = await realpath(path, { encoding: "buffer" });
  const digest = createHash("sha256");
  const bytes: AsyncIterable<Buffer> = createReadStream(path, { signal });
  for await (const chunk of bytes) digest.update(chunk);
  return [{ path, target, dev: info.dev, ino: info.ino, digest: digest.digest("hex") }];
}

async function hookRuns(scene: Scene, hook: string): Promise<boolean> {
  if (scene.tool && hook === "pre-push") {
    const source = await prePushSource(scene);
    if (source !== "file") return source === "command";
  }
  const path = await hookPath(scene, hook);
  if (!path) return false;
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function remoteLines(scene: Scene, stderr: string): string {
  const lines: string[] = [];
  for (const line of stderr.split("\n")) {
    if (lines.length === maxRemoteLines) break;
    if (!line.startsWith("remote:")) continue;
    const text = line.slice("remote:".length).replace(controlCharacters, "").trim();
    if (text !== "") lines.push(name(message(scene, text)));
  }
  return Array.from(lines.join("\n")).slice(0, maxRemoteLinesLength).join("");
}

const controlCharacters = /\p{Cc}/gu;

function name(text: string): string {
  return Array.from(text.replace(controlCharacters, "")).slice(0, maxGitNameLength).join("");
}
