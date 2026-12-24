import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { useContext, type ReactElement, type ReactNode } from "react";
import { OwnWindowBody } from "./own-window-body";
import { takeReturnedFocus } from "./returned-focus";

export interface TooltipProps {
  content: ReactNode;
  /** The trigger. It must spread the props it receives onto its element. */
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
}

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <BaseTooltip.Provider delay={500} closeDelay={0}>
      {children}
    </BaseTooltip.Provider>
  );
}

export function Tooltip({ content, children, side = "bottom" }: TooltipProps) {
  const container = useContext(OwnWindowBody);
  return (
    <BaseTooltip.Root
      onOpenChange={(open, details) => {
        if (open && details.reason === "trigger-focus" && takeReturnedFocus(details.event.target))
          details.cancel();
      }}
    >
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal container={container}>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-50">
          <BaseTooltip.Popup className="floating-layer max-w-80 rounded-row px-2.5 py-1.5 text-small">
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
