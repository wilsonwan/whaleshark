import { Popover as BasePopover } from "@base-ui/react/popover";
import { cx } from "./classes";
import type { ReactElement, ReactNode } from "react";

export interface PopoverProps {
  /** The control that opens the popover. It must spread the props it receives onto its element. */
  trigger: ReactElement;
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "top" | "bottom";
  stayAbove?: boolean;
  align?: "start" | "center" | "end";
  size?: "small" | "large";
  children: ReactNode;
}

export function Popover({
  trigger,
  label,
  open,
  onOpenChange,
  side = "top",
  stayAbove,
  align = "end",
  size = "small",
  children,
}: PopoverProps) {
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner
          side={side}
          align={align}
          collisionAvoidance={stayAbove ? { side: "none", align: "shift" } : undefined}
          sideOffset={6}
          className="z-50"
        >
          <BasePopover.Popup
            aria-label={label}
            className={cx(
              "floating-layer flex flex-col gap-2 rounded-card p-3.5 outline-none",
              size === "small"
                ? "max-w-72 min-w-56"
                : "max-h-(--available-height) w-88 max-w-(--available-width) overflow-y-auto overscroll-contain",
            )}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
