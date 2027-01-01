import { Popover as BasePopover } from "@base-ui/react/popover";
import { cx } from "./classes";
import type { ReactElement, ReactNode } from "react";
import { noted } from "./returned-focus";

export interface PopoverProps {
  /** The control that opens the popover. It must spread the props it receives onto its element. */
  trigger: ReactElement;
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "top" | "bottom";
  stayAbove?: boolean;
  align?: "start" | "center" | "end";
  size?: "small" | "medium" | "large";
  finalFocus?: () => HTMLElement | boolean;
  children: ReactNode;
}

const popup = "floating-layer flex flex-col gap-2 rounded-card p-3.5 outline-none";
const small = "max-w-72 min-w-56 max-h-(--available-height) overflow-y-auto";
const list = "w-80 max-w-(--available-width) max-h-(--available-height) p-2!";

export function Popover({
  trigger,
  label,
  open,
  onOpenChange,
  side = "top",
  stayAbove,
  align = "end",
  size = "small",
  finalFocus,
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
            finalFocus={finalFocus && noted(finalFocus)}
            className={cx(
              popup,
              size === "small"
                ? small
                : "max-h-(--available-height) max-w-(--available-width) overflow-y-auto overscroll-contain",
              size === "medium" && "w-80",
              size === "large" && "w-88",
            )}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

/** An open popover without a control of its own, such as one that a menu opened. */
export function AnchoredPopover({
  label,
  anchor,
  finalFocus,
  size = "small",
  align = "start",
  onClose,
  children,
}: {
  label: string;
  anchor: () => Element | { getBoundingClientRect: () => DOMRect } | null;
  /** Where the focus goes when it closes. True for where it was. */
  finalFocus: () => HTMLElement | boolean;
  /** `list` is for a search field over rows, which scroll by themselves. */
  size?: "small" | "list" | "rule";
  align?: "start" | "end";
  onClose: (escape: boolean) => void;
  children: ReactNode;
}) {
  return (
    <BasePopover.Root
      open
      onOpenChange={(next, details) => !next && onClose(details.reason === "escape-key")}
    >
      <BasePopover.Portal>
        <BasePopover.Positioner
          anchor={anchor}
          side="bottom"
          align={align}
          sideOffset={6}
          className="z-50"
        >
          <BasePopover.Popup
            aria-label={label}
            finalFocus={noted(finalFocus)}
            className={cx(
              popup,
              size === "rule"
                ? "w-140 max-w-(--available-width) max-h-(--available-height) overflow-auto overscroll-contain"
                : size === "list"
                  ? list
                  : small,
            )}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
