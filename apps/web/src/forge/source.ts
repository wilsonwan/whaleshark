import type { Params, Result, ForgePullRequestSummary } from "@whaleshark/protocol";
import {
  appFailures,
  failed,
  ok,
  type Outcome,
  type ArchivePart,
  missingMachine,
  splitId,
} from "../sessions";

export type Read =
  | "account"
  | "issues"
  | "issue"
  | "pullRequests"
  | "pullRequest"
  | "comments"
  | "comment"
  | "choices"
  | "changedFiles"
  | "fileDiff"
  | "startText"
  | "runs"
  | "run"
  | "log"
  | "logEnd"
  | "logSearch"
  | "markSeen";
export type PullWrite =
  | "editPullRequest"
  | "lineComment"
  | "review"
  | "reply"
  | "resolveThread"
  | "requestReviews"
  | "revertPullRequest"
  | "setDraft"
  | "updateBranch"
  | "merge"
  | "setAutoMerge"
  | "setPullRequestState";
export type Write =
  | PullWrite
  | "createIssue"
  | "editIssue"
  | "setIssueState"
  | "addComment"
  | "setLabels"
  | "setAssignees"
  | "setMilestone"
  | "addSubIssue"
  | "removeSubIssue"
  | "rerunRun"
  | "approveRun"
  | "cancelRun";
export type Stack = "previewStackMerge" | "mergeStack";
type Routed<P> = P extends unknown ? Omit<P, "target" | "forge"> : never;
export type Request<K extends Read | Write | Stack> = Routed<Params<`forge.${K}`>>;
export type Reply<K extends Read | Write | Stack> = Result<`forge.${K}`>;
export type ForgeSource = {
  [K in Read | Write | Stack]: (params: Request<K>) => Promise<Outcome<Reply<K>>>;
};
export type RoutedForge = ForgeSource & {
  stackMerge?: boolean;
  checksComparison?: boolean;
  current?: () => boolean;
};

export function routeForge(
  project: string,
  lookup: (machine: string) => ArchivePart | undefined,
  session?: string,
): RoutedForge {
  const parsed = splitId(project);
  const part = parsed && lookup(parsed.machine);
  const conversation = session ? splitId(session) : undefined;
  const routed =
    parsed && (!session || conversation?.machine === parsed.machine)
      ? conversation
        ? part?.source.forge(parsed.id, conversation.id)
        : part?.source.forge(parsed.id)
      : undefined;
  const source: ForgeSource | undefined = routed;
  const member = () =>
    !!(parsed && part?.source.getState()?.projects.some((p) => p.id === parsed.id));
  const identity = () => parsed && part?.projectIdentity?.(parsed.id);
  const original = member() ? identity() : undefined;
  const listed = () =>
    member() && (!part?.projectIdentity || (!!original && identity() === original));
  async function send<K extends Read | Write | Stack>(
    key: K,
    params: Request<K>,
  ): Promise<Outcome<Reply<K>>> {
    if (!parsed || !part || !source || lookup(parsed.machine) !== part)
      return failed(missingMachine);
    if (!listed()) return failed("Folder not found.", "not_found");
    if (part.retired.aborted || !part.ready()) return failed(appFailures.not_connected);
    const connection = part.source.getConnection();
    const result = await source[key](params);
    return part.retired.aborted ||
      !listed() ||
      !part.ready() ||
      connection !== part.source.getConnection() ||
      lookup(parsed.machine) !== part
      ? failed(appFailures.connection_lost, "repository" in params ? "uncertain" : undefined)
      : result;
  }
  function qualify<T extends ForgePullRequestSummary>(row: T) {
    return { ...row, sessions: row.sessions.map((id) => part!.translate.key(id)) };
  }
  function qualifyPull<T extends ForgePullRequestSummary>(r: Outcome<{ pullRequest: T }>) {
    return r.ok ? ok({ pullRequest: qualify(r.value.pullRequest) }) : r;
  }
  return {
    checksComparison: routed?.checksComparison,
    stackMerge: routed?.stackMerge,
    previewStackMerge: (p) => send("previewStackMerge", p),
    mergeStack: (p) => send("mergeStack", p),
    current: () =>
      !!parsed && !!part && lookup(parsed.machine) === part && !part.retired.aborted && listed(),
    editPullRequest: (p) => send("editPullRequest", p).then(qualifyPull),
    lineComment: (p) => send("lineComment", p),
    review: (p) => send("review", p),
    reply: (p) => send("reply", p),
    resolveThread: (p) => send("resolveThread", p),
    requestReviews: (p) => send("requestReviews", p),
    revertPullRequest: (p) => send("revertPullRequest", p),
    setDraft: (p) => send("setDraft", p).then(qualifyPull),
    updateBranch: (p) => send("updateBranch", p),
    merge: (p) => send("merge", p),
    setAutoMerge: (p) => send("setAutoMerge", p),
    setPullRequestState: (p) => send("setPullRequestState", p).then(qualifyPull),
    createIssue: (p) => send("createIssue", p),
    editIssue: (p) => send("editIssue", p),
    setIssueState: (p) => send("setIssueState", p),
    addComment: (p) => send("addComment", p),
    setLabels: (p) => send("setLabels", p),
    setAssignees: (p) => send("setAssignees", p),
    setMilestone: (p) => send("setMilestone", p),
    addSubIssue: (p) => send("addSubIssue", p),
    removeSubIssue: (p) => send("removeSubIssue", p),
    rerunRun: (p) => send("rerunRun", p),
    approveRun: (p) => send("approveRun", p),
    cancelRun: (p) => send("cancelRun", p),

    account: (p) => send("account", p),
    issues: (p) => send("issues", p),
    issue: (p) => send("issue", p),
    async pullRequests(p) {
      const r = await send("pullRequests", p);
      return r.ok ? ok({ ...r.value, items: r.value.items.map(qualify) }) : r;
    },
    async pullRequest(p) {
      const r = await send("pullRequest", p);
      return r.ok ? ok({ ...r.value, pullRequest: qualify(r.value.pullRequest) }) : r;
    },
    comments: (p) => send("comments", p),
    comment: (p) => send("comment", p),
    choices: (p) => send("choices", p),
    changedFiles: (p) => send("changedFiles", p),
    fileDiff: (p) => send("fileDiff", p),
    startText: (p) => send("startText", p),
    runs: (p) => send("runs", p),
    run: (p) => send("run", p),
    log: (p) => send("log", p),
    logEnd: (p) => send("logEnd", p),
    logSearch: (p) => send("logSearch", p),
    markSeen: (p) => send("markSeen", p),
  };
}
