import type { ComponentProps, ReactNode } from "react";
import { cx } from "./classes";

export type MeterTone = "normal" | "warning" | "danger";

const bars: Record<MeterTone, string> = {
  normal: "bg-muted",
  warning: "bg-appr-badge-fg",
  danger: "bg-error",
};
const words: Record<MeterTone, string> = {
  normal: "text-primary",
  warning: "text-appr-badge-fg",
  danger: "text-error",
};

/** A name, a bar and a figure on one line, as a button that tells more. */
export function MeterButton({
  name,
  share,
  tone,
  figure,
  ...props
}: Omit<ComponentProps<"button">, "children" | "className" | "name"> & {
  name: ReactNode;
  /** How much of the bar is filled, from 0 to 1. */
  share: number;
  tone: MeterTone;
  figure: ReactNode;
}) {
  return (
    <button
      {...props}
      type="button"
      className="flex min-h-8 w-full items-center gap-2.5 rounded-row px-2 text-left text-small transition-colors hover:bg-hover data-popup-open:bg-hover"
    >
      <span className="max-w-32 shrink-0 truncate text-muted">{name}</span>{" "}
      <span aria-hidden className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-line-strong">
        <span
          data-share
          data-tone={tone}
          className={cx("block h-full rounded-full", bars[tone])}
          style={{ width: `${share * 100}%` }}
        />
      </span>
      <span className={cx("shrink-0", words[tone])}>{figure}</span>
    </button>
  );
}
