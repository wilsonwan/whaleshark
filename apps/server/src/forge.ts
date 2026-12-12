import { errorCode, type GitTarget, type ParsedParams, type Result } from "@whaleshark/protocol";
import { chooseRemote } from "./git-remote.ts";
import type { RunGit } from "./git-run.ts";
import {
  checkExit,
  decodeLine,
  hiddenFolders,
  maxSmallOutputBytes,
  outputLines,
  type GitTargets,
  type Run,
} from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export interface ForgeRequest {
  startedAt: number;
  signal: AbortSignal;
  folders?: readonly string[];
}

export interface ForgeRepository {
  host: string;
  owner: string;
  name: string;
}

export interface Check {
  name: string;
  state: "passed" | "failed" | "pending" | "skipped";
  url: string | null;
}

export interface Checks {
  summary: "none" | "pending" | "passed" | "failed";
  counts: Record<Check["state"], number>;
  items: Check[];
  truncated: boolean;
}

export interface PullRequest {
  number: number;
  url: string | null;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
  head: string;
  base: string;
  headCommit: string;
  checks: Checks;
}

export interface NewPullRequest {
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

export type Account = Result<"forge.account">;

export interface Forge {
  id: ParsedParams<"forge.account">["forge"];
  repositoryOf(remoteUrl: string): ForgeRepository | null;
  account(request: ForgeRequest, refresh?: boolean): Promise<Account>;
  findPullRequest(
    repository: ForgeRepository,
    branch: string,
    request: ForgeRequest,
  ): Promise<PullRequest | null>;
  readPullRequest(
    repository: ForgeRepository,
    number: number,
    request: ForgeRequest,
  ): Promise<PullRequest>;
  createPullRequest(
    repository: ForgeRepository,
    input: NewPullRequest,
    request: ForgeRequest,
  ): Promise<PullRequest & { existing: boolean }>;
  defaultBranch(repository: ForgeRepository, request: ForgeRequest): Promise<string>;
}

interface Options {
  forges: readonly Forge[];
  notOnForge: string;
  targets: GitTargets;
  runGit: RunGit;
  clock: SessionClock;
}

export class Forges {
  #options: Options;
  #stop = new AbortController();

  constructor(options: Options) {
    this.#options = options;
  }

  stop(): void {
    this.#stop.abort();
  }

  account({ forge, refresh }: ParsedParams<"forge.account">): Promise<Account> {
    const provider = this.#options.forges.find((entry) => entry.id === forge);
    if (!provider)
      throw new MethodError(errorCode.invalidParams, "The server does not know this forge.");
    return provider.account(
      { startedAt: this.#options.clock.now(), signal: this.#stop.signal },
      refresh,
    );
  }

  async forTarget(target: GitTarget, request: ForgeRequest) {
    const { targets, runGit, forges, notOnForge } = this.#options;
    const run: Run = (command) =>
      runGit({
        ...command,
        startedAt: request.startedAt,
        signal: request.signal,
        timeLimitMs: 30_000,
      });
    const folder = await targets.folder(target);
    const repository = await targets.repository(run, folder);
    if (!repository)
      throw new MethodError(errorCode.notARepository, "This folder is not in a Git repository.");
    const hidden = { folders: hiddenFolders(folder, repository.root) };
    const git = (args: string[]) =>
      run({ cwd: repository.root, args, maxStdout: maxSmallOutputBytes, overflow: "fail" });
    const head = await git(["symbolic-ref", "--quiet", "HEAD"]);
    if (head.code !== 1) checkExit(head, hidden);
    const ref = outputLines(head.stdout, 1)[0];
    const branch = ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
    const names = await git(["remote"]);
    checkExit(names, hidden);
    const remote = await chooseRemote(
      { run, repository },
      names.stdout.toString().split("\n").filter(Boolean),
      branch,
      "push",
    );
    const output = await git(["remote", "get-url", "--push", "--end-of-options", remote]);
    const end = output.stdout.indexOf(10);
    const url = end < 0 ? undefined : decodeLine(output.stdout.subarray(0, end));
    if (output.code !== 0 || !url)
      throw new MethodError(errorCode.noRemote, "This repository has no usable push remote.");
    for (const forge of forges) {
      const found = forge.repositoryOf(url);
      if (found) return { forge, repository: found };
    }
    throw new MethodError(errorCode.notOnForge, notOnForge);
  }
}
