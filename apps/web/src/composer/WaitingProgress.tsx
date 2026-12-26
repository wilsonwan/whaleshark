import type { Session, QueueEntry } from "../sessions";
import { useContext } from "react";
import { RunningTools } from "../sessions";
import { activity } from "../subagents";
import type { TimelineItem } from "../timeline";

export function waitingProgress(
  plan: Session["plan"],
  items: readonly TimelineItem[],
  kind: QueueEntry["kind"],
) {
  const step = plan?.findIndex((row) => row.state === "doing") ?? -1;
  const work = activity(items) ?? plan?.[step]?.text ?? "Working";
  return [
    work,
    plan?.length &&
      (step >= 0
        ? `step ${step + 1} of ${plan.length}`
        : `${plan.filter((row) => row.state === "done").length} of ${plan.length} steps done`),
    kind === "steer" ? "your message is next" : "your message waits for the end",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function WaitingProgress({ session, entry }: { session: Session; entry: QueueEntry }) {
  const tools = useContext(RunningTools);
  return (
    <p className="truncate text-small text-muted">
      {waitingProgress(session.plan, tools, entry.kind)}
    </p>
  );
}
