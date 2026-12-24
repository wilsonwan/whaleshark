import type { ReactNode } from "react";

/** The row above a device. In a window of its own it also drags that window. */
export function Bar({ isWindow, children }: { isWindow: boolean; children: ReactNode }) {
  return (
    <div
      data-drag-region={isWindow ? "" : undefined}
      className="flex min-h-9 min-w-0 shrink-0 items-center gap-1 px-2.5"
    >
      {children}
    </div>
  );
}
