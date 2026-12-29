import { CalendarClock, CirclePlay, CircleX } from "lucide-react";
import { states, useMinuteClock, type RunState, type Session } from "../sessions";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { lastResult, type LastResult } from "./results";
import { when } from "./Runs";
import type { Detail, Row } from "./source";
import { nextFull, nextShort, whenText } from "./timing";

const icons = {
  asks: states["needs-you"],
  working: [CirclePlay, "text-working"],
  failed: [CircleX, "text-error"],
  quiet: [CalendarClock, "text-muted"],
} as const;

/** An automation in a list whose rows `moveAmongRows` moves between. */
export function AutomationRow({
  row,
  value,
  project,
  thread,
  latest,
  currentRun,
  earlier,
  chosen,
  tabbable,
  current,
  onUse,
  onOpen,
  onKey,
  onMenu,
}: {
  row: Row;
  value: Detail;
  /** The name of the folder it works in. */
  project?: string | undefined;
  /** The title of the conversation it writes in. It gives way to the time where both do not fit. */
  thread?: string | undefined;
  latest: Session | undefined;
  currentRun: RunState | undefined;
  earlier: RunState | undefined;
  /** The one shown beside the list. */
  chosen?: boolean;
  /** The one row in the tab order. */
  tabbable: boolean;
  /** The row last used, which takes the focus on the way back to the list. */
  current: boolean;
  onUse: () => void;
  onOpen: () => void;
  /** Told of a press of Delete or `r`. */
  onKey?: (key: string) => void;
  onMenu?: (point: { x: number; y: number }) => void;
}) {
  const now = useMinuteClock();
  const { enabled, nextDueAt, lastRun } = row.data;
  const result: LastResult | undefined = lastRun
    ? lastResult(lastRun, now, earlier, latest, currentRun)
    : undefined;
  const tone = result?.tone ?? "quiet";
  const [Icon, color] = icons[lastRun?.outcome === "missed" ? "quiet" : tone];
  const time = whenText(value.trigger.time, now);
  const next = enabled ? (nextDueAt === null ? "" : nextShort(nextDueAt, now)) : "Off";
  const name = [
    value.name,
    project,
    thread,
    time,
    enabled ? nextDueAt !== null && "next " + nextFull(nextDueAt, now) : "off",
    result?.activity,
    result && (result.text.startsWith("Last run") ? result.text : "last run: " + result.text),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <button
      type="button"
      data-row={row.id}
      data-current={current ? "" : undefined}
      data-tone={tone}
      tabIndex={tabbable ? 0 : -1}
      aria-current={chosen || undefined}
      aria-label={name}
      className={cx(
        "flex w-full min-w-0 cursor-default items-start gap-2.5 rounded-row px-2.5 py-2 text-left outline-offset-[-2px] transition-colors select-none",
        chosen ? "bg-chosen" : "hover:bg-hover",
      )}
      onFocus={onUse}
      onClick={onOpen}
      onContextMenu={
        onMenu &&
        ((event) => {
          event.preventDefault();
          onMenu({ x: event.clientX, y: event.clientY });
        })
      }
      onKeyDown={(event) => {
        if (!onKey) return;
        if (event.nativeEvent.isComposing || event.repeat) return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== "Delete" && event.key !== "r") return;
        event.preventDefault();
        onKey(event.key);
      }}
    >
      <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", color)} strokeWidth={1.75} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex h-5 items-center gap-2">
          <span className={cx("min-w-0 flex-1 truncate text-ui", !enabled && "text-muted")}>
            <Revealed text={value.name} controls />
          </span>
          <span
            className="shrink-0 text-meta text-muted"
            title={enabled && nextDueAt !== null ? when(nextDueAt) : undefined}
          >
            {next}
          </span>
        </span>
        <span className="flex h-4.5 items-center gap-2 text-small text-muted">
          <span className="flex min-w-0 flex-1">
            {thread && (
              <span className="min-w-8 shrink-[99999] truncate">
                <Revealed text={thread} controls />
              </span>
            )}
            <span className="min-w-0 truncate">
              {thread && "\u00a0·\u00a0"}
              <Revealed text={[project, time].filter(Boolean).join(" · ")} controls />
            </span>
          </span>
          {lastRun && result && (
            <span
              title={when(lastRun.at)}
              className={cx(
                "shrink-0",
                tone === "asks" && "text-appr-badge-fg",
                tone === "failed" && "text-error",
                tone === "working" && "text-working",
              )}
            >
              {result.text}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
