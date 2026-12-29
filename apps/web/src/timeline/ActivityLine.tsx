import { ChevronUp } from "lucide-react";
import { useEffect, useState } from "react";
import { useBackground } from "../background";
import { Retry } from "../connection";
import { useMachineName } from "../machines";
import { useConnection, useMinuteClock, type Session } from "../sessions";
import { usable } from "../usage";
import { Popover } from "../ui/Popover";
import { WorkingIndicator } from "./Items";
import { useJobs } from "./Jobs";
import { rowKey } from "./keep-rows";
import type { TimelineItem } from "./model";
import { StepView } from "./Rows";
import { messageTime } from "./time";
import type { useSubagentStop } from "./use-feed";
import { activityOf, type StepRow } from "./work";
import { ActivityWords } from "./WorkLine";

export function ActivityLine({
  session,
  items,
  stop,
  steps,
  since,
  onShow,
  limit,
}: {
  session: Session;
  items: readonly TimelineItem[];
  stop: ReturnType<typeof useSubagentStop>;
  steps: readonly StepRow[];
  since: number | undefined;
  limit: Session["limitWait"];
  onShow: (steps: readonly StepRow[], open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const leave = () => setOpen(false);
  const jobs = useJobs(session.id, leave);
  const background = useBackground(session, items, stop, open, leave, jobs?.records);
  const connection = useConnection();
  const machine = useMachineName(session.machine);
  const offline = connection.source === "server" && !connection.live;
  const now = useMinuteClock();
  const activity = activityOf(steps);
  const count = (background?.running ?? 0) + (jobs?.count ?? 0);
  const details =
    steps.length > 0 || !!background || !!jobs?.count || (open && session.state === "working");
  useEffect(() => {
    if (!details) setOpen(false);
  }, [details]);
  const words = offline ? (
    <span role="status">
      <span>Waiting for connection</span> · {machine}
      {session.state === "needs-you" && ". Answer when this computer is back."}
    </span>
  ) : limit && (!usable(limit.resetsAt) || limit.resetsAt > now) ? (
    <span>
      <span>
        {limit.action === "snooze" ? "Snoozed until the limit resets." : "Usage limit reached"}
      </span>
      {usable(limit.resetsAt) && " · " + messageTime(limit.resetsAt, now)}
    </span>
  ) : session.hold ? (
    <WorkingIndicator hold={session.hold} now={now} since={since} />
  ) : activity || session.state === "working" ? (
    <ActivityWords now={activity} since={since} />
  ) : details ? (
    count > 0 ? (
      count + " running"
    ) : (
      (background?.label ?? "Nothing runs now")
    )
  ) : null;
  if (!words) return null;
  const line = "flex min-h-7 min-w-0 items-center gap-2 text-left text-small text-muted";
  return (
    <div
      data-activity=""
      className="mb-1 flex max-h-[20cqh] min-w-0 shrink-0 items-center gap-2 overflow-y-auto"
    >
      {details ? (
        <Popover
          label="Running in the background"
          size="large"
          align="start"
          stayAbove
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (steps.length) onShow(steps, next);
          }}
          trigger={
            <button
              type="button"
              className={line + " rounded-row hover:bg-hover hover:text-primary"}
            >
              {words}
              <ChevronUp aria-hidden className="size-3.5 shrink-0" />
            </button>
          }
        >
          {!steps.length && !background && !jobs && (
            <span className="text-small text-muted">No running steps</span>
          )}
          {steps.map((step) => (
            <StepView key={rowKey(step)} row={step} mode="Full" reasoning now={now} tight={false} />
          ))}
          {jobs?.list}
          {background?.list}
        </Popover>
      ) : (
        <div className={line}>{words}</div>
      )}
      {offline && <Retry id={session.machine} label="Reconnect" check={false} />}
    </div>
  );
}
