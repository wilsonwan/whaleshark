import { checkoutChanged } from "./publish";
import {
  errorCode,
  gitTurnChangesFeature,
  gitSwitchFeature,
  gitBranchReviewFeature,
  gitCommitsFeature,
  gitCommitLookupFeature,
  gitCreateBranchFeature,
  type Params,
  type Result,
  putOnGitHubFeature,
  gitPushExpectedFeature,
  gitCommitCheckoutFeature,
  gitPushCheckoutFeature,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerState } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions";
import type {
  CommitResult,
  DiffRequest,
  BaseFiles,
  GitDiff,
  GitSource,
  GitStatus,
  PathsChange,
  PullRequestReading,
  PullResult,
  PushResult,
  WriteResult,
} from "./source";

export const oldForPullRequests = "The server is too old to publish pull requests.";
export const noGitSupport = "The server is too old to work with Git.";

/**
  How long the app waits for each Git write: the server's own time limit for it, from its Git
  section in the protocol README, and 15 seconds for the status it reads after the write.
*/
export const gitWriteTimeoutsMs = {
  stage: 75_000,
  commit: 315_000,
  remote: 135_000,
} as const;

export interface GitServerSource extends GitSource {
  close: () => void;
}

type GitMethod =
  | "forge.account"
  | "pullRequests.get"
  | "pullRequests.refresh"
  | "pullRequests.generate"
  | "pullRequests.publish"
  | "git.status"
  | "git.diff"
  | "git.commits"
  | "git.turnChanges"
  | "git.turnDiff"
  | "git.baseFiles"
  | "git.whitespaceOnly"
  | "git.stage"
  | "git.unstage"
  | "git.commit"
  | "git.writeMessage"
  | "git.branches"
  | "git.switchBranch"
  | "git.createBranch"
  | "git.startBranch"
  | "git.stop"
  | "git.fetch"
  | "git.pull"
  | "git.repositoryOwners"
  | "git.putOnGitHub"
  | "git.push";

function needsBranchReview(params: Params<GitMethod>) {
  if ("comparison" in params || "forComparison" in params || "details" in params) return true;
  if (!("side" in params) || !("path" in params) || params.side === "staged") return false;
  return params.oldPath !== undefined || params.more?.some((file) => file.oldPath !== undefined);
}

export function createGitServerSource(server: DesktopServer): GitServerSource {
  let machine = "";
  let connection: number | null = null;
  let stateSeen = false;
  let createBranch = false;
  let lookupAvailable = false;
  let switching = false;
  let review = false;
  let creation = false;
  let several = false;
  let stops = false;
  let autoStage = false;
  let checksPublish = false;
  let reviewsTurns = false;
  let checksPush = false;
  let checksCommit = false;
  let checksCheckout = false;
  const listeners = new Set<() => void>();

  function applyState(state: ServerState) {
    const next = state.state === "connected" ? state.connection : null;
    lookupAvailable =
      state.state === "connected" &&
      state.features.includes(gitCommitsFeature) &&
      state.features.includes(gitCommitLookupFeature);
    autoStage = state.state === "connected" && state.features.includes("git-auto-stage");
    stops = state.state === "connected" && state.features.includes("git-stop");
    createBranch = state.state === "connected" && state.features.includes(gitCreateBranchFeature);
    review = state.state === "connected" && state.features.includes(gitBranchReviewFeature);
    reviewsTurns = state.state === "connected" && state.features.includes(gitTurnChangesFeature);
    switching = state.state === "connected" && state.features.includes(gitSwitchFeature);
    creation = state.state === "connected" && state.features.includes(putOnGitHubFeature);
    checksPublish = state.state === "connected" && state.features.includes("pull-publish-expected");
    checksCommit = state.state === "connected" && state.features.includes(gitCommitCheckoutFeature);
    checksCheckout = state.state === "connected" && state.features.includes(gitPushCheckoutFeature);
    checksPush = state.state === "connected" && state.features.includes(gitPushExpectedFeature);
    several = state.state === "connected" && state.features.includes("session-links");
    if (next === connection && machine === state.machine) return;
    machine = state.machine ?? "";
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
    timeoutMs?: number,
  ): Promise<Outcome<Result<M>>> {
    if (!review && method.startsWith("git.") && needsBranchReview(params))
      return failed("This server cannot compare branches yet.", errorCode.unknownMethod);
    if ((method === "git.turnChanges" || method === "git.turnDiff") && !reviewsTurns)
      return failed(noGitSupport, errorCode.unsupported);
    const outcome = await server.request(
      method,
      params,
      timeoutMs === undefined ? undefined : { timeoutMs },
    );
    if (outcome.outcome === "result") return ok(outcome.result);
    if (outcome.outcome === "error") {
      const unsupported =
        method === "pullRequests.generate"
          ? "This server cannot suggest pull request text yet."
          : method.startsWith("git.")
            ? noGitSupport
            : oldForPullRequests;
      const message = outcome.code === errorCode.unknownMethod ? unsupported : outcome.message;
      return failed(message, outcome.code);
    }
    return failed(appFailures[outcome.reason]);
  }

  async function checkStatus(
    session: string,
    checkout: Params<"git.commit">["checkout"],
    message = "The checkout changed. Nothing was pushed.",
  ) {
    const latest = await call("git.status", { target: { session } });
    if (!latest.ok) return latest;
    if (checkoutChanged(latest.value.repository, checkout)) return failed<never>(message);
  }

  const reading = (outcome: Outcome<Result<"pullRequests.get">>): Outcome<PullRequestReading> =>
    outcome.ok && several ? ok({ ...outcome.value, several }) : outcome;

  const writeParams = (session: string, change: PathsChange) => ({
    target: { session },
    ...(change.expected && { expected: change.expected }),
    ...("paths" in change ? { paths: [...change.paths] } : { all: true as const }),
  });

  return {
    sample: false,
    checksPublish: () => checksPublish,
    canAutoStage: () => autoStage,
    canStop: () => stops,
    stop: (run) => call("git.stop", { run }),
    machine: () => machine,
    account: (refresh) =>
      call("forge.account", { forge: "github", ...(refresh ? { refresh: true } : {}) }),
    getPullRequest: async (session) => reading(await call("pullRequests.get", { session })),
    refreshPullRequest: async (session, force) =>
      reading(await call("pullRequests.refresh", { session, ...(force ? { force: true } : {}) })),
    generate: (session, comparison) =>
      call("pullRequests.generate", { ...comparison, session }, 135_000),
    publish: (session, fields) => call("pullRequests.publish", { ...fields, session }, 600_000),
    connection: () => connection,
    subscribeConnection: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    status: (session, after): Promise<Outcome<GitStatus>> =>
      call("git.status", { target: { session }, ...(after && { after }) }),
    diff: (session, request: DiffRequest): Promise<Outcome<GitDiff>> =>
      call("git.diff", {
        target: { session },
        path: request.path,
        ...(request.oldPath === undefined ? {} : { oldPath: request.oldPath }),
        side: request.side,
        ...(request.comparison && { comparison: request.comparison }),
        ...(request.commit ? { commit: request.commit } : {}),
        ...(request.ignoreWhitespace ? { ignoreWhitespace: true } : {}),
        ...(request.more === undefined ? {} : { more: [...request.more] }),
      }),
    commits: (session, offset, comparison, lookup) =>
      lookup !== undefined && !lookupAvailable
        ? Promise.resolve(failed<never>(noGitSupport, errorCode.unsupported))
        : call("git.commits", {
            target: { session },
            offset,
            ...(comparison && { comparison }),
            ...(lookup !== undefined && { lookup }),
          }),
    baseFiles: (session, commit, comparison, details): Promise<Outcome<BaseFiles>> =>
      call("git.baseFiles", {
        target: { session },
        ...(commit ? { commit } : {}),
        ...(comparison && { comparison }),
        ...(details && { details }),
      }),
    turnChanges: (session, turn) =>
      call("git.turnChanges", { session, ...(turn !== undefined && { turn }) }),
    turnDiff: (session, turn, path) => call("git.turnDiff", { session, turn, path }),
    whitespaceOnly: (session, of) => call("git.whitespaceOnly", { target: { session }, ...of }),
    stage: (session, change): Promise<Outcome<WriteResult>> =>
      call("git.stage", writeParams(session, change), gitWriteTimeoutsMs.stage),
    unstage: (session, change): Promise<Outcome<WriteResult>> =>
      call("git.unstage", writeParams(session, change), gitWriteTimeoutsMs.stage),
    writeMessage: (session, staged) => call("git.writeMessage", { session, staged }, 135_000),
    canCreateBranch: () => createBranch,
    canSwitch: () => switching,
    branches: (session, forComparison) =>
      call("git.branches", { target: { session }, ...(forComparison && { forComparison }) }),
    switchBranch: (session, branch) =>
      "create" in branch
        ? call(
            "git.createBranch",
            { target: { session }, name: branch.create },
            gitWriteTimeoutsMs.stage,
          )
        : call(
            "git.switchBranch",
            { target: { session }, name: branch.name, remote: branch.remote },
            gitWriteTimeoutsMs.stage,
          ),
    startBranch: (session, hint) =>
      call("git.startBranch", { target: { session }, hint }, gitWriteTimeoutsMs.stage),
    commit: async (session, message, all, checkout): Promise<Outcome<CommitResult>> => {
      if (checkout && !checksCommit) {
        const refusal = await checkStatus(
          session,
          checkout,
          "The checkout changed. Refresh and try again.",
        );
        if (refusal) return refusal;
      }
      return call(
        "git.commit",
        {
          target: { session },
          message,
          ...(all && { all: true as const }),
          ...(checksCommit && checkout && { checkout }),
        },
        gitWriteTimeoutsMs.commit,
      );
    },
    fetch: (session, run): Promise<Outcome<WriteResult>> =>
      call("git.fetch", { target: { session }, ...(run && { run }) }, gitWriteTimeoutsMs.remote),
    pull: (session, run): Promise<Outcome<PullResult>> =>
      call("git.pull", { target: { session }, ...(run && { run }) }, gitWriteTimeoutsMs.remote),
    push: async (session, run, expected, checkout): Promise<Outcome<PushResult>> => {
      if (expected && !checksPush)
        return failed(
          "Committed, but this server cannot check the branch and commit. Check them and push separately.",
        );
      const refusal = checkout && !checksCheckout && (await checkStatus(session, checkout));
      if (refusal) return refusal;
      return call(
        "git.push",
        {
          target: { session },
          ...(run && { run }),
          ...(expected && { expected }),
          ...(checkout && checksCheckout && { checkout }),
        },
        gitWriteTimeoutsMs.remote,
      );
    },
    supportsGitHubCreation: () => creation,
    owners: (session) => call("git.repositoryOwners", { target: { session } }),
    putOnGitHub: async (session, { checkout, ...fields }) => {
      const refusal = checkout && !checksCheckout && (await checkStatus(session, checkout));
      if (refusal) return refusal;
      return call(
        "git.putOnGitHub",
        { target: { session }, ...fields, ...(checksCheckout && checkout && { checkout }) },
        gitWriteTimeoutsMs.remote,
      );
    },
    close: stopStates,
  };
}
