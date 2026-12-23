import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode } from "react";
import { cx } from "./classes";

const scrollbar = cx(
  "pointer-events-none flex touch-none p-0.5 opacity-0 transition-opacity select-none",
  "data-hovering:pointer-events-auto data-hovering:opacity-100",
  "data-scrolling:pointer-events-auto data-scrolling:opacity-100 data-scrolling:duration-0",
  "data-[orientation=horizontal]:h-2 data-[orientation=vertical]:w-2",
);

export function ScrollArea({
  className,
  children,
  "aria-label": ariaLabel,
}: {
  className?: string;
  children: ReactNode;
  /** Names the scroll area as a region. Without it, the scroll area has no role. */
  "aria-label"?: string;
}) {
  return (
    <BaseScrollArea.Root className={cx("relative min-h-0 min-w-0 overflow-hidden", className)}>
      <BaseScrollArea.Viewport
        data-viewport
        role={ariaLabel ? "region" : undefined}
        aria-label={ariaLabel}
        className="h-full max-h-[inherit] overscroll-contain rounded-[inherit]"
      >
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar orientation="vertical" className={scrollbar}>
        <BaseScrollArea.Thumb className="w-full rounded-full bg-line-strong" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Scrollbar orientation="horizontal" className={scrollbar}>
        <BaseScrollArea.Thumb className="h-full rounded-full bg-line-strong" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}
