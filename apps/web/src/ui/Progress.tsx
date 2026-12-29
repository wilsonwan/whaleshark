import { Progress as BaseProgress } from "@base-ui/react/progress";
import { cx } from "./classes";

export interface ProgressProps {
  "aria-label": string;
  /** From 0 to 100, or null while nobody knows how much is left. */
  value: number | null;
  /** What a screen reader says for the value. Without it, that is a percentage. */
  valueText?: string;
}

/** How far a task is. Without a value a piece glides, or the whole bar is faint and still. */
export function Progress({ value, valueText, "aria-label": label }: ProgressProps) {
  return (
    <BaseProgress.Root
      aria-label={label}
      aria-valuetext={valueText}
      value={value}
      className="w-full"
    >
      <BaseProgress.Track className="h-1 overflow-hidden rounded-full bg-line-strong">
        <BaseProgress.Indicator
          className={cx(
            "h-full rounded-full bg-accent",
            value === null
              ? "opacity-40 motion-safe:w-1/3 motion-safe:animate-glide motion-safe:opacity-100"
              : "transition-[width]",
          )}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}
