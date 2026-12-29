import { memo, useState } from "react";
import { useKeepInPlace } from "../ui/keep-in-place";
import { rowKey } from "./keep-rows";
import { Chevron } from "./NewsLine";
import type { FailureRow } from "./project-steps";
import { StepView } from "./Rows";

/** Says what did not work in a turn, and opens to the calls that failed. */
export const FailureLine = memo(function FailureLine({
  row: { words, steps },
  now,
}: {
  row: FailureRow;
  /** The time the view opened, which decides how times read. */
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const keep = useKeepInPlace();
  return (
    <div data-step="" data-failures="" className="flex min-w-0 flex-col gap-[16px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => keep(() => setOpen(!open))}
        className="-mx-1.5 flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2 rounded-row px-1.5 py-0.5 text-left text-small text-muted hover:bg-hover hover:text-primary"
      >
        <span className="min-w-0 wrap-anywhere">{words}</span>
        <Chevron open={open} />
      </button>
      {open &&
        steps.map((step) => (
          <StepView
            key={rowKey(step)}
            row={step}
            mode="Balanced"
            reasoning={false}
            now={now}
            tight
            inWork
            alone={steps.length === 1}
          />
        ))}
    </div>
  );
});
