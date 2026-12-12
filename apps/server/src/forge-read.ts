import { errorCode, type GitTarget, type ParsedParams, type Result } from "@whaleshark/protocol";
import type { DatabaseSync } from "node:sqlite";
import { ForgeCursors, repositoryKey } from "./forge-cache.ts";
import type { ForgePage, Forges, UnlinkedPull } from "./forge.ts";
import { startText } from "./forge-start.ts";
import { MethodError } from "./method-error.ts";

type List = "forge.issues" | "forge.pullRequests";

export async function resolveForge(forges: Forges, target: GitTarget) {
  const request = forges.request();
  const location = await forges.locate(target, request);
  request.folders = location.folders;
  const { forge, repository: repo } = await forges.forTarget(
    { ...location, branch: await forges.branch(location) },
    request,
  );
  return { forge, repo, request };
}

export function linkedSessions(db: DatabaseSync) {
  return db.prepare(`
    SELECT session_id FROM session_pull_requests
    WHERE forge = ? AND host = ? AND owner = ? COLLATE NOCASE AND name = ? COLLATE NOCASE AND number = ?
    ORDER BY linked_at DESC, session_id LIMIT ?`);
}

export function forgeReads(forges: Forges, db: DatabaseSync) {
  const cursors = new ForgeCursors();
  const links = linkedSessions(db);

  async function resolve({ target, refresh = false }: { target: GitTarget; refresh?: boolean }) {
    const { forge, repo, request } = await resolveForge(forges, target);
    const { host, owner, name } = repo;
    const repository = { forge: forge.id, owner, name };
    async function withAccount<T>(load: (login: string, force: boolean) => Promise<T | undefined>) {
      let force = refresh;
      for (;;) {
        const account = await forge.account(request, force);
        if (account.state !== "signed-in")
          throw new MethodError(
            account.state === "unavailable" ? errorCode.forgeUnavailable : errorCode.forgeSignedOut,
            account.message,
          );
        const value = await load(account.login, force);
        if (value !== undefined) return value;
        force = false;
      }
    }
    function read<T extends object>(params: readonly unknown[], load: () => Promise<T>) {
      return withAccount((login, force) => forge.cache.read(repo, login, params, force, load));
    }
    const withSessions = <T extends UnlinkedPull>(pull: T) => ({
      ...pull,
      sessions: links
        .all(forge.id, host, owner, name, pull.number, 10)
        .map((row) => String(row.session_id)),
    });
    const binding = (...params: unknown[]) =>
      JSON.stringify([forge.id, repositoryKey(repo), ...params]);
    const comments = (number: number, page: Result<"forge.comments">) => ({
      ...page,
      next: cursors.issue(binding("forge.comments", number), page.next),
    });
    return { forge, repo, repository, request, read, withAccount, withSessions, binding, comments };
  }

  function continuation(key: string, position: number, page: ForgePage<unknown>) {
    const reached = position + page.items.length + page.unreadable;
    const capped = reached >= 1000 && (page.total > 1000 || page.next !== null);
    const next = reached >= 1000 ? null : cursors.issue(key, page.next, reached);
    return { next, capped };
  }

  async function list<T>(
    method: List,
    params: ParsedParams<List>,
    load: (
      context: Awaited<ReturnType<typeof resolve>>,
      after: string | null,
      size: number,
    ) => Promise<ForgePage<T>>,
  ) {
    const context = await resolve(params);
    const { repository, read, binding, withSessions } = context;
    const { limit = 30, cursor } = params;
    const filter = { state: "open", sort: "updated", ...params.filter };
    const key = binding(method, filter, limit);
    const { after, position } = cursors.open(key, cursor);
    const page = await read([method, filter, limit, after, position], () =>
      load(context, after, Math.min(1000 - position, limit)),
    );
    return { page: { ...page, repository, ...continuation(key, position, page) }, withSessions };
  }

  return {
    "forge.runs": async (params: ParsedParams<"forge.runs">) => {
      const { forge, repo, request, repository, binding, withAccount } = await resolve(params);
      const { filter = {}, limit = 30, cursor } = params;
      const { pullRequest, ...fields } = filter;
      return withAccount(async (login, force) => {
        const effective = { ...fields };
        if (pullRequest !== undefined) {
          const branch = await forge.cache.read(
            repo,
            login,
            ["forge.runBranch", pullRequest],
            force || cursor !== undefined,
            () => forge.runBranch(repo, pullRequest, request),
          );
          if (branch === undefined) return;
          effective.branch = branch;
        }
        const key = binding("forge.runs", pullRequest, effective, limit);
        const { after, position } = cursors.open(key, cursor);
        const page = await forge.cache.read(
          repo,
          login,
          ["forge.runs", pullRequest, effective, limit, after, position],
          force,
          () => forge.listRuns(repo, effective, after, limit, request),
        );
        if (!page) return;
        return { ...page, repository, ...continuation(key, position, page) };
      });
    },
    "forge.run": async (params: ParsedParams<"forge.run">) => {
      const { forge, repo, request, repository, read } = await resolve(params);
      const run = await read(["forge.run", params.run], () =>
        forge.readRun(repo, params.run, request),
      );
      return { repository, run };
    },
    "forge.issues": async (params: ParsedParams<"forge.issues">) => {
      const { page } = await list("forge.issues", params, ({ forge, repo, request }, after, size) =>
        forge.listIssues(repo, params.filter ?? {}, after, size, request),
      );
      return page;
    },
    "forge.pullRequests": async (params: ParsedParams<"forge.pullRequests">) => {
      const { page, withSessions } = await list(
        "forge.pullRequests",
        params,
        ({ forge, repo, request }, after, size) =>
          forge.listPullRequests(repo, params.filter ?? {}, after, size, request),
      );
      return { ...page, items: page.items.map(withSessions) };
    },
    "forge.issue": async (params: ParsedParams<"forge.issue">) => {
      const { forge, repo, request, repository, read, comments } = await resolve(params);
      const { number } = params;
      const issue = await read(["forge.issue", number], () =>
        forge.readIssue(repo, number, request),
      );
      return { repository, issue: { ...issue, commentPage: comments(number, issue.commentPage) } };
    },
    "forge.pullRequest": async (params: ParsedParams<"forge.pullRequest">) => {
      const { forge, repo, request, repository, read, comments, withSessions } =
        await resolve(params);
      const { number } = params;
      const pull = await read(["forge.pullRequest", number], () =>
        forge.readPullRequestFull(repo, number, request),
      );
      return {
        repository,
        pullRequest: { ...withSessions(pull), commentPage: comments(number, pull.commentPage) },
      };
    },
    "forge.changedFiles": async (params: ParsedParams<"forge.changedFiles">) => {
      const { forge, repo, request, read, binding } = await resolve(params);
      const { number, cursor } = params;
      const key = binding("forge.changedFiles", number, 100);
      const { after } = cursors.open(key, cursor);
      const page = await read(["forge.changedFiles", number, after], () =>
        forge.listChangedFiles(repo, number, after, request),
      );
      return { ...page, next: cursors.issue(key, page.next) };
    },
    "forge.fileDiff": async (params: ParsedParams<"forge.fileDiff">) => {
      const { forge, repo, request, read } = await resolve(params);
      const { number, path } = params;
      return read(["forge.fileDiff", number, path], () =>
        forge.readFileDiff(repo, number, path, request),
      );
    },
    "forge.startText": async (params: ParsedParams<"forge.startText">) => {
      const { forge, repo, request, read } = await resolve(params);
      const { number, kind } = params;
      return read(["forge.startText", kind, number], async () =>
        startText(repo, await forge.readStartItem(repo, kind, number, request)),
      );
    },
    "forge.comments": async (params: ParsedParams<"forge.comments">) => {
      const { forge, repo, request, read, comments, binding } = await resolve(params);
      const { number, cursor } = params;
      const { after } = cursors.open(binding("forge.comments", number), cursor);
      return comments(
        number,
        await read(["forge.comments", number, after], () =>
          forge.listComments(repo, number, after, request),
        ),
      );
    },
    "forge.comment": async (params: ParsedParams<"forge.comment">) => {
      const { forge, repo, request, read } = await resolve(params);
      return {
        comment: await read(["forge.comment", params.id], () =>
          forge.readComment(repo, params.id, request),
        ),
      };
    },
    "forge.choices": async (params: ParsedParams<"forge.choices">) => {
      const { forge, repo, request, read } = await resolve(params);
      return read(["forge.choices"], () => forge.listChoices(repo, request));
    },
  };
}
