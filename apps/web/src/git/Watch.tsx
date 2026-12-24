import { methods, type Params, type PullRequestSummary } from "@whaleshark/protocol";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ready,
  type Outcome,
  actionState,
  useSource,
  type Session,
  untilText,
  displayTitle,
  WatchActions,
  splitId,
} from "../sessions";
import { viewVisit } from "../history/history";
import { GitHubSignInButton, useGitHubSignIn } from "../github";
import { inSentence } from "../machines/name";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { Tooltip } from "../ui/Tooltip";
import { UpdateHere } from "../connection";

type State = PullRequestSummary["watch"];
const tooOld = "The server is too old to watch pull requests.";
const description =
  "Wake the session's agent when a check fails or someone comments. Stops after five wakes in a row that did not fix it.";
function watchPosition(summary: WatchTarget["link"] | null) {
  const watch = summary?.watch;
  return JSON.stringify([summary?.state, watch?.state, watch?.reason, watch?.wakes, watch?.until]);
}
function line(watch: State, machine: string) {
  if (!watch) return null;
  const { state, wakes, reason, until } = watch;
  if (state === "on" && !reason)
    return wakes === 0
      ? "Watching."
      : wakes === 1
        ? "Watching. Woken once."
        : `Watching. Woken ${wakes} times in a row.`;
  if (state === "paused") {
    if (reason === "rate-limited" && until != null)
      return `Paused: GitHub's rate limit is used up ${untilText(until, until)}.`;
    if (reason === "signed-out") return `Paused: gh is not signed in on ${machine}.`;
    if (reason === "unavailable")
      return "Paused: the pull request could not be checked. Trying again.";
  }
  if (state === "stopped") {
    if (reason === "five-wakes") return "Stopped after five wakes in a row did not fix it.";
    if (reason === "merged" || reason === "closed") return "Stopped: " + reason + ".";
  }
  return "Watching is in a state this app does not know.";
}

export interface WatchTarget {
  repository: Params<"pullRequests.watch">["repository"] | null | undefined;
  number: number;
  state: string;
  current: () => boolean;
  refresh: () => void;
  stale?: boolean;
  offline?: boolean;
  forge?: boolean;
  verify: ((session: string) => Promise<Outcome<boolean>>) | null;
  reading?: () => boolean;
  identity: object;
  /** The link when it is not the session's main pull request, and what to do once its watch changed. */
  link?: Pick<NonNullable<Session["pullRequest"]>, "number" | "state" | "watch">;
  changed?: () => void;
}
export function Watch({ session, target }: { session: Session; target: WatchTarget }) {
  const source = useSource();
  const connection = source.getConnection();
  const { pending, begin } = useContext(WatchActions)!;
  const label = useId();
  const help = useId();
  const { repository, number, state, forge, identity } = target;
  const summary = target.link ?? session.pullRequest;
  const visit = viewVisit();
  const link = JSON.stringify([
    session.machine,
    session.project,
    summary?.number,
    session.archivedAt,
    repository?.owner,
    repository?.name,
    number,
  ]);
  const space = useRef(false);
  const [reply, setReply] = useState<{ watch: State }>();
  const [error, showError] = useState<string>();
  const generation = useRef(0);
  const revision = useRef(0);
  const position = watchPosition(summary);
  useLayoutEffect(() => {
    revision.current++;
    setReply(undefined);
    showError(undefined);
  }, [position, source, connection, session.id, link, identity, visit]);
  useLayoutEffect(
    () => () => {
      space.current = false;
      generation.current++;
    },
    [source, connection, session.id, link, identity, visit],
  );
  if (
    !summary ||
    summary.number !== number ||
    summary.watch === undefined ||
    session.archivedAt !== null
  )
    return null;
  const raw = source.forMachine
    ? splitId(session.id)
    : { id: session.id, machine: session.machine };
  const params = methods["pullRequests.watch"].params.safeParse({
    session: raw?.id,
    repository,
    number,
    on: false,
  });
  const watch = reply ? reply.watch : summary.watch;
  const open =
    (state === "open" || state === "draft") &&
    (summary.state === "open" || summary.state === "draft");
  if (!params.success) return null;
  const destination = params.data.repository;
  const valid =
    raw?.machine === session.machine &&
    (!source.forMachine || source.machineId === session.machine);
  const busy = pending.find(
    (p) => p.source === source && p.connection === connection && p.session.id === session.id,
  );
  const on = watch?.state === "on" || watch?.state === "paused";
  const checked =
    busy &&
    busy.link === link &&
    (target.link || watchPosition(busy.session.pullRequest) === position)
      ? busy.on
      : on;
  const offline = target.offline || !ready(connection);
  const disabled =
    offline || !!busy || target.stale || (!!watch && !on && watch.state !== "stopped");
  const name = inSentence(
    source.getState()?.machines.find((m) => m.id === session.machine)?.name ?? session.machine,
  );
  async function change(next: boolean) {
    const version = generation.current;
    const before = revision.current;
    const owner = () =>
      actionState(source, connection)?.sessions.find((row) => row.id === session.id);
    const current = () =>
      generation.current === version && visit === viewVisit() && target.current();
    if (!target.verify || disabled || !current() || owner() !== session) return;
    const finish = begin({ session, connection, source, link, on: next });
    if (!finish) return;
    showError(undefined);
    try {
      const verified = await target.verify(session.id);
      if (!current() || target.reading?.() || owner() !== session) return;
      if (!verified.ok || !verified.value) {
        showError(
          verified.ok
            ? "The linked pull request changed. Check it before trying again."
            : verified.failure.message,
        );
        if (verified.ok) target.refresh();
        return;
      }
      const result = await source.watch({
        repository: destination,
        number,
        session: session.id,
        on: next,
      });
      const row = owner();
      if (
        !current() ||
        !row ||
        row.archivedAt !== null ||
        row.project !== session.project ||
        (!target.link && row.pullRequest?.number !== number)
      )
        return;
      if (result.ok) {
        if (
          before === revision.current &&
          (target.link || watchPosition(row.pullRequest) === position)
        )
          setReply({ watch: result.value.watch });
        target.changed?.();
        return;
      }
      const { code, message } = result.failure;
      const error =
        code === "unknown_method"
          ? tooOld
          : code === "uncertain"
            ? message + " The change may have happened. Check before trying again."
            : message;
      showError(error);
      if (code === "pull_request_closed" || code === "forge_conflict") target.refresh();
      if (code === "not_found" || code === "session_archived") source.reloadDirectory?.();
    } finally {
      finish();
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-small">
      {open && valid && (
        <>
          <Tooltip content={description}>
            <span>
              <Switch
                checked={checked}
                aria-labelledby={label}
                aria-describedby={help}
                disabled={!!disabled && !busy}
                aria-disabled={disabled || undefined}
                readOnly={!!busy}
                onClickCapture={(event) => {
                  if (event.detail > 1) event.stopPropagation();
                }}
                onBlur={() => {
                  space.current = false;
                }}
                onKeyDownCapture={(event) => {
                  if (event.key !== " " && event.key !== "Enter") return;
                  if (event.nativeEvent.isComposing || event.repeat) {
                    if (event.nativeEvent.isComposing) space.current = false;
                    event.preventDefault();
                    event.stopPropagation();
                  } else if (event.key === " ") space.current = !disabled;
                }}
                onKeyUpCapture={(event) => {
                  if (event.key !== " ") return;
                  if (!space.current || event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                  space.current = false;
                }}
                onCheckedChange={(next) => void change(next)}
              />
            </span>
          </Tooltip>
          <span id={label}>
            Watch pull request #{number}
            {forge && (
              <>
                {" "}
                for <Revealed controls text={displayTitle(session.title)} />
              </>
            )}
          </span>
          <span className="sr-only" id={help}>
            {description}
          </span>
        </>
      )}
      <span aria-live="polite">{line(watch, name)}</span>
      {watch?.state === "paused" && watch.reason === "signed-out" && (
        <WatchSignIn machine={session.machine} onSignedIn={target.refresh} />
      )}
      {offline && open && (
        <span>
          Not connected to <Revealed controls text={name} />.
        </span>
      )}
      {error && (
        <span role="alert" className="text-error">
          <Revealed controls text={error} />
        </span>
      )}
      {error === tooOld && (
        <UpdateHere machine={session.machine} updated={() => showError(undefined)} />
      )}
    </div>
  );
}

function WatchSignIn({ machine, onSignedIn }: { machine: string; onSignedIn: () => void }) {
  const signIn = useGitHubSignIn(machine);
  return signIn && <GitHubSignInButton signIn={signIn} onSignedIn={onSignedIn} />;
}
