import { errorCode, type Params, type Result } from "@whaleshark/protocol";
import type { DesktopServer, ServerState } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import type {
  CommitResult,
  DiffRequest,
  GitDiff,
  GitSource,
  GitStatus,
  PathsChange,
  PullResult,
  PushResult,
  WriteResult,
} from "./source";

export const noGitSupport = "This server has no Git support yet. Update the server.";

export interface GitServerSource extends GitSource {
  close: () => void;
}

type GitMethod =
  | "git.status"
  | "git.diff"
  | "git.stage"
  | "git.unstage"
  | "git.commit"
  | "git.fetch"
  | "git.pull"
  | "git.push";

export function createGitServerSource(server: DesktopServer): GitServerSource {
  let connection: number | null = null;
  let stateSeen = false;
  const listeners = new Set<() => void>();

  function applyState(state: ServerState) {
    const next = state.state === "connected" ? state.connection : null;
    if (next === connection) return;
    connection = next;
    for (const listener of listeners) listener();
  }

  const stopStates = server.onStateChange((state) => {
    stateSeen = true;
    applyState(state);
  });
  void server.getState().then((first) => {
    if (!stateSeen) applyState(first);
  });

  async function call<M extends GitMethod>(
    method: M,
    params: Params<M>,
  ): Promise<Outcome<Result<M>>> {
    const outcome = await server.request(method, params);
    if (outcome.outcome === "result") return ok(outcome.result);
    if (outcome.outcome === "error") {
      const message = outcome.code === errorCode.unknownMethod ? noGitSupport : outcome.message;
      return failed(message, outcome.code);
    }
    return failed(appFailures[outcome.reason]);
  }

  const writeParams = (session: string, change: PathsChange) =>
    "paths" in change
      ? { target: { session }, paths: [...change.paths] }
      : { target: { session }, all: true as const };

  return {
    sample: false,
    connection: () => connection,
    subscribeConnection: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    status: (session): Promise<Outcome<GitStatus>> => call("git.status", { target: { session } }),
    diff: (session, request: DiffRequest): Promise<Outcome<GitDiff>> =>
      call("git.diff", {
        target: { session },
        path: request.path,
        ...(request.oldPath === undefined ? {} : { oldPath: request.oldPath }),
        side: request.side,
      }),
    stage: (session, change): Promise<Outcome<WriteResult>> =>
      call("git.stage", writeParams(session, change)),
    unstage: (session, change): Promise<Outcome<WriteResult>> =>
      call("git.unstage", writeParams(session, change)),
    commit: (session, message): Promise<Outcome<CommitResult>> =>
      call("git.commit", { target: { session }, message }),
    fetch: (session): Promise<Outcome<WriteResult>> => call("git.fetch", { target: { session } }),
    pull: (session): Promise<Outcome<PullResult>> => call("git.pull", { target: { session } }),
    push: (session): Promise<Outcome<PushResult>> => call("git.push", { target: { session } }),
    close: stopStates,
  };
}
