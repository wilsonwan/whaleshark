import { useState } from "react";
import { ready, sessionOn, sessionTitle, useSource, type Session, type Outcome } from "../sessions";
import { useSubagentStop } from "../timeline/use-feed";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { useSubagents } from "./list";
import { showSubagents } from "./shown-task";

interface Delegation {
  name: string;
  stop?: (() => Promise<Outcome<void>> | undefined) | undefined;
}

export function SubagentWait({ session }: { session: Session }) {
  const source = useSource();
  const { children, tasks, items, feed, reloads } = useSubagents(session);
  const target = useSubagentStop(session, feed, reloads);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const replied = session.state === "done";
  if (
    (!replied && session.state !== "working") ||
    children.some((child) => child.state === "needs-you")
  )
    return null;
  const state = source.getState();
  if (
    tasks.some(
      (item) => item.on && (sessionOn(state, item.on).session || undefined)?.state === "needs-you",
    )
  )
    return null;
  const delegated: Delegation[] = [];
  function childRun(child: Session, online: boolean) {
    if (child.state !== "working" || child.archivedAt !== null) return;
    delegated.push({
      name: sessionTitle(child),
      stop: online
        ? () => {
            const current = source.getState()?.sessions.find((entry) => entry.id === child.id);
            if (current?.state === "working" && current.workingSince === child.workingSince)
              return source.stop(child.id);
          }
        : undefined,
    });
  }
  const awaited = new Set(
    items.flatMap((item) =>
      item.kind === "subagent" && item.awaited && item.status === "running" && item.child
        ? [item.child]
        : [],
    ),
  );
  for (const child of children)
    if (child.parent === session.id && (replied || awaited.has(child.id)))
      childRun(child, ready(source.getConnection()));
  for (const item of tasks) {
    if (item.status !== "running" || (!replied && !item.awaited)) continue;
    if (item.on) {
      const remote = sessionOn(state, item.on);
      if (remote.session && remote.machine) {
        childRun(remote.session, ready(remote.machine.connection));
        continue;
      }
    }
    delegated.push({
      name: item.name || item.description || "Subagent",
      stop: !item.on && target?.enabled ? () => target.stop(item) : undefined,
    });
  }
  if (!delegated.length) return null;
  const eligible = delegated.filter((entry) => entry.stop);
  async function stop() {
    setPending(true);
    setFailure(undefined);
    const problems = await Promise.all(
      eligible.map(async (entry) => {
        const outcome = await entry.stop?.();
        return outcome && !outcome.ok ? `${entry.name}: ${outcome.failure.message}` : null;
      }),
    );
    setFailure(problems.filter(Boolean).join(" "));
    setPending(false);
  }
  return (
    <div className="box-row min-w-0 text-small">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          className="shrink-0 font-medium hover:underline"
          onClick={showSubagents}
        >
          {delegated.length} {delegated.length === 1 ? "subagent" : "subagents"} running
        </button>
        <span className="min-w-0 flex-1 truncate text-muted">
          <Revealed text={delegated.map((entry) => entry.name).join(", ")} controls />
        </span>
        <Button className="shrink-0" size="small" variant="quiet" onClick={showSubagents}>
          Details
        </Button>
        {!!eligible.length && (
          <Button
            className="shrink-0"
            size="small"
            disabled={pending}
            aria-label="Stop waiting subagents"
            onClick={() => void stop()}
          >
            {pending ? "Stopping…" : "Stop"}
          </Button>
        )}
      </div>
      {failure && (
        <p role="alert" className="text-error wrap-anywhere">
          <Revealed text={failure} controls />
        </p>
      )}
    </div>
  );
}
