import { cx } from "./classes";

/** Chooses a number between two ends. The mouse and the keys work as the browser has them. */
export function Slider({
  value,
  min,
  max,
  step,
  spoken,
  onValueChange,
  className,
  ref,
  "aria-labelledby": labelledBy,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  /** The value as a screen reader says it. */
  spoken: string;
  onValueChange: (value: number) => void;
  className?: string;
  ref?: React.Ref<HTMLInputElement>;
  "aria-labelledby": string;
}) {
  const share = `${((value - min) / (max - min)) * 100}%`;
  return (
    <div className={cx("relative h-6", className)}>
      <input
        ref={ref}
        type="range"
        aria-labelledby={labelledBy}
        aria-valuetext={spoken}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onValueChange(event.target.valueAsNumber)}
        className={cx(
          "peer absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none opacity-0",
          "[&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none",
          "[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:border-0",
        )}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-fill-strong"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-2 inset-y-0 peer-focus-visible:[&>:last-child]:outline-2 peer-focus-visible:[&>:last-child]:outline-offset-2 peer-focus-visible:[&>:last-child]:outline-accent"
      >
        <span
          className="absolute top-1/2 -left-2 h-1 -translate-y-1/2 rounded-full bg-accent"
          style={{ width: `calc(${share} + 2 * var(--spacing))` }}
        />
        <span
          className="absolute top-1/2 size-4 -translate-1/2 rounded-full bg-accent"
          style={{ left: share }}
        />
      </span>
    </div>
  );
}
