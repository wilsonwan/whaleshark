import {
  errorCode,
  refPartSchema,
  sameRepository,
  type GitTarget,
  type ParsedParams,
  type Result,
  type ForgeIssue,
  type ForgePerson,
  type ForgeLabel,
  type ForgeMilestone,
  type ForgeIssueFilter,
  type ForgeIssueSummary,
  type ForgePullRequest,
  type ForgePullRequestFilter,
  type ForgePullRequestSummary,
  type ForgeComment,
  type ForgeRun,
  type ForgeRunFilter,
  type ForgeRunSummary,
} from "@whaleshark/protocol";
import type { StartItem } from "./forge-start.ts";
import type { ForgeCache } from "./forge-cache.ts";
import { fetchRemotes } from "./project-origins.ts";
import { configValue, chooseRemote, currentBranch, remoteNames } from "./git-remote.ts";
import type { RunGit } from "./git-run.ts";
import {
  checkExit,
  decodeLine,
  hiddenFolders,
  maxSmallOutputBytes,
  type GitTargets,
  type Hidden,
  type Run,
} from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export interface ForgeRequest {
  startedAt: number;
  signal: AbortSignal;
  folders?: readonly string[];
  scrub?: (text: string) => string;
  writeGuard?: {
    verifyCheckout: () => Promise<void>;
    verify: () => Promise<void>;
    expectedBase?: string;
    login: string;
    outcome: { status?: "sent" | "accepted" };
  };
}

export interface ForgeRepository {
  host: string;
  owner: string;
  name: string;
}

export interface Check {
  approvalRun?: string;
  run?: string;
  job?: string;
  name: string;
  state: "passed" | "failed" | "pending" | "skipped";
  url: string | null;
  result?: ForgeRunSummary["result"];
  startedAt?: number | null;
  completedAt?: number | null;
}

export interface Checks {
  held?: number;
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

export interface PullStack {
  number: number;
  size: number;
  base: string;
  /** Bottom first. */
  entries: { number: number; open: boolean }[];
}

/** An absent field was not read. */
export interface PullDetails {
  mergeable?: ForgePullRequestSummary["mergeable"];
  review?: ForgePullRequestSummary["review"];
  reviewRequested?: boolean;
  fromFork?: boolean;
  stack?: PullStack | null;
  /** Automatic merging is on, or it is in a merge queue. It means nothing unless the state is open. */
  landing?: boolean;
}

export interface ForgeItem {
  repository: ForgeRepository;
  number: number;
}

export type ItemReading =
  | { kind: "pullRequest"; pull: PullRequest; details: PullDetails }
  | {
      kind: "issue";
      issue: { number: number; url: string | null; title: string; state: "open" | "closed" };
    };

export interface NewPullRequest {
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

export type Account = Result<"forge.account">;

export interface RunBranch {
  branch: string;
  fork?: { repository: string; commit: string };
}

export interface ForgePage<T> {
  items: T[];
  next: string | null;
  total: number;
  unreadable: number;
}

export type UnlinkedPull = Omit<ForgePullRequestSummary, "sessions">;
export type UnlinkedPullFull = Omit<ForgePullRequest, "sessions">;

export interface ForgeWriteRequest extends ForgeRequest {
  pullRequestOnly?: boolean;
  login: string;
}

type WriteFields<P> = P extends unknown
  ? Omit<P, "target" | "repository" | "login" | "number">
  : never;

type WriteInput<
  M extends
    | "forge.createIssue"
    | "forge.setLabels"
    | "forge.setAssignees"
    | "forge.setMilestone"
    | "forge.editIssue"
    | "forge.setIssueState"
    | "forge.lineComment"
    | "forge.requestReviews"
    | "forge.review"
    | "forge.merge"
    | "forge.revertPullRequest"
    | "forge.editPullRequest"
    | "forge.setAutoMerge",
> = WriteFields<ParsedParams<M>>;

export type LogSink = (chunk: Buffer) => Promise<void>;

export interface Forge {
  restoreRateLimit(until: number): void;
  watchState(
    repository: ForgeRepository,
    number: number,
    since: import("./watch-state.ts").Cursor | null,
    request: ForgeRequest,
  ): Promise<import("./watch-state.ts").Reading>;
  /** A null sink checks access to the finished job without requesting the log. */
  downloadLog(
    repository: ForgeRepository,
    job: string,
    sink: LogSink | null,
    request: ForgeRequest,
  ): Promise<void>;
  addLineComment(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.lineComment">,
    request: ForgeWriteRequest,
  ): Promise<ForgeComment>;
  reply(
    repository: ForgeRepository,
    number: number,
    threadId: string,
    body: string,
    request: ForgeWriteRequest,
  ): Promise<ForgeComment>;
  review(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.review">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.review">["review"]>;
  setThreadResolved(
    repository: ForgeRepository,
    number: number,
    threadId: string,
    resolved: boolean,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.resolveThread">["thread"]>;
  editPullRequest(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.editPullRequest">,
    request: ForgeWriteRequest,
  ): Promise<UnlinkedPull>;
  requestReviews(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.requestReviews">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.requestReviews">>;
  revertPullRequest(
    repo: ForgeRepository,
    number: number,
    input: WriteInput<"forge.revertPullRequest">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.revertPullRequest">>;
  setDraft(
    repository: ForgeRepository,
    number: number,
    draft: boolean,
    request: ForgeWriteRequest,
  ): Promise<UnlinkedPull>;
  updateBranch(
    repository: ForgeRepository,
    number: number,
    expectedHead: string,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.updateBranch">>;
  previewStackMerge(
    repo: ForgeRepository,
    n: number,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.previewStackMerge">>;
  mergeStack(
    repo: ForgeRepository,
    n: number,
    plan: Result<"forge.previewStackMerge">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.mergeStack">>;
  merge(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.merge">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.merge">>;
  setAutoMerge(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.setAutoMerge">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.setAutoMerge">["autoMerge"]>;
  setPullRequestState(
    repository: ForgeRepository,
    number: number,
    state: "open" | "closed",
    request: ForgeWriteRequest,
  ): Promise<UnlinkedPull>;
  createIssue(
    repository: ForgeRepository,
    input: WriteInput<"forge.createIssue">,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.createIssue">>;
  editIssue(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.editIssue">,
    request: ForgeWriteRequest,
  ): Promise<ForgeIssueSummary>;
  setIssueState(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.setIssueState">,
    request: ForgeWriteRequest,
  ): Promise<ForgeIssueSummary>;
  addComment(
    repository: ForgeRepository,
    number: number,
    body: string,
    request: ForgeWriteRequest,
  ): Promise<ForgeComment>;
  setLabels(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.setLabels">,
    request: ForgeWriteRequest,
  ): Promise<ForgeLabel[]>;
  setAssignees(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.setAssignees">,
    request: ForgeWriteRequest,
  ): Promise<ForgePerson[]>;
  setMilestone(
    repository: ForgeRepository,
    number: number,
    input: WriteInput<"forge.setMilestone">,
    request: ForgeWriteRequest,
  ): Promise<ForgeMilestone | null>;
  addSubIssue(
    repository: ForgeRepository,
    number: number,
    child: number,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.addSubIssue">["subIssues"]>;
  removeSubIssue(
    repository: ForgeRepository,
    number: number,
    child: number,
    request: ForgeWriteRequest,
  ): Promise<Result<"forge.removeSubIssue">["subIssues"]>;
  rerunRun(
    repository: ForgeRepository,
    runId: string,
    input: { failedOnly: boolean },
    request: ForgeWriteRequest,
  ): Promise<ForgeRunSummary>;
  approveRun(
    repository: ForgeRepository,
    run: string,
    headCommit: string,
    request: ForgeWriteRequest,
  ): Promise<ForgeRunSummary>;
  cancelRun(
    repository: ForgeRepository,
    runId: string,
    expectedAttempt: number | undefined,
    request: ForgeWriteRequest,
  ): Promise<ForgeRunSummary>;
  readonly cache: ForgeCache;
  runBranch(repository: ForgeRepository, number: number, request: ForgeRequest): Promise<RunBranch>;
  listRuns(
    repository: ForgeRepository,
    filter: ForgeRunFilter & Partial<RunBranch>,
    cursor: string | null,
    limit: number,
    request: ForgeRequest,
  ): Promise<ForgePage<ForgeRunSummary> & { capped: boolean }>;
  readRun(repository: ForgeRepository, run: string, request: ForgeRequest): Promise<ForgeRun>;
  listIssues(
    repository: ForgeRepository,
    filter: ForgeIssueFilter,
    cursor: string | null,
    limit: number,
    request: ForgeRequest,
  ): Promise<ForgePage<ForgeIssueSummary>>;
  listPullRequests(
    repository: ForgeRepository,
    filter: ForgePullRequestFilter,
    cursor: string | null,
    limit: number,
    request: ForgeRequest,
  ): Promise<ForgePage<UnlinkedPull>>;
  readIssue(
    repository: ForgeRepository,
    number: number,
    request: ForgeRequest,
  ): Promise<ForgeIssue>;
  readPullRequestFull(
    repository: ForgeRepository,
    number: number,
    request: ForgeRequest,
  ): Promise<UnlinkedPullFull>;
  readComparison(
    repository: ForgeRepository,
    number: number,
    request: ForgeRequest,
  ): Promise<Pick<PullRequest, "headCommit" | "base" | "number">>;
  listChangedFiles(
    repository: ForgeRepository,
    number: number,
    cursor: string | null,
    request: ForgeRequest,
  ): Promise<Result<"forge.changedFiles">>;
  readFileDiff(
    repository: ForgeRepository,
    number: number,
    path: string,
    request: ForgeRequest,
    range?: { since: string; head: string },
  ): Promise<Result<"forge.fileDiff">>;
  readStartItem(
    repository: ForgeRepository,
    kind: ParsedParams<"forge.startText">["kind"],
    number: number,
    request: ForgeRequest,
  ): Promise<StartItem>;
  listComments(
    repository: ForgeRepository,
    number: number,
    cursor: string | null,
    request: ForgeRequest,
  ): Promise<Result<"forge.comments">>;
  readComment(
    repository: ForgeRepository,
    id: string,
    request: ForgeRequest,
  ): Promise<ForgeComment>;
  listChoices(
    repository: ForgeRepository,
    request: ForgeRequest,
    reviewers?: boolean,
    after?: string,
    teamOffset?: number,
  ): Promise<Result<"forge.choices">>;
  id: ParsedParams<"forge.account">["forge"];
  repositoryOf(remoteUrl: string): ForgeRepository | null;
  /** The issue or pull request a web address names. */
  itemOf(url: string): ForgeItem | null;
  /**
   * Reads issues and pull requests together. The answer has the order of `items`, with the error
   * of each one that could not be read.
   */
  readItems(
    items: readonly ForgeItem[],
    request: ForgeRequest,
  ): Promise<(ItemReading | MethodError)[]>;
  account(request: ForgeRequest, refresh?: boolean): Promise<Account>;
  findPullRequest(
    repository: ForgeRepository,
    branch: string,
    request: ForgeRequest,
    base?: string,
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

export type ForgeLocation = Awaited<ReturnType<Forges["locate"]>>;

export class UnsupportedRemote extends MethodError {
  readonly remote: string;

  constructor(remote: string, message: string) {
    super(errorCode.notOnForge, message);
    this.remote = remote;
  }
}

export function unavailableRemote(error: unknown) {
  return (
    error instanceof UnsupportedRemote ||
    (error instanceof MethodError && error.code === errorCode.noRemote)
  );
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

  get stopped() {
    return this.#stop.signal.aborted;
  }

  provider(forge: string) {
    const provider = this.#options.forges.find((entry) => entry.id === forge);
    if (!provider) throw new MethodError(errorCode.notOnForge, this.#options.notOnForge);
    return provider;
  }

  itemOf(url: string) {
    for (const forge of this.#options.forges) {
      const item = forge.itemOf(url);
      if (item) return { forge, ...item };
    }
    throw new MethodError(
      errorCode.invalidParams,
      "This is not the address of an issue or a pull request.",
    );
  }

  request(folders: readonly string[] = []): ForgeRequest {
    return { startedAt: this.#options.clock.now(), signal: this.#stop.signal, folders };
  }

  account({ forge, refresh }: ParsedParams<"forge.account">): Promise<Account> {
    const provider = this.#options.forges.find((entry) => entry.id === forge);
    if (!provider)
      throw new MethodError(errorCode.invalidParams, "The server does not know this forge.");
    return provider.account(this.request(), refresh);
  }

  async locate(target: GitTarget, request: ForgeRequest) {
    const { targets, runGit } = this.#options;
    const run: Run = (command) => {
      request.signal.throwIfAborted();
      return runGit({
        ...command,
        startedAt: request.startedAt,
        signal: request.signal,
        timeLimitMs: 30_000,
      });
    };
    const folder = await targets.folder(target);
    const repository = await targets.repository(run, folder);
    if (!repository)
      throw new MethodError(errorCode.notARepository, "This folder is not in a Git repository.");
    return { run, folder, repository, folders: hiddenFolders(folder, repository.root) };
  }

  async branch(location: ForgeLocation) {
    return currentBranch(location.run, location.repository.root, location);
  }

  async forFetch(
    run: Run,
    root: string,
    hidden: Hidden,
    wanted: { forge: string; owner: string; name: string; host?: string; remote?: string },
  ) {
    const forge = this.provider(wanted.forge);
    const output = await run({
      cwd: root,
      args: ["remote", "-v"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(output, hidden);
    const matches: { remote: string; repository: ForgeRepository }[] = [];
    for (const { name, url } of fetchRemotes(output.stdout.toString("utf8"))) {
      const repository = forge.repositoryOf(url);
      if (
        repository &&
        (!wanted.host || repository.host === wanted.host) &&
        sameRepository(repository, wanted) &&
        refPartSchema.safeParse(name).success
      )
        matches.push({ repository, remote: name });
    }
    const selected = matches.find((m) => m.remote === wanted.remote) ?? matches[0];
    if (selected) return { forge, ...selected, matches };
    throw new MethodError(
      errorCode.noRemote,
      `No Git remote in this folder fetches from ${wanted.owner}/${wanted.name}. Add one in Git and try again.`,
    );
  }

  async forTarget(
    target: GitTarget | (ForgeLocation & { branch: string | null }),
    request: ForgeRequest,
    browse = false,
  ) {
    const location = "repository" in target ? target : await this.locate(target, request);
    const { run, repository } = location;
    const branch = "branch" in target ? target.branch : await this.branch(location);
    const names = await remoteNames(run, repository.root, location);
    const tracked =
      browse && branch ? await configValue(location, `branch.${branch}.remote`) : undefined;
    const canFetch = tracked && names.includes(tracked);
    if (!canFetch || names.length === 1) {
      try {
        const remote = await chooseRemote({ run, repository }, names, branch, "push");
        return { ...(await this.forRemote(location, remote)), remote };
      } catch (error) {
        if (!canFetch || !unavailableRemote(error)) throw error;
      }
    }
    const remote = await chooseRemote(location, names, branch, "fetch");
    return { ...(await this.forRemote(location, remote, "fetch")), remote };
  }

  async forRemote(
    { run, repository }: ForgeLocation,
    remote: string,
    purpose: "fetch" | "push" = "push",
  ) {
    const { forges, notOnForge } = this.#options;
    const output = await run({
      cwd: repository.root,
      args: [
        "remote",
        "get-url",
        ...(purpose === "push" ? ["--push"] : []),
        "--end-of-options",
        remote,
      ],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    const end = output.stdout.indexOf(10);
    const url = end < 0 ? undefined : decodeLine(output.stdout.subarray(0, end));
    if (output.code !== 0 || !url)
      throw new MethodError(errorCode.noRemote, `This repository has no usable ${purpose} remote.`);
    for (const forge of forges) {
      const found = forge.repositoryOf(url);
      if (found) return { forge, repository: found };
    }
    throw new UnsupportedRemote(remote, notOnForge);
  }
}
