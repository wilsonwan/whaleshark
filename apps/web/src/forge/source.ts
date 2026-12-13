import type { Params, Result, ForgePullRequestSummary } from "@whaleshark/protocol";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import type { ArchivePart } from "../sessions/merged-archive";
import { missingMachine, splitId } from "../sessions/whole-id";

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
  | "logSearch";
export type Write =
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
  | "cancelRun";
export type Request<K extends Read | Write> = Omit<Params<`forge.${K}`>, "target" | "forge">;
export type Reply<K extends Read | Write> = Result<`forge.${K}`>;
export type ForgeSource = {
  [K in Read | Write]: (params: Request<K>) => Promise<Outcome<Reply<K>>>;
};
export type RoutedForge = ForgeSource & {
  current?: () => boolean;
};

export function routeForge(
  project: string,
  lookup: (machine: string) => ArchivePart | undefined,
): RoutedForge {
  const parsed = splitId(project);
  const part = parsed && lookup(parsed.machine);
  const source: ForgeSource | undefined = parsed ? part?.source.forge(parsed.id) : undefined;
  const member = () =>
    !!(parsed && part?.source.getState()?.projects.some((p) => p.id === parsed.id));
  const identity = () => parsed && part?.projectIdentity?.(parsed.id);
  const original = member() ? identity() : undefined;
  const listed = () =>
    member() && (!part?.projectIdentity || (!!original && identity() === original));
  async function send<K extends Read | Write>(
    key: K,
    params: Request<K>,
  ): Promise<Outcome<Reply<K>>> {
    if (!parsed || !part || !source || lookup(parsed.machine) !== part)
      return failed(missingMachine);
    if (!listed()) return failed("Project not found.", "not_found");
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
  return {
    current: () =>
      !!parsed && !!part && lookup(parsed.machine) === part && !part.retired.aborted && listed(),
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
    logSearch: (p) => send("logSearch", p),
  };
}
