import { ChevronRight } from "lucide-react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { Elapsed } from "./Jobs";
import { useWaitingSteps } from "./waiting";
import { activityOf, hasMore, workWords, type StepRow } from "./work";

/** Says "Working" and for how long, while no step says more. */
export function Working({ since }: { since: number | undefined }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      Working
      {since === undefined ? null : (
        <span aria-hidden>
          <Elapsed start={since} />
        </span>
      )}
    </span>
  );
}

/** The steps between two texts in one line, which opens them below it. */
export function WorkLine({
  steps,
  minimal = false,
  live,
  since,
  open,
  onToggle,
}: {
  steps: readonly StepRow[];
  minimal?: boolean;
  /** Whether the agent is at this work now. */
  live: boolean;
  /** When the turn started, in milliseconds since the epoch. */
  since: number | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  const waiting = useWaitingSteps();
  const now = live ? activityOf(steps, waiting) : null;
  const told = workWords(steps, waiting);
  const words = !steps.length ? null : live ? (
    <ActivityWords now={now} since={since} />
  ) : (
    <span className="flex min-w-0">
      {told.words && (
        <span className="min-w-0 truncate">
          <Revealed text={told.words} />
        </span>
      )}
      {told.failed && (
        <span className="shrink-0 whitespace-pre">
          {told.words && " · "}
          <span data-failed className="text-error">
            {told.failed}
          </span>
        </span>
      )}
    </span>
  );
  const line = "flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2 text-small text-muted";
  if (!minimal && !hasMore(steps))
    return (
      <p data-step="" className={line}>
        {words}
      </p>
    );
  const button = (
    <button
      type="button"
      aria-expanded={open}
      data-work=""
      data-step=""
      onClick={onToggle}
      className={cx(line, "-mx-1.5 rounded-row px-1.5 text-left hover:bg-hover hover:text-primary")}
    >
      {minimal ? (open ? "Hide steps" : "Show steps") : words}
      <ChevronRight
        aria-hidden
        className={cx("size-3.5 shrink-0 transition-[rotate]", open && "rotate-90")}
      />
    </button>
  );
  return minimal ? (
    <div data-turn-work="" className={cx(line, "flex-wrap gap-y-0")}>
      {button}
      {words}
    </div>
  ) : (
    button
  );
}

export function ActivityWords({
  now,
  since,
}: {
  now: ReturnType<typeof activityOf>;
  since: number | undefined;
}) {
  return now ? (
    <>
      <span className="min-w-0 truncate">
        {now.verb}
        {now.subject ? (
          <>
            {" "}
            <span className="font-code text-meta">
              <Revealed text={now.subject} />
            </span>
          </>
        ) : null}
        {now.others ? ` and ${now.others} more` : null}
      </span>
      <span aria-hidden>
        <Elapsed start={since} step={now.start} />
      </span>
    </>
  ) : (
    <Working since={since} />
  );
}
