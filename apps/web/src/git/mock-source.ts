import { errorCode, type GitComparison, type PullRequestSummary } from "@whaleshark/protocol";
import { appFailures, failed, ok, type Outcome } from "../sessions";
import {
  commit,
  createRepository,
  baseFilesOf,
  diffOf,
  fetch,
  pull,
  push,
  stage,
  statusOf,
  unstage,
  whitespaceOnlyOf,
  type MockRepository,
  type MockRepositoryInit,
} from "./mock-repository";
import { publishSample, readingOf, refreshSample, summaryOf } from "./mock-pull-requests";
import type {
  Account,
  Comparison,
  Suggestion,
  PublishFields,
  CommitResult,
  DiffRequest,
  BaseFiles,
  BranchCommits,
  GitDiff,
  BranchChoice,
  BranchTarget,
  GitSource,
  GitStatus,
  PathsChange,
  PullResult,
  PushResult,
  WhitespaceSide,
  WriteResult,
} from "./source";

export type { MockRepository, MockRepositoryInit } from "./mock-repository";

export type GitAction =
  | "account"
  | "getPullRequest"
  | "refreshPullRequest"
  | "generate"
  | "publish"
  | "status"
  | "diff"
  | "commits"
  | "baseFiles"
  | "whitespaceOnly"
  | "stage"
  | "unstage"
  | "commit"
  | "writeMessage"
  | "branches"
  | "switchBranch"
  | "startBranch"
  | "fetch"
  | "pull"
  | "owners"
  | "putOnGitHub"
  | "push";

export type GitCall =
  | { action: "account"; session?: never; params: { refresh?: boolean } }
  | {
      action: "getPullRequest" | "refreshPullRequest";
      session: string;
      params: { force?: boolean };
    }
  | { action: "generate"; session: string; params: Comparison }
  | { action: "putOnGitHub"; session: string; params: import("./source").RepositoryFields }
  | { action: "publish"; session: string; params: PublishFields }
  | {
      action: "owners" | "status" | "fetch" | "pull" | "push";
      session: string;
      params: Record<string, never>;
    }
<<<<<<< HEAD
  | { action: "branches"; session: string; params: { forComparison?: true } }
  | { action: "commits"; session: string; params: { offset: number; comparison?: GitComparison } }
  | {
      action: "baseFiles";
      session: string;
      params: { commit?: string; comparison?: GitComparison; details?: true };
    }
=======
  | { action: "commits"; session: string; params: { offset: number; lookup?: string } }
  | { action: "baseFiles"; session: string; params: { commit?: string } }
>>>>>>> 8300bfc966 (Open local commits and pull requests directly from answers)
  | { action: "whitespaceOnly"; session: string; params: WhitespaceSide }
  | { action: "diff"; session: string; params: DiffRequest }
  | { action: "stage" | "unstage"; session: string; params: PathsChange }
  | { action: "commit"; session: string; params: { message: string; all?: boolean } }
  | { action: "writeMessage"; session: string; params: { staged: boolean } }
  | { action: "switchBranch"; session: string; params: BranchTarget }
  | { action: "startBranch"; session: string; params: { hint: string } };

export interface MockFailure {
  action: GitAction;
  session?: string;
  code: string;
  message: string;
  once?: boolean;
}

export type HeldCall = GitCall & { release: () => void };

export interface MockGitOptions {
  /** Null: the folder is not in a repository. No entry: the session is not found. */
  repositories: Readonly<Record<string, MockRepositoryInit | null>>;
  failures?: readonly MockFailure[];
  hold?: boolean | readonly GitAction[];
  connected?: boolean;
  account?: Account;
  suggestion?: Suggestion;
  /** What `writeMessage` answers, with a body after the first line. Without it the text is empty. */
  commitText?: () => string;
  onPullRequest?: (
    session: string,
    summary: PullRequestSummary | null,
    repository: MockRepository["linkedRepository"],
  ) => void;
}

export interface MockGitSource extends GitSource {
  /** Oldest first. */
  readonly calls: readonly GitCall[];
  /** Oldest first. */
  pending: () => readonly HeldCall[];
  setMachine: (machine: string) => void;
  setAccount: (account: Account) => void;
  setHold: (hold: boolean | readonly GitAction[]) => void;
  /** Returns a function that takes the failure away. */
  fail: (failure: MockFailure) => () => void;
  /** A dropped connection answers the calls held with `connection_lost`. Connecting again gives a new number. */
  setConnected: (connected: boolean) => void;
  /** Throws for a session with no repository. */
  edit: (session: string, change: (repository: MockRepository) => void) => void;
  omitStatusAfterWrites: (omit: boolean) => void;
}

const notFound = () => failed<never>("This session was not found.", errorCode.notFound);
const notARepository = () =>
  failed<never>("This folder is not in a Git repository.", errorCode.notARepository);
const notAFolder = "/home/dev/code/notes";

export function createMockGitSource(options: MockGitOptions): MockGitSource {
  const initialRepositories = () =>
    new Map<string, MockRepository | null>(
      Object.entries(options.repositories).map(([session, init]) => [
        session,
        init === null ? null : createRepository(init),
      ]),
    );
  const failures: MockFailure[] = [...(options.failures ?? [])];
  const calls: GitCall[] = [];
  const held: { call: HeldCall; settle: (outcome: Outcome<never>) => void }[] = [];
  const listeners = new Set<() => void>();
  let hold = options.hold ?? false;
  let connection: number | null = options.connected === false ? null : 1;
  let lastConnection = 1;
  let omitStatus = false;
  let machine = "sample";
  let repositories = initialRepositories();
  const machines = new Map([[machine, repositories]]);
  let account: Account = options.account ?? { state: "signed-in", login: "sample" };
  let nextNumber = 100;
  function report(session: string, repo: MockRepository) {
    if (repositories.get(session) === repo)
      options.onPullRequest?.(
        session,
        repo.pullRequest ? summaryOf(repo.pullRequest) : null,
        repo.linkedRepository,
      );
  }
  for (const [session, repo] of repositories) if (repo?.pullRequest) report(session, repo);

  const holds = (action: GitAction) => (typeof hold === "boolean" ? hold : hold.includes(action));
  const written = (repository: MockRepository): GitStatus | null =>
    omitStatus ? null : statusOf(repository);

  function failureFor(call: GitCall): Outcome<never> | undefined {
    const index = failures.findIndex(
      (failure) =>
        failure.action === call.action &&
        (failure.session === undefined || failure.session === call.session),
    );
    if (index === -1) return undefined;
    const failure = failures[index]!;
    if (failure.once) failures.splice(index, 1);
    return failed(failure.message, failure.code);
  }

  function answer<T>(
    checkout: typeof repositories,
    call: GitCall,
    act: (repository: MockRepository) => Outcome<T>,
    outside?: () => Outcome<T>,
  ): Outcome<T> {
    const failure = failureFor(call);
    if (failure) return failure;
    if (call.action === "account") return outside ? outside() : notFound();
    if (!checkout.has(call.session)) return notFound();
    const repository = checkout.get(call.session);
    if (!repository) return outside ? outside() : notARepository();
    return act(repository);
  }

  function run<T>(
    call: GitCall,
    act: (repository: MockRepository) => Outcome<T>,
    outside?: () => Outcome<T>,
  ): Promise<Outcome<T>> {
    const checkout = repositories;
    calls.push(call);
    if (connection === null) return Promise.resolve(failed(appFailures.not_connected));
    if (!holds(call.action)) return Promise.resolve(answer(checkout, call, act, outside));
    return new Promise((resolve) => {
      const entry = {
        call: {
          ...call,
          release: () => {
            const at = held.indexOf(entry);
            if (at === -1) return;
            held.splice(at, 1);
            resolve(answer(checkout, call, act, outside));
          },
        } as HeldCall,
        settle: (outcome: Outcome<never>) => resolve(outcome),
      };
      held.push(entry);
    });
  }

  const withStatus = (repository: MockRepository): WriteResult => ({
    status: written(repository),
  });

  const source: MockGitSource = {
    sample: true,
    checksPublish: () => true,
    canAutoStage: () => true,
    machine: () => machine,
    setMachine: (next) => {
      machine = next;
      repositories = machines.get(machine) ?? initialRepositories();
      machines.set(machine, repositories);
      for (const [session, repo] of repositories) if (repo) report(session, repo);
      connection = ++lastConnection;
      for (const listener of listeners) listener();
    },
    setAccount: (next) => {
      account = next;
    },
    account: (refresh) => {
      const read = () => ok(account);
      return run({ action: "account", params: refresh ? { refresh } : {} }, read, read);
    },
    getPullRequest: (session) =>
      run({ action: "getPullRequest", session, params: {} }, (repo) => ok(readingOf(repo))),
    refreshPullRequest: (session, force) =>
      run({ action: "refreshPullRequest", session, params: force ? { force } : {} }, (repo) => {
        refreshSample(repo, !!force);
        if (force) report(session, repo);
        return ok(readingOf(repo));
      }),
    generate: (session, params) =>
      run({ action: "generate", session, params }, (repo) =>
        ok(
          options.suggestion ?? {
            title: "Update the project",
            body: "Revise the examples and their tests.",
            base: params.base ?? repo.suggestedBase ?? "develop",
            generated: true,
            cut: false,
          },
        ),
      ),
    publish: (session, fields) =>
      run({ action: "publish", session, params: fields }, (repo) => {
        const result = publishSample(repo, fields, nextNumber++);
        if (result.ok) report(session, repo);
        return result;
      }),
    connection: () => connection,
    subscribeConnection: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    calls,
    status: (session) =>
      run<GitStatus>(
        { action: "status", session, params: {} },
        (repository) => ok(statusOf(repository)),
        () => ok({ folder: notAFolder, repository: null }),
      ),
    diff: (session, request) =>
      run<GitDiff>({ action: "diff", session, params: request }, (repository) => {
        const { more, ...first } = request;
        const answer = diffOf(
          first.commit
            ? { ...repository, files: [{ path: "welcome.md", worktree: "Welcome!" }] }
            : repository,
          first,
        );
        return ok(
          more === undefined
            ? answer
            : { ...answer, more: more.map((file) => diffOf(repository, { ...first, ...file })) },
        );
      }),
<<<<<<< HEAD
    commits: (session, offset, comparison) =>
      run(
        { action: "commits", session, params: { offset, ...(comparison && { comparison }) } },
        (repository) =>
          ok({
            base: repository.remote ? "origin/main" : null,
            commits:
              repository.remote && !offset
                ? [{ id: "a".repeat(40), subject: "Add a welcome note", at: 1700000000000 }]
                : [],
            more: false,
          }),
=======
    commits: (session, offset, lookup) =>
      run<BranchCommits>(
        { action: "commits", session, params: { offset, ...(lookup && { lookup }) } },
        (repository) =>
          lookup && !"a".repeat(40).startsWith(lookup)
            ? failed("Commit unavailable", errorCode.notFound)
            : ok({
                base: !lookup && repository.remote ? "origin/main" : null,
                commits:
                  (lookup || repository.remote) && !offset
                    ? [{ id: "a".repeat(40), subject: "Add a welcome note", at: 1700000000000 }]
                    : [],
                more: false,
              }),
>>>>>>> 8300bfc966 (Open local commits and pull requests directly from answers)
      ),
    baseFiles: (session, commit, comparison, details) =>
      run<BaseFiles>(
        {
          action: "baseFiles",
          session,
          params: {
            ...(commit && { commit }),
            ...(comparison && { comparison }),
            ...(details && { details }),
          },
        },
        (repository) =>
          ok(
            commit
              ? { base: commit, files: [{ path: "welcome.md", change: "added" }], more: false }
              : baseFilesOf(repository),
          ),
      ),
    whitespaceOnly: (session, of) =>
      run({ action: "whitespaceOnly", session, params: of }, (repository) =>
        ok({ paths: whitespaceOnlyOf(repository, of.side), more: false }),
      ),
    stage: (session, change) =>
      run<WriteResult>({ action: "stage", session, params: change }, (repository) => {
        const outcome = stage(repository, change);
        return outcome.ok ? ok(withStatus(repository)) : outcome;
      }),
    unstage: (session, change) =>
      run<WriteResult>({ action: "unstage", session, params: change }, (repository) => {
        const outcome = unstage(repository, change);
        return outcome.ok ? ok(withStatus(repository)) : outcome;
      }),
    writeMessage: (session, staged) =>
      run({ action: "writeMessage", session, params: { staged } }, () => {
        const message = options.commitText?.() ?? "";
        const [title = "", ...rest] = message.split("\n");
        const body = rest.join("\n").trim();
        return ok({ message: title, ...(body && { body }), generated: message !== "" });
      }),
    canCreateBranch: () => true,
    canSwitch: () => true,
    branches: (session, forComparison) =>
      run(
        { action: "branches", session, params: forComparison ? { forComparison } : {} },
        (repository) => {
          const names = new Set([repository.branch, "main", "search", "settings"]);
          const branches: BranchChoice[] = [];
          for (const name of names)
            if (name)
              branches.push({
                name,
                remote: null,
                inUse: name === "settings" && name !== repository.branch,
              });
          if (!names.has("mobile"))
            branches.push({ name: "mobile", remote: "origin", inUse: false });
          return ok({ branches });
        },
      ),
    switchBranch: (session, params) =>
      run({ action: "switchBranch", session, params }, (repository) => {
        repository.branch = "create" in params ? params.create : params.name;
        repository.upstream =
          "remote" in params && params.remote
            ? { name: params.remote + "/" + params.name, ahead: 0, behind: 0, gone: false }
            : null;
        return ok(withStatus(repository));
      }),
    startBranch: (session, hint) =>
      run({ action: "startBranch", session, params: { hint } }, (repository) => {
        const branch = hint.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
        repository.branch = branch;
        repository.upstream = null;
        return ok({ ...withStatus(repository), branch });
      }),
    commit: (session, message, all) =>
      run<CommitResult>(
        { action: "commit", session, params: { message, ...(all && { all }) } },
        (repository) => {
          const outcome = commit(repository, message, all);
          return outcome.ok ? ok({ ...withStatus(repository), commit: outcome.value }) : outcome;
        },
      ),
    fetch: (session) =>
      run<WriteResult>({ action: "fetch", session, params: {} }, (repository) => {
        const outcome = fetch(repository);
        return outcome.ok ? ok(withStatus(repository)) : outcome;
      }),
    pull: (session) =>
      run<PullResult>({ action: "pull", session, params: {} }, (repository) => {
        const outcome = pull(repository);
        return outcome.ok ? ok({ ...withStatus(repository), ...outcome.value }) : outcome;
      }),
    supportsGitHubCreation: () => true,
    owners: (session) =>
      run({ action: "owners", session, params: {} }, () =>
        ok({ owners: [{ login: "sam" }, { login: "team" }] }),
      ),
    putOnGitHub: (session, params) =>
      run<PushResult>({ action: "putOnGitHub", session, params }, (repository) => {
        repository.remote = "origin";
        const outcome = push(repository);
        return outcome.ok ? ok({ ...withStatus(repository), ...outcome.value }) : outcome;
      }),
    push: (session) =>
      run<PushResult>({ action: "push", session, params: {} }, (repository) => {
        const outcome = push(repository);
        return outcome.ok ? ok({ ...withStatus(repository), ...outcome.value }) : outcome;
      }),
    pending: () => held.map((entry) => entry.call),
    setHold: (next) => {
      hold = next;
    },
    fail: (failure) => {
      failures.push(failure);
      return () => {
        const at = failures.indexOf(failure);
        if (at !== -1) failures.splice(at, 1);
      };
    },
    setConnected: (connected) => {
      const next = connected ? (connection === null ? ++lastConnection : connection) : null;
      if (next === connection) return;
      connection = next;
      if (next === null) {
        for (const entry of held.splice(0)) entry.settle(failed(appFailures.connection_lost));
      }
      for (const listener of listeners) listener();
    },
    edit: (session, change) => {
      const repository = repositories.get(session);
      if (!repository) throw new Error(`The session ${session} has no repository`);
      change(repository);
    },
    omitStatusAfterWrites: (omit) => {
      omitStatus = omit;
    },
  };
  return source;
}
