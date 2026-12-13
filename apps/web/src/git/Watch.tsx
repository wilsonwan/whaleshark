import { methods, type Params, type PullRequestSummary } from "@whaleshark/protocol";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { viewVisit } from "../history/history";
import { actionState, useSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Session } from "../sessions/model";
import { untilText } from "../sessions/time";
import { displayTitle } from "../sessions/title";
import { WatchActions } from "../sessions/watch-actions";
import { splitId } from "../sessions/whole-id";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { Tooltip } from "../ui/Tooltip";

type State = PullRequestSummary["watch"];
const description =
  "Wake the session's agent when a check fails or someone comments. Stops after five wakes in a row that did not fix it.";
function line(watch: State) {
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
    if (reason === "signed-out") return "Paused: gh is not signed in on this machine.";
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
  identity: object;
}
export function Watch({ session, target }: { session: Session; target: WatchTarget }) {
  const source = useSource();
  const connection = source.getConnection();
  const { pending, begin } = useContext(WatchActions)!;
  const label = useId();
  const help = useId();
  const { repository, number, state, forge, identity } = target;
  const summary = session.pullRequest;
  const visit = viewVisit();
  const link = JSON.stringify([
    session.machine,
    session.project,
    repository?.owner,
    repository?.name,
    number,
  ]);
  const active = useRef(false);
  const [reply, setReply] = useState<{ watch: State }>();
  const [error, showError] = useState<string>();
  useLayoutEffect(() => showError(undefined), [link, visit, source, connection, session.id]);
  const generation = useRef(0);
  useLayoutEffect(() => {
    active.current = true;
    setReply(undefined);
    return () => {
      active.current = false;
      generation.current++;
    };
  }, [source, connection, session.id, summary, link, identity, visit]);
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
  const valid =
    params.success &&
    raw?.machine === session.machine &&
    (!source.forMachine || source.machineId === session.machine);
  const busy = pending.find(
    (p) => p.source === source && p.connection === connection && p.session.id === session.id,
  );
  const on = watch?.state === "on" || watch?.state === "paused";
  const checked = busy && busy.link === link && busy.session.pullRequest === summary ? busy.on : on;
  const offline = target.offline || !ready(connection);
  const disabled =
    offline || !!busy || target.stale || (!!watch && !on && watch.state !== "stopped");
  const name =
    source.getState()?.machines.find((m) => m.id === session.machine)?.name ?? session.machine;
  async function change(next: boolean) {
    const version = generation.current;
    const current = () =>
      active.current &&
      generation.current === version &&
      visit === viewVisit() &&
      target.current() &&
      actionState(source, connection)?.sessions.find((row) => row.id === session.id) === session;
    if (!open || !valid || disabled || !current()) return;
    const finish = begin({ session, connection, source, link, on: next });
    if (!finish) return;
    showError(undefined);
    try {
      const result = await source.watch({ ...params.data, session: session.id, on: next });
      if (!current()) return;
      if (result.ok) return setReply({ watch: result.value.watch });
      const { code, message } = result.failure;
      const error =
        code === "unknown_method"
          ? "Update the server to watch pull requests."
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
                onKeyDownCapture={(event) => {
                  if (event.repeat && (event.key === " " || event.key === "Enter")) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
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
      <span aria-live="polite">{line(watch)}</span>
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
    </div>
  );
}
