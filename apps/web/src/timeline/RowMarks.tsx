import type { ReactNode } from "react";
import { cx } from "../ui/classes";
import type { RowMark } from "./marks";
import { dayTime } from "./time";

function Rule({ look, line, children }: { look: string; line: string; children: ReactNode }) {
  const rule = <span aria-hidden className={cx("h-px flex-1", line)} />;
  return (
    <div className={cx("flex items-center gap-3 text-meta select-none", look)}>
      {rule}
      {children}
      {rule}
    </div>
  );
}

/** When the message below was said, and whether what comes now is new to the person. */
export function RowMarks({ mark: { time, isNew }, now }: { mark: RowMark; now: number }) {
  return (
    <>
      {time !== undefined && (
        <Rule look="text-muted" line="bg-line">
          <time data-moment="time" dateTime={new Date(time).toISOString()}>
            {dayTime(time, now)}
          </time>
        </Rule>
      )}
      {isNew && (
        <Rule look="font-medium text-working" line="bg-working/40">
          <span data-moment="new">New</span>
        </Rule>
      )}
    </>
  );
}
