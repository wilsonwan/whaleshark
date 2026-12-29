import { useId, type ReactNode } from "react";
import { cx } from "../../ui/classes";
import { Failure } from "../rows";
import { useSettings } from "./context";

/** One thing that can be set: its label on the left, its control on the right or below. */
export function Row({
  label,
  hint,
  failure = "",
  isStacked = false,
  children,
}: {
  label: string;
  hint?: ReactNode;
  failure?: string;
  /** Puts the control below the label also where there is room beside it. */
  isStacked?: boolean;
  /** Receives the ids of the label and of the hint, to describe the control with. */
  children: (labelId: string, hintId: string | undefined) => ReactNode;
}) {
  const { isWide } = useSettings();
  const id = useId();
  const isBeside = isWide && !isStacked;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div
        className={cx(
          "flex min-w-0",
          isBeside ? "min-h-8.5 items-center justify-between gap-6" : "flex-col gap-1.5",
        )}
      >
        <div className={cx("flex min-w-0 flex-col", isBeside && "flex-1")}>
          <span id={id} className="text-ui font-medium">
            {label}
          </span>
          {hint && (
            <span id={`${id}-hint`} className="text-small text-muted wrap-anywhere">
              {hint}
            </span>
          )}
        </div>
        <div className={cx("min-w-0", isBeside ? "max-w-3/5 shrink-0" : "w-full")}>
          {children(id, hint ? `${id}-hint` : undefined)}
        </div>
      </div>
      <Failure>{failure}</Failure>
    </div>
  );
}

export function Block({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col">
        <h4 id={id} className="text-ui font-medium">
          {title}
        </h4>
        {note && <div className="text-small text-muted wrap-anywhere">{note}</div>}
      </div>
      {children}
    </section>
  );
}
