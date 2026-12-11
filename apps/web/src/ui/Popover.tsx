import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ReactElement, ReactNode } from "react";

export interface PopoverProps {
  /** The control that opens the popover. It must spread the props it receives onto its element. */
  trigger: ReactElement;
  /** The popover's accessible name. */
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "top" | "bottom";
  children: ReactNode;
}

/** A floating layer opened from a control, for a few figures and an action. */
export function Popover({
  trigger,
  label,
  open,
  onOpenChange,
  side = "top",
  children,
}: PopoverProps) {
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner side={side} align="end" sideOffset={6} className="z-50">
          <BasePopover.Popup
            aria-label={label}
            className="floating-layer flex max-w-72 min-w-56 flex-col gap-2 rounded-md p-3 outline-none"
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
