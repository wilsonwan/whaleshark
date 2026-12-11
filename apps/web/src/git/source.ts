import type { GitDiffResult, GitRepository, GitStatusEntry } from "@whaleshark/protocol";
import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Outcome } from "../sessions/project-actions";

export type { GitRepository, GitStatusEntry };
export type GitDiff = GitDiffResult;

export interface GitStatus {
  /** The session's working folder. */
  folder: string;
  /** Null when the folder is not inside a Git working tree. */
  repository: GitRepository | null;
}

export type DiffSide = "staged" | "unstaged";

export interface DiffRequest {
  path: string;
  /** For a staged rename or copy only. */
  oldPath?: string;
  side: DiffSide;
}

export type PathsChange = { paths: readonly string[] } | { all: true };

/** `status` is null when the server could not read it in time after the write: read it again. */
export interface WriteResult {
  status: GitStatus | null;
}

export interface CommitResult extends WriteResult {
  commit: string;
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
  Git for a session's working folder, one action per server method. A failure carries the
  server's code and message, or the app's own message when no answer came. A failed write gives
  no status: read it again.
*/
export interface GitSource {
  readonly sample: boolean;
  /**
    The connection actions go through: a number that changes each time the app connects, or null
    while it is not connected. The mock source stays on one connection until a test changes it.
  */
  connection: () => number | null;
  subscribeConnection: (listener: () => void) => () => void;
  status: (session: string) => Promise<Outcome<GitStatus>>;
  diff: (session: string, request: DiffRequest) => Promise<Outcome<GitDiff>>;
  stage: (session: string, change: PathsChange) => Promise<Outcome<WriteResult>>;
  unstage: (session: string, change: PathsChange) => Promise<Outcome<WriteResult>>;
  commit: (session: string, message: string) => Promise<Outcome<CommitResult>>;
  fetch: (session: string) => Promise<Outcome<WriteResult>>;
  pull: (session: string) => Promise<Outcome<PullResult>>;
  push: (session: string) => Promise<Outcome<PushResult>>;
}

const GitContext = createContext<GitSource | null>(null);

export function GitProvider({ source, children }: { source: GitSource; children: ReactNode }) {
  return createElement(GitContext.Provider, { value: source }, children);
}

export function useGitSource(): GitSource {
  const source = useContext(GitContext);
  if (!source) throw new Error("No Git source");
  return source;
}

/** The Git source, or null where the app is drawn without one, which then has no Git view. */
export function useOptionalGitSource(): GitSource | null {
  return useContext(GitContext);
}

export function useGitConnection(): number | null {
  const source = useGitSource();
  return useSyncExternalStore(source.subscribeConnection, source.connection, source.connection);
}
