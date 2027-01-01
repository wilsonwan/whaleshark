import {
  forgeStartRemoteFeature,
  forgeCheckRunFeature,
  forgeRevertFeature,
  forgeStackMergeFeature,
  stackMergeTimeoutMs,
  forgeSinceLookFeature,
  methods,
  errorCode,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions";
import type { RoutedForge, Read, Write, Stack } from "./source";

export function createForgeServerSource(
  server: DesktopServer,
  project: string,
  announces: (feature: string) => boolean = () => false,
  session?: string,
): RoutedForge {
  const target = session ? { session } : { project };
  async function request<M extends `forge.${Read | Write | Stack}`>(
    method: M,
    params: Params<M>,
    writing = false,
  ): Promise<Outcome<Result<M>>> {
    if (
      (method === "forge.previewStackMerge" || method === "forge.mergeStack") &&
      !announces(forgeStackMergeFeature)
    )
      return failed("Update the server to merge a stack.", errorCode.unsupported);
    const timeoutMs =
      method === "forge.mergeStack"
        ? stackMergeTimeoutMs
        : method === "forge.log" || method === "forge.logEnd" || method === "forge.logSearch"
          ? 135000
          : 45000;
    if (writing && !methods[method].params.safeParse(params).success)
      return failed("The request is invalid.", errorCode.invalidParams);
    const reply = await server.request(method, params, { timeoutMs });
    if (reply.outcome === "result") return ok(reply.result);
    if (reply.outcome === "failure")
      return failed(
        appFailures[reply.reason],
        writing && reply.reason !== "not_connected" ? "uncertain" : undefined,
      );
    return failed(
      reply.code === errorCode.unknownMethod
        ? "The server is too old to show the forge."
        : reply.message,
      reply.code,
    );
  }
  return {
    stackMerge: announces(forgeStackMergeFeature),
    previewStackMerge: (p) => request("forge.previewStackMerge", { ...p, target }),
    mergeStack: (p) => request("forge.mergeStack", { ...p, target }, true),
    editPullRequest: (p) => request("forge.editPullRequest", { ...p, target }, true),
    lineComment: (p) => request("forge.lineComment", { ...p, target }, true),
    review: (p) => request("forge.review", { ...p, target }, true),
    reply: (p) => request("forge.reply", { ...p, target }, true),
    resolveThread: (p) => request("forge.resolveThread", { ...p, target }, true),
    requestReviews: (p) => request("forge.requestReviews", { ...p, target }, true),
    revertPullRequest: (p) => request("forge.revertPullRequest", { ...p, target }, true),
    setDraft: (p) => request("forge.setDraft", { ...p, target }, true),
    updateBranch: (p) => request("forge.updateBranch", { ...p, target }, true),
    merge: (p) => request("forge.merge", { ...p, target }, true),
    setAutoMerge: (p) => request("forge.setAutoMerge", { ...p, target }, true),
    setPullRequestState: (p) => request("forge.setPullRequestState", { ...p, target }, true),
    createIssue: (p) => request("forge.createIssue", { ...p, target }, true),
    editIssue: (p) => request("forge.editIssue", { ...p, target }, true),
    setIssueState: (p) => request("forge.setIssueState", { ...p, target }, true),
    addComment: (p) => request("forge.addComment", { ...p, target }, true),
    setLabels: (p) => request("forge.setLabels", { ...p, target }, true),
    setAssignees: (p) => request("forge.setAssignees", { ...p, target }, true),
    setMilestone: (p) => request("forge.setMilestone", { ...p, target }, true),
    addSubIssue: (p) => request("forge.addSubIssue", { ...p, target }, true),
    removeSubIssue: (p) => request("forge.removeSubIssue", { ...p, target }, true),
    rerunRun: ({ pullRequest, ...p }) =>
      request(
        "forge.rerunRun",
        {
          ...p,
          target,
          ...(pullRequest && announces(forgeCheckRunFeature) ? { pullRequest } : {}),
        },
        true,
      ),
    approveRun: (p) => request("forge.approveRun", { ...p, target }, true),
    cancelRun: (p) => request("forge.cancelRun", { ...p, target }, true),
    account: (p) => request("forge.account", { ...p, forge: "github" }),
    issues: (p) => request("forge.issues", { ...p, target }),
    issue: (p) => request("forge.issue", { ...p, target }),
    pullRequests: (p) => request("forge.pullRequests", { ...p, target }),
    async pullRequest(p) {
      const reply = await request("forge.pullRequest", { ...p, target });
      if (!reply.ok) return reply;
      const { repository, pullRequest } = reply.value;
      const viewer = { ...pullRequest.viewer };
      if (viewer.canRequestReviews && !announces("review-requests"))
        viewer.canRequestReviews = false;
      if (viewer.canRevert && !announces(forgeRevertFeature)) viewer.canRevert = false;
      return ok({ repository, pullRequest: { ...pullRequest, viewer } });
    },
    comments: (p) => request("forge.comments", { ...p, target }),
    comment: (p) => request("forge.comment", { ...p, target }),
    choices: (p) => request("forge.choices", { ...p, target }),
    async changedFiles(p) {
      const reply = await request("forge.changedFiles", { ...p, target });
      if (!reply.ok || announces(forgeSinceLookFeature)) return reply;
      return ok({
        ...reply.value,
        items: reply.value.items.map(({ blob: _blob, ...file }) => file),
      });
    },
    fileDiff: (p) => request("forge.fileDiff", { ...p, target }),
    async startText({ repository, ...p }) {
      const match = repository && announces(forgeStartRemoteFeature);
      const reply = await request("forge.startText", {
        ...p,
        target,
        ...(match && { repository }),
      });
      if (match && reply.ok && !reply.value.remote)
        return failed(
          "The server did not give a remote for " + repository.owner + "/" + repository.name + ".",
        );
      return reply;
    },
    runs: (p) => request("forge.runs", { ...p, target }),
    run: (p) => request("forge.run", { ...p, target }),
    log: (p) => request("forge.log", { ...p, target }),
    logEnd: (p) => request("forge.logEnd", { ...p, target }),
    logSearch: (p) => request("forge.logSearch", { ...p, target }),
    markSeen: (p) => request("forge.markSeen", { ...p, target }),
  };
}
