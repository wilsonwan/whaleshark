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
  detail,
  ...props
}: Omit<ComponentProps<"button">, "children" | "className" | "name"> & {
  name: ReactNode;
  /** How much of the bar is filled, from 0 to 1. */
  share: number;
  tone: MeterTone;
  figure: ReactNode;
  detail?: string;
}) {
  return (
    <button
      {...props}
      type="button"
      className="grid min-h-8 w-full grid-cols-[minmax(0,auto)_minmax(2rem,1fr)_auto] items-center gap-x-2.5 rounded-row px-2 text-left text-small transition-colors hover:bg-hover data-popup-open:bg-hover"
    >
      <span className="max-w-32 truncate text-muted">{name}</span>{" "}
      <span aria-hidden className="h-1 min-w-8 overflow-hidden rounded-full bg-line-strong">
        <span
          data-share
          data-tone={tone}
          className={cx("block h-full rounded-full", bars[tone])}
          style={{ width: `${share * 100}%` }}
        />
      </span>
      <span className={words[tone]}>{figure}</span>
      {detail && (
        <span aria-hidden className="col-span-full pb-1 text-right text-muted">
          {detail}
        </span>
      )}
    </button>
  );
}
