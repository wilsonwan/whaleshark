import { useSyncExternalStore } from "react";
import { errorCode } from "@whaleshark/protocol";
import {
  appFailures,
  failed,
  ready,
  type Failure,
  type Outcome,
  type Project,
  type SessionSource,
} from "../sessions";
import { invalidateForgeAnswers } from "./all-reads";
import { repositoryKey } from "./navigation";
import type { Reply, Request } from "./source";
import { classifyFailure } from "./work";

/** The most pull requests that are closed in one go. */
export const mostAtOnce = 50;

export interface PullToClose {
  /** The `pullKey` of its repository and number. */
  key: string;
  /** The folder it is closed through, on that folder's computer. */
  project: Project;
  repository: Request<"setPullRequestState">["repository"];
  number: number;
  title: string;
}

export const pullKey = (repository: string, number: number) => repository + "#" + number;

export interface NotClosed {
  pull: PullToClose;
  /** `unknown` when no answer came, so that it may be closed. */
  how: "refused" | "unknown" | "untried";
  reason: string;
  /** Whether it makes sense to try it again. */
  again: boolean;
}

/** How one run ended. */
export interface Ended {
  id: number;
  closed: number;
  left: readonly NotClosed[];
}

export interface Closing {
  /** `at` counts from 1 and is the one being closed now. */
  running?: { at: number; total: number; stopping: boolean };
  /** Those that ended and were not dismissed, the oldest first. */
  ended: readonly Ended[];
}

const nothing: Closing = { ended: [] };
let closing = nothing;
let runs = 0;
let stopped = false;
const over = new Map<string, number>();
const listeners = new Set<() => void>();

function publish(next: Closing) {
  closing = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useClosing = () => useSyncExternalStore(subscribe, () => closing);

export function forgetClosing() {
  runs++;
  over.clear();
  publish(nothing);
}

/** Whether GitHub already answered that it is closed or merged, though a list read since may still call it open. */
export function isOver(key: string, updatedAt: number) {
  const at = over.get(key);
  return at !== undefined && updatedAt <= at;
}

export function stopClosing() {
  stopped = true;
  if (closing.running) publish({ ...closing, running: { ...closing.running, stopping: true } });
}

export function dismissClosing(id: number) {
  publish({ ...closing, ended: closing.ended.filter((run) => run.id !== id) });
}

/** What was said about these before no longer counts once they are tried again. */
function withoutRetried(ended: readonly Ended[], pulls: readonly PullToClose[]) {
  const keys = new Set(pulls.map(({ key }) => key));
  return ended.flatMap((run) => {
    const left = run.left.filter(({ pull }) => !keys.has(pull.key));
    return left.length ? [{ ...run, left }] : [];
  });
}

const connectionLost = "The connection to the computer was lost.";
/** What the server puts before the reason when a change was sent and no clear answer came. */
const mayHaveHappened = /^The change may have happened\. (Load the item again\. )?/;
/**
  What the server says when it cannot reach GitHub or GitHub is down. No code stands for this. The
  last is from `gh` itself, when the computer cannot look up the address of GitHub.
*/
const gitHubAway =
  /^(The computer with the server cannot reach GitHub: |GitHub has a problem of its own |check your internet connection or )/;
const wholeComputer = new Set<string | undefined>([
  errorCode.forgeRateLimited,
  errorCode.forgeSignedOut,
  errorCode.forgeUnavailable,
  errorCode.unknownMethod,
]);

/** Why nothing more can be done on this computer after the failure, if that is so. */
function endsComputer({ code, message }: Failure) {
  if (message === appFailures.not_connected || message === appFailures.connection_lost)
    return connectionLost;
  const said = message.replace(mayHaveHappened, "");
  return wholeComputer.has(code) || gitHubAway.test(said) ? said : undefined;
}

function notClosed(
  pull: PullToClose,
  result: Outcome<Reply<"setPullRequestState">>,
): NotClosed | undefined {
  if (result.ok) {
    const { state } = result.value.pullRequest;
    if (state === "closed") return;
    const merged = state === "merged";
    return {
      pull,
      how: "refused",
      reason: merged ? "It is already merged." : `GitHub still says that it is ${state}.`,
      again: !merged,
    };
  }
  if (result.failure.message === appFailures.not_connected)
    return { pull, how: "untried", reason: connectionLost, again: true };
  const { uncertain } = classifyFailure(result.failure);
  return uncertain
    ? {
        pull,
        how: "unknown",
        reason: result.failure.message.replace(mayHaveHappened, ""),
        again: false,
      }
    : { pull, how: "refused", reason: result.failure.message, again: true };
}

/** One computer as it is connected now. After a reconnect `still` stays false. */
function connectionOf(source: SessionSource, machine: string) {
  const reach = () => source.forMachine?.(machine) ?? source;
  const own = reach();
  const connection = own.getConnection();
  return () => reach() === own && own.getConnection() === connection && ready(connection);
}

/**
  Closes `pulls` one after the other, each under the login of its computer. It goes on without the
  page that began it, and does nothing while another run is under way.
*/
export async function startClosing(
  source: SessionSource,
  pulls: readonly PullToClose[],
  logins: ReadonlyMap<string, string>,
) {
  if (closing.running || !pulls.length) return;
  const run = ++runs;
  stopped = false;
  const computers = new Map(
    pulls.map(({ project }) => [project.machine, connectionOf(source, project.machine)]),
  );
  const forges = new Map(pulls.map(({ project }) => [project.id, source.forge(project.id)]));
  const ended = new Map<string, string>();
  const left: NotClosed[] = [];
  const changed: PullToClose[] = [];
  let closed = 0;
  let shown: readonly Ended[] = withoutRetried(closing.ended, pulls);
  for (const [index, pull] of pulls.entries()) {
    const { machine, id } = pull.project;
    if (!ended.has(machine) && !computers.get(machine)!()) ended.set(machine, connectionLost);
    const reason = stopped ? "You stopped before its turn." : ended.get(machine);
    if (reason) {
      left.push({ pull, how: "untried", reason, again: true });
      continue;
    }
    publish({
      running: { at: index + 1, total: pulls.length, stopping: false },
      ended: shown,
    });
    const forge = forges.get(id)!;
    const result = await forge
      .setPullRequestState({
        repository: pull.repository,
        login: logins.get(machine)!,
        number: pull.number,
        state: "closed",
      })
      .catch(() => failed<Reply<"setPullRequestState">>(appFailures.invalid, "uncertain"));
    if (run !== runs) return;
    shown = closing.ended;
    const why = notClosed(pull, result);
    if (why) left.push(why);
    else closed++;
    if (result.ok) {
      const { state, updatedAt } = result.value.pullRequest;
      if (state === "closed" || state === "merged") over.set(pull.key, updatedAt);
    } else {
      const reason = endsComputer(result.failure);
      if (reason) ended.set(machine, reason);
      if (reason && why?.how !== "unknown") continue;
    }
    changed.push(pull);
  }
  publish({ ended: [...shown, { id: run, closed, left }] });
  if (changed.length)
    invalidateForgeAnswers(
      changed.map(({ project, repository, key }) => ({
        project: project.id,
        repository: repositoryKey(repository),
        pull: key,
      })),
    );
}
