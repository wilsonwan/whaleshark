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
export type Request<K extends Read> = Omit<Params<`forge.${K}`>, "target" | "forge">;
export type Reply<K extends Read> = Result<`forge.${K}`>;
export type ForgeSource = { [K in Read]: (params: Request<K>) => Promise<Outcome<Reply<K>>> };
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
  async function read<K extends Read>(key: K, params: Request<K>): Promise<Outcome<Reply<K>>> {
    if (!parsed || !part || !source || lookup(parsed.machine) !== part)
      return failed(missingMachine);
    if (!listed()) return failed("Project not found.", "not_found");
    if (!part.ready()) return failed(appFailures.not_connected);
    const connection = part.source.getConnection();
    const result = await source[key](params);
    return !listed() ||
      !part.ready() ||
      connection !== part.source.getConnection() ||
      lookup(parsed.machine) !== part
      ? failed(appFailures.connection_lost)
      : result;
  }
  function qualify<T extends ForgePullRequestSummary>(row: T) {
    return { ...row, sessions: row.sessions.map((id) => part!.translate.key(id)) };
  }
  return {
    current: listed,
    account: (p) => read("account", p),
    issues: (p) => read("issues", p),
    issue: (p) => read("issue", p),
    async pullRequests(p) {
      const r = await read("pullRequests", p);
      return r.ok ? ok({ ...r.value, items: r.value.items.map(qualify) }) : r;
    },
    async pullRequest(p) {
      const r = await read("pullRequest", p);
      return r.ok ? ok({ ...r.value, pullRequest: qualify(r.value.pullRequest) }) : r;
    },
    comments: (p) => read("comments", p),
    comment: (p) => read("comment", p),
    choices: (p) => read("choices", p),
    changedFiles: (p) => read("changedFiles", p),
    fileDiff: (p) => read("fileDiff", p),
    startText: (p) => read("startText", p),
    runs: (p) => read("runs", p),
    run: (p) => read("run", p),
    log: (p) => read("log", p),
    logSearch: (p) => read("logSearch", p),
  };
}
