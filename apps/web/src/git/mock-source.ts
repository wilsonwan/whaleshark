import { errorCode } from "@whaleshark/protocol";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import {
  commit,
  createRepository,
  diffOf,
  fetch,
  pull,
  push,
  stage,
  statusOf,
  unstage,
  type MockRepository,
  type MockRepositoryInit,
} from "./mock-repository";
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

export type { MockRepository, MockRepositoryInit } from "./mock-repository";

export type GitAction =
  | "status"
  | "diff"
  | "stage"
  | "unstage"
  | "commit"
  | "fetch"
  | "pull"
  | "push";

/** A call the source received, with what the view asked. */
export type GitCall =
  | { action: "status" | "fetch" | "pull" | "push"; session: string; params: Record<string, never> }
  | { action: "diff"; session: string; params: DiffRequest }
  | { action: "stage" | "unstage"; session: string; params: PathsChange }
  | { action: "commit"; session: string; params: { message: string } };

/** An answer to give instead of doing the action: the server's code and message. */
export interface MockFailure {
  action: GitAction;
  /** Only for calls about this session. */
  session?: string;
  code: string;
  message: string;
  /** Give it for the next matching call only. */
  once?: boolean;
}

/** A call that waits for `release` before it acts and answers. */
export type HeldCall = GitCall & { release: () => void };

export interface MockGitOptions {
  /** The repository of each session id. Null for a folder that is not in a repository. A session with no entry is not found. */
  repositories: Readonly<Record<string, MockRepositoryInit | null>>;
  failures?: readonly MockFailure[];
  /** Hold every call, or the calls of these actions, until released. */
  hold?: boolean | readonly GitAction[];
  /** True unless the test says so. */
  connected?: boolean;
}

export interface MockGitSource extends GitSource {
  /** Every call received, oldest first, in the order the view made them. */
  readonly calls: readonly GitCall[];
  /** The calls held and not yet released, oldest first. */
  pending: () => readonly HeldCall[];
  setHold: (hold: boolean | readonly GitAction[]) => void;
  /** Fails the matching calls from now on. The function it returns takes the failure away. */
  fail: (failure: MockFailure) => () => void;
  /** A dropped connection answers the calls held with `connection_lost`. Connecting again gives a new number. */
  setConnected: (connected: boolean) => void;
  /** Changes a session's repository as an agent or a terminal would. Throws for a session with none. */
  edit: (session: string, change: (repository: MockRepository) => void) => void;
  /** Makes each write answer with a `status` of null, or with the status again. */
  omitStatusAfterWrites: (omit: boolean) => void;
}

const notFound = () => failed<never>("This session was not found.", errorCode.notFound);
const notARepository = () =>
  failed<never>("This folder is not in a Git repository.", errorCode.notARepository);
const notAFolder = "/home/dev/code/notes";

export function createMockGitSource(options: MockGitOptions): MockGitSource {
  const repositories = new Map<string, MockRepository | null>(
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

  const holds = (action: GitAction) => (typeof hold === "boolean" ? hold : hold.includes(action));
  const written = (repository: MockRepository): GitStatus | null =>
    omitStatus ? null : statusOf(repository);
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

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
    call: GitCall,
    act: (repository: MockRepository) => Outcome<T>,
    outside?: () => Outcome<T>,
  ): Outcome<T> {
    const failure = failureFor(call);
    if (failure) return failure;
    if (!repositories.has(call.session)) return notFound();
    const repository = repositories.get(call.session);
    if (!repository) return outside ? outside() : notARepository();
    const outcome = act(repository);
    return outcome.ok ? ok(copy(outcome.value)) : outcome;
  }

  function run<T>(
    call: GitCall,
    act: (repository: MockRepository) => Outcome<T>,
    outside?: () => Outcome<T>,
  ): Promise<Outcome<T>> {
    calls.push(call);
    if (connection === null) return Promise.resolve(failed(appFailures.not_connected));
    if (!holds(call.action)) return Promise.resolve(answer(call, act, outside));
    return new Promise((resolve) => {
      const entry = {
        call: {
          ...call,
          release: () => {
            const at = held.indexOf(entry);
            if (at === -1) return;
            held.splice(at, 1);
            resolve(answer(call, act, outside));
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
      run<GitDiff>({ action: "diff", session, params: request }, (repository) =>
        ok(diffOf(repository, request)),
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
    commit: (session, message) =>
      run<CommitResult>({ action: "commit", session, params: { message } }, (repository) => {
        const outcome = commit(repository, message);
        return outcome.ok ? ok({ ...withStatus(repository), commit: outcome.value }) : outcome;
      }),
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
