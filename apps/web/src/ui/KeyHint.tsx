import type { ReactNode } from "react";
import { cx } from "./classes";

/** A keyboard shortcut. Monospaced at the Micro size, without its weight or case. */
export function KeyHint({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <kbd
      className={cx(
        "inline-flex shrink-0 items-center rounded-sm border border-line bg-surface px-1.25",
        "font-code text-micro font-normal tracking-normal whitespace-nowrap text-subtle normal-case",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
