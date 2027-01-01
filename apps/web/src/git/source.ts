import type {
  GitComparison,
  Params,
  Result,
  LinkedPullRequest,
  GitDiffResult,
  GitBaseFilesResult,
  GitRepository,
  GitStatusEntry,
} from "@whaleshark/protocol";
import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Outcome } from "../sessions";

export type BranchChoice = Result<"git.branches">["branches"][number];
export type BranchTarget = BranchChoice | { create: string };
export type RepositoryFields = Omit<Params<"git.putOnGitHub">, "target">;
export type RepositoryOwners = Result<"git.repositoryOwners">;
export type Account = Result<"forge.account">;
export type PullRequestReading = Result<"pullRequests.get"> & {
  /** Whether a new pull request joins the session's others instead of replacing one. */
  several?: boolean;
};
export type Comparison = Omit<Params<"pullRequests.generate">, "session">;
export type Suggestion = Result<"pullRequests.generate">;
export type PublishFields = Omit<Params<"pullRequests.publish">, "session">;
export type Published = Result<"pullRequests.publish">;
export type { LinkedPullRequest, GitRepository, GitStatusEntry };
export type GitDiff = GitDiffResult;

export type GitStatus = Result<"git.status">;

export type DiffSide = "staged" | "unstaged" | "base" | "commit";
export type BranchCommits = Result<"git.commits">;

export interface DiffRequest {
  path: string;
  /** For a rename or staged copy. */
  oldPath?: string;
  side: DiffSide;
  comparison?: GitComparison;
  commit?: string;
  ignoreWhitespace?: boolean;
  /** More files to diff the same way; the answer's `more` holds them in order, possibly cut short. */
  more?: readonly DiffFile[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
}

export type BaseFiles = GitBaseFilesResult;

export interface WhitespaceSide {
  side: DiffSide;
  comparison?: GitComparison;
  /** With the side `commit` only. */
  commit?: string;
}
export type WhitespaceOnly = Result<"git.whitespaceOnly">;

export type PathsChange = ({ paths: readonly string[] } | { all: true }) & {
  expected?: Params<"git.stage">["expected"];
};

/** `status` is null when the server could not read it in time after the write: read it again. */
export interface WriteResult {
  status: GitStatus | null;
}

export interface CommitResult extends WriteResult {
  commit: string;
}

export type WrittenMessage = Result<"git.writeMessage">;

export interface StartedBranch extends WriteResult {
  branch: string;
}

export interface PullResult extends WriteResult {
  /** True when the HEAD moved. */
  updated: boolean;
}

export interface PushResult extends WriteResult {
  remote: string;
  branch: string;
}

/**
  A failure carries the server's code and message, or the app's own message when no answer came.
  A failed write gives no status: read it again.
*/
export interface GitSource {
  readonly sample: boolean;
  machine: () => string;
  account: (refresh?: boolean) => Promise<Outcome<Account>>;
  getPullRequest: (session: string) => Promise<Outcome<PullRequestReading>>;
  refreshPullRequest: (session: string, force?: boolean) => Promise<Outcome<PullRequestReading>>;
  generate: (session: string, comparison: Comparison) => Promise<Outcome<Suggestion>>;
  publish: (session: string, fields: PublishFields) => Promise<Outcome<Published>>;
  /** A number that changes each time the app connects, or null while it is not connected. */
  connection: () => number | null;
  subscribeConnection: (listener: () => void) => () => void;
  status: (session: string, after?: GitStatus["next"]) => Promise<Outcome<GitStatus>>;
  diff: (session: string, request: DiffRequest) => Promise<Outcome<GitDiff>>;
<<<<<<< HEAD
  commits: (
    session: string,
    offset: number,
    comparison?: GitComparison,
  ) => Promise<Outcome<BranchCommits>>;
  baseFiles: (
    session: string,
    commit?: string,
    comparison?: GitComparison,
    details?: true,
  ) => Promise<Outcome<BaseFiles>>;
=======
  commits: (session: string, offset: number, lookup?: string) => Promise<Outcome<BranchCommits>>;
  baseFiles: (session: string, commit?: string) => Promise<Outcome<BaseFiles>>;
>>>>>>> 8300bfc966 (Open local commits and pull requests directly from answers)
  whitespaceOnly: (session: string, of: WhitespaceSide) => Promise<Outcome<WhitespaceOnly>>;
  stage: (session: string, change: PathsChange) => Promise<Outcome<WriteResult>>;
  unstage: (session: string, change: PathsChange) => Promise<Outcome<WriteResult>>;
  /** Written by the model that writes titles. The same changes get the same text again. */
  writeMessage: (session: string, staged: boolean) => Promise<Outcome<WrittenMessage>>;
  canCreateBranch: () => boolean;
  canSwitch: () => boolean;
  branches: (session: string, forComparison?: true) => Promise<Outcome<Result<"git.branches">>>;
  switchBranch: (session: string, branch: BranchTarget) => Promise<Outcome<WriteResult>>;
  startBranch: (session: string, hint: string) => Promise<Outcome<StartedBranch>>;
  commit: (
    session: string,
    message: string,
    all?: boolean,
    checkout?: Params<"git.commit">["checkout"],
  ) => Promise<Outcome<CommitResult>>;
  checksPublish?: () => boolean;
  canAutoStage?: () => boolean;
  canStop?: () => boolean;
  stop?: (run: string) => Promise<Outcome<Result<"git.stop">>>;
  fetch: (session: string, run?: string) => Promise<Outcome<WriteResult>>;
  pull: (session: string, run?: string) => Promise<Outcome<PullResult>>;
  push: (
    session: string,
    run?: string,
    expected?: Params<"git.push">["expected"],
    checkout?: Params<"git.push">["checkout"],
  ) => Promise<Outcome<PushResult>>;
  supportsGitHubCreation: () => boolean;
  owners: (session: string) => Promise<Outcome<RepositoryOwners>>;
  putOnGitHub: (session: string, fields: RepositoryFields) => Promise<Outcome<PushResult>>;
}

const GitContext = createContext<GitSource | null>(null);

export function GitProvider({
  source,
  children,
  gitFor,
}: {
  source: GitSource;
  children: ReactNode;
  gitFor?: (machine: string) => GitSource;
}) {
  return createElement(
    GitForMachine.Provider,
    { value: gitFor ?? null },
    createElement(GitContext.Provider, { value: source }, children),
  );
}

const GitForMachine = createContext<((machine: string) => GitSource) | null>(null);
export function useGitSource(machine?: string): GitSource {
  const own = useContext(GitContext);
  const byMachine = useContext(GitForMachine);
  const source = machine && byMachine ? byMachine(machine) : own;
  if (!source) throw new Error("No Git source");
  return source;
}

export function useGitConnection(): number | null {
  const source = useGitSource();
  return useSyncExternalStore(source.subscribeConnection, source.connection, source.connection);
}
