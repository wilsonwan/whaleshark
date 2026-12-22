import type { ReactNode } from "react";
import { cx } from "./classes";

export function KeyHint({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <kbd
      className={cx(
        "inline-flex shrink-0 items-center rounded-mark bg-control px-1.25 py-px",
        "font-code text-micro font-normal tracking-normal whitespace-nowrap text-muted normal-case",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
