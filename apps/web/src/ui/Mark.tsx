import type { ReactNode } from "react";
import { cx } from "./classes";

export type MarkTone = "accent" | "error" | "asks";

const tones: Record<MarkTone, string> = {
  accent: "bg-working",
  error: "bg-error",
  asks: "bg-highlight-icon",
};

/** For the eye only: say in words, beside it or in a label, what waits. */
export function Mark({ tone, className }: { tone: MarkTone; className?: string }) {
  return (
    <span
      aria-hidden
      data-mark={tone}
      className={cx("size-2 shrink-0 rounded-full", tones[tone], className)}
    />
  );
}

export function Marked({ tone, children }: { tone: MarkTone | undefined; children: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {children}
      {tone && <Mark tone={tone} className="absolute -top-0.5 -right-0.5 ring-2 ring-window" />}
    </span>
  );
}
