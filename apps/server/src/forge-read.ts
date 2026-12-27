import {
  errorCode,
  sameRepository,
  type GitTarget,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { stat } from "node:fs/promises";
import { refCommit } from "./git-write.ts";
import type { DatabaseSync } from "node:sqlite";
import { ForgeCursors } from "./forge-cache.ts";
import type { ForgePage, ForgeRepository, Forges, UnlinkedPull } from "./forge.ts";
import { startText } from "./forge-start.ts";
import { MethodError } from "./method-error.ts";
import { repositoryKey } from "./repository-key.ts";

export type ForgeDestination = {
  repository: Result<"forge.issue">["repository"];
  login: string;
  checkout: Awaited<ReturnType<typeof checkoutOf>>;
};
type Reader = {
  signal?: AbortSignal;
  expected?: ForgeDestination;
  scrub?: (text: string) => string;
};
type List = "forge.issues" | "forge.pullRequests";

type ReadSource = "issue" | "pullRequest" | ForgeDestination["repository"];

export async function resolveForge(
  forges: Forges,
  target: GitTarget,
  request = forges.request(),
  source?: ReadSource,
) {
  request.signal.throwIfAborted();
  const location = await forges.locate(target, request);
  request.signal.throwIfAborted();
  request.folders = location.folders;
  const branch = await forges.branch(location);
  const {
    forge,
    repository: repo,
    remote,
  } = typeof source === "object"
    ? await forges.forFetch(location.run, location.repository.root, location, source)
    : await forges.forTarget({ ...location, branch }, request, source === "pullRequest");
  request.signal.throwIfAborted();
  return { forge, repo, request, location, branch, remote };
}

type Resolved = Awaited<ReturnType<typeof resolveForge>>;

export async function checkoutOf({ location, branch, remote, repo, request }: Resolved) {
  const { gitDir } = location.repository;
  const { dev, ino } = await stat(gitDir, { bigint: true });
  request.signal.throwIfAborted();
  const head = await refCommit(location, "HEAD");
  request.signal.throwIfAborted();
  return { gitDir, dev, ino, head, branch, remote, host: repo.host };
}

export function checkCheckout(
  actual: ForgeDestination["checkout"],
  expected: ForgeDestination["checkout"],
) {
  if (
    actual.gitDir !== expected.gitDir ||
    actual.dev !== expected.dev ||
    actual.ino !== expected.ino ||
    actual.head !== expected.head ||
    actual.branch !== expected.branch ||
    actual.remote !== expected.remote ||
    actual.host !== expected.host
  )
    changedDestination();
}

export function matchesRepository(
  { forge, repo }: Resolved,
  repository: ForgeDestination["repository"],
) {
  return forge.id === repository.forge && sameRepository(repo, repository);
}

export async function checkDestination(
  resolved: Resolved,
  repository: ForgeDestination["repository"],
  checkout?: ForgeDestination["checkout"],
) {
  if (checkout) checkCheckout(await checkoutOf(resolved), checkout);
  if (!matchesRepository(resolved, repository)) changedDestination();
}

export function changedDestination(): never {
  throw new MethodError(
    errorCode.forgeConflict,
    "The repository or sign-in changed. Load it again, then make your change.",
  );
}

export function linkedSessions(db: DatabaseSync) {
  return db.prepare(`
    SELECT session_id FROM session_pull_requests
    WHERE forge = ? AND host = ? AND owner = ? COLLATE NOCASE AND name = ? COLLATE NOCASE AND number = ?
    ORDER BY linked_at DESC, session_id LIMIT ?`);
}

function seenPulls(db: DatabaseSync) {
  const read = db.prepare(`
    SELECT updated_at FROM forge_seen
    WHERE forge = ? AND host = ? AND owner = ? AND name = ? AND number = ?`);
  const write = db.prepare(`
    INSERT INTO forge_seen (forge, host, owner, name, number, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (forge, host, owner, name, number)
    DO UPDATE SET updated_at = max(updated_at, excluded.updated_at)`);
  return {
    unread(forge: string, { host, owner, name }: ForgeRepository, pull: UnlinkedPull) {
      const row = read.get(forge, host, owner, name, pull.number);
      return row !== undefined && pull.updatedAt > Number(row.updated_at);
    },
    mark(forge: string, { host, owner, name }: ForgeRepository, number: number, at: number) {
      write.run(forge, host, owner, name, number, at);
    },
  };
}

function itemSessions(db: DatabaseSync) {
  const projectOf = db.prepare("SELECT project_id FROM sessions WHERE id = ?");
  const startedFrom = db.prepare(`
    SELECT f.session_id FROM session_forge_items f JOIN sessions s ON s.id = f.session_id
    WHERE s.project_id = ? AND f.kind = ? AND f.number = ?
    ORDER BY f.created DESC, f.session_id LIMIT ?`);
  const onBranch = db.prepare(`
    SELECT session_id FROM worktrees
    WHERE project_id = ? AND branch = ? AND state <> 'removed' AND session_id IS NOT NULL
    ORDER BY created DESC, session_id LIMIT ?`);
  return {
    project(target: GitTarget) {
      if (target.project !== undefined) return target.project;
      const row = target.session === undefined ? undefined : projectOf.get(target.session);
      return row === undefined ? undefined : String(row.project_id);
    },
    startedFrom: (project: string, kind: "issue" | "pullRequest", number: number) =>
      startedFrom.all(project, kind, number, maxItemSessions),
    onBranch: (project: string, branch: string) => onBranch.all(project, branch, maxItemSessions),
  };
}

const maxItemSessions = 10;

function distinctSessions(...groups: Record<string, unknown>[][]) {
  const ids = new Set<string>();
  for (const rows of groups) for (const row of rows) ids.add(String(row.session_id));
  return [...ids].slice(0, maxItemSessions);
}

export function forgeReads(forges: Forges, db: DatabaseSync) {
  const cursors = new ForgeCursors();
  const links = linkedSessions(db);
  const items = itemSessions(db);
  const seen = seenPulls(db);

  async function resolve(
    {
      target,
      refresh = false,
      signal,
      expected,
      scrub,
    }: Reader & { target: GitTarget; refresh?: boolean },
    source?: ReadSource,
  ) {
    const own = forges.request();
    const stop = own.signal;
    if (signal) own.signal = AbortSignal.any([stop, signal]);
    const resolved = await resolveForge(forges, target, own, expected ? undefined : source);
    if (expected) {
      await checkDestination(resolved, expected.repository, expected.checkout);
      own.scrub = scrub;
    }
    const { forge, repo, request } = resolved;
    const { host, owner, name } = repo;
    const repository = { forge: forge.id, owner, name };
    async function withAccount<T>(load: (login: string, force: boolean) => Promise<T | undefined>) {
      let force = refresh;
      for (;;) {
        request.signal.throwIfAborted();
        const account = await forge.account(request, force);
        request.signal.throwIfAborted();
        if (account.state !== "signed-in")
          throw new MethodError(
            account.state === "unavailable" ? errorCode.forgeUnavailable : errorCode.forgeSignedOut,
            account.message,
          );
        if (expected && account.login !== expected.login) changedDestination();
        const value = await load(account.login, force);
        request.signal.throwIfAborted();
        if (value !== undefined) return value;
        force = false;
      }
    }
    function read<T extends object>(
      params: readonly unknown[],
      load: (shared: typeof request) => Promise<T>,
    ) {
      if (expected) return withAccount(() => load(request));
      return withAccount((login, force) =>
        forge.cache.read(
          repo,
          login,
          params,
          force,
          (shared) => load({ ...request, signal: AbortSignal.any([stop, shared]) }),
          signal,
        ),
      );
    }
    function filesFor({ number, comparison }: ParsedParams<"forge.changedFiles">) {
      function changed(): never {
        throw new MethodError(
          errorCode.invalidParams,
          "The repository or item changed. Refresh to continue.",
        );
      }
      if (comparison && !matchesRepository(resolved, comparison.repository)) changed();
      const identity = comparison ? [number, comparison.headCommit, comparison.base] : [number];
      async function check(shared: typeof request) {
        if (!comparison) return;
        const current = await forge.readComparison(repo, number, shared);
        if (
          current.number !== number ||
          current.headCommit !== comparison.headCommit ||
          current.base !== comparison.base
        )
          changed();
      }
      function load<T extends object>(
        method: string,
        key: string | null,
        get: (shared: typeof request) => Promise<T>,
      ) {
        return read([method, ...identity, key], async (shared) => {
          await check(shared);
          const result = await get(shared);
          await check(shared);
          return result;
        });
      }
      return { identity, load };
    }
    const project = items.project(target);
    const withSessions = <T extends UnlinkedPull>(pull: T) => ({
      ...pull,
      sessions: distinctSessions(
        links.all(forge.id, host, owner, name, pull.number, maxItemSessions),
        project === undefined ? [] : items.startedFrom(project, "pullRequest", pull.number),
        project === undefined || pull.fromFork !== false ? [] : items.onBranch(project, pull.head),
      ),
      unread: seen.unread(forge.id, repo, pull),
    });
    const withIssueSessions = <T extends { number: number }>(issue: T) => ({
      ...issue,
      startedSessions: distinctSessions(
        project === undefined ? [] : items.startedFrom(project, "issue", issue.number),
      ),
    });
    const binding = (...params: unknown[]) =>
      JSON.stringify([forge.id, repositoryKey(repo), ...params]);
    const comments = (number: number, page: Result<"forge.comments">) => ({
      ...page,
      next: cursors.issue(binding("forge.comments", number), page.next),
    });
    return {
      forge,
      repo,
      remote: resolved.remote,
      repository,
      request,
      read,
      filesFor,
      withAccount,
      withSessions,
      withIssueSessions,
      binding,
      comments,
    };
  }

  function continuation(key: string, position: number, page: ForgePage<unknown>) {
    const reached = position + page.items.length + page.unreadable;
    const capped = reached >= 1000 && (page.total > 1000 || page.next !== null);
    const next = reached >= 1000 ? null : cursors.issue(key, page.next, reached);
    return { next, capped };
  }

  async function list<T>(
    method: List,
    params: ParsedParams<List> & Reader,
    load: (
      context: Awaited<ReturnType<typeof resolve>>,
      after: string | null,
      size: number,
    ) => Promise<ForgePage<T>>,
  ) {
    const context = await resolve(
      params,
      method === "forge.pullRequests" ? "pullRequest" : undefined,
    );
    const { repository, read, binding, withSessions, withIssueSessions } = context;
    const { limit = 30, cursor } = params;
    const filter = { state: "open", sort: "updated", ...params.filter };
    const key = binding(method, filter, limit);
    const { after, position } = cursors.open(key, cursor);
    const page = await read([method, filter, limit, after, position], (request) =>
      load({ ...context, request }, after, Math.min(1000 - position, limit)),
    );
    return {
      page: { ...page, repository, ...continuation(key, position, page) },
      withSessions,
      withIssueSessions,
    };
  }

  return {
    "forge.runs": async (params: ParsedParams<"forge.runs">) => {
      const { forge, repo, request, repository, binding, withAccount } = await resolve(params);
      const { filter = {}, limit = 30, cursor } = params;
      const { pullRequest } = filter;
      return withAccount(async (login, force) => {
        let effective = filter;
        if (pullRequest !== undefined) {
          const branch = await forge.cache.read(
            repo,
            login,
            ["forge.runBranch", pullRequest],
            force || cursor !== undefined,
            () => forge.runBranch(repo, pullRequest, request),
          );
          if (branch === undefined) return;
          effective = { ...filter, ...branch };
        }
        const key = binding("forge.runs", effective, limit);
        const { after, position } = cursors.open(key, cursor);
        const page = await forge.cache.read(
          repo,
          login,
          ["forge.runs", effective, limit, after, position],
          force,
          () => forge.listRuns(repo, effective, after, limit, request),
        );
        if (!page) return;
        if (pullRequest === undefined)
          return { ...page, repository, ...continuation(key, position, page) };
        const total = position + page.items.length;
        return { ...page, repository, total, next: cursors.issue(key, page.next, total) };
      });
    },
    "forge.run": async (params: ParsedParams<"forge.run"> & Reader) => {
      const { forge, repo, repository, read } = await resolve(
        params,
        params.pullRequest ? "pullRequest" : undefined,
      );
      const run = await read(["forge.run", params.run], (request) =>
        forge.readRun(repo, params.run, request),
      );
      return { repository, run };
    },
    "forge.issues": async (params: ParsedParams<"forge.issues"> & Reader) => {
      const { page, withIssueSessions } = await list(
        "forge.issues",
        params,
        ({ forge, repo, request }, after, size) =>
          forge.listIssues(repo, params.filter ?? {}, after, size, request),
      );
      return { ...page, items: page.items.map(withIssueSessions) };
    },
    "forge.pullRequests": async (params: ParsedParams<"forge.pullRequests"> & Reader) => {
      const { page, withSessions } = await list(
        "forge.pullRequests",
        params,
        ({ forge, repo, request }, after, size) =>
          forge.listPullRequests(repo, params.filter ?? {}, after, size, request),
      );
      return { ...page, items: page.items.map(withSessions) };
    },
    "forge.issue": async (params: ParsedParams<"forge.issue"> & Reader) => {
      const { forge, repo, repository, read, comments, withIssueSessions } = await resolve(params);
      const { number } = params;
      const issue = await read(["forge.issue", number], (request) =>
        forge.readIssue(repo, number, request),
      );
      return {
        repository,
        issue: { ...withIssueSessions(issue), commentPage: comments(number, issue.commentPage) },
      };
    },
    "forge.pullRequest": async (params: ParsedParams<"forge.pullRequest"> & Reader) => {
      const { forge, repo, repository, read, comments, withSessions } = await resolve(
        params,
        "pullRequest",
      );
      const { number } = params;
      const pull = await read(["forge.pullRequest", number], (request) =>
        forge.readPullRequestFull(repo, number, request),
      );
      return {
        repository,
        pullRequest: { ...withSessions(pull), commentPage: comments(number, pull.commentPage) },
      };
    },
    "forge.changedFiles": async (params: ParsedParams<"forge.changedFiles"> & Reader) => {
      const { forge, repo, filesFor, binding } = await resolve(params, "pullRequest");
      const { number, cursor } = params;
      const { identity, load } = filesFor(params);
      const key = binding("forge.changedFiles", ...identity, 100);
      const { after } = cursors.open(key, cursor);
      const page = await load("forge.changedFiles", after, (request) =>
        forge.listChangedFiles(repo, number, after, request),
      );
      return { ...page, next: cursors.issue(key, page.next) };
    },
    "forge.fileDiff": async (params: ParsedParams<"forge.fileDiff"> & Reader) => {
      const { forge, repo, filesFor } = await resolve(params, "pullRequest");
      const { number, path, since, comparison } = params;
      const range = since && comparison ? { since, head: comparison.headCommit } : undefined;
      return filesFor(params).load("forge.fileDiff", JSON.stringify([path, since]), (request) =>
        forge.readFileDiff(repo, number, path, request, range),
      );
    },
    "forge.startText": async (params: ParsedParams<"forge.startText">) => {
      const { forge, repo, read, remote } = await resolve(params, params.repository ?? params.kind);
      const { number, kind } = params;
      const proposal = await read(["forge.startText", kind, number], async (request) =>
        startText(repo, await forge.readStartItem(repo, kind, number, request)),
      );
      return params.repository ? { ...proposal, remote } : proposal;
    },
    "forge.comments": async (params: ParsedParams<"forge.comments"> & Reader) => {
      const { forge, repo, read, comments, binding } = await resolve(
        params,
        params.kind ?? "pullRequest",
      );
      const { number, cursor } = params;
      const { after } = cursors.open(binding("forge.comments", number), cursor);
      return comments(
        number,
        await read(["forge.comments", number, after], (request) =>
          forge.listComments(repo, number, after, request),
        ),
      );
    },
    "forge.comment": async (params: ParsedParams<"forge.comment"> & Reader) => {
      const { forge, repo, read } = await resolve(params, params.kind ?? "pullRequest");
      return {
        comment: await read(["forge.comment", params.id], (request) =>
          forge.readComment(repo, params.id, request),
        ),
      };
    },
    "forge.markSeen": async (params: ParsedParams<"forge.markSeen">) => {
      const { forge, repo } = await resolveForge(forges, params.target, undefined, "pullRequest");
      seen.mark(forge.id, repo, params.number, params.updatedAt);
      return {};
    },
    "forge.choices": async (params: ParsedParams<"forge.choices">) => {
      const { forge, repo, read, binding } = await resolve(
        params,
        params.reviewers ? "pullRequest" : undefined,
      );
      if (!params.reviewers)
        return read(["forge.choices"], (request) => forge.listChoices(repo, request));
      const key = binding("forge.choices");
      const { after, position } = cursors.open(key, params.cursor);
      const page = await read(["forge.choices", "reviews", after, position], (request) =>
        forge.listChoices(repo, request, true, after ?? undefined, position),
      );
      const next =
        page.next || page.teams?.more
          ? cursors.issue(key, page.next ?? "", page.teams?.more ? position + 5 : 0)
          : undefined;
      return { ...page, next: next ?? undefined };
    },
  };
}
