import { Ellipsis } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { IconButton } from "./IconButton";
import { AnchoredMenu } from "./Menu";

export function useActionMenu() {
  const [at, setAt] = useState<{
    anchor: Element | { getBoundingClientRect: () => DOMRect };
    focus: HTMLElement;
  }>();
  const open = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    event.stopPropagation();
    event.preventDefault();
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("button,a,[tabindex]")
        : null;
    const focus = target && event.currentTarget.contains(target) ? target : event.currentTarget;
    const anchor =
      "clientX" in event && (event.clientX || event.clientY)
        ? { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) }
        : focus;
    setAt({
      anchor,
      focus: focus.matches("button,a,[tabindex]")
        ? focus
        : (focus.querySelector<HTMLElement>('button[aria-haspopup="menu"]') ?? focus),
    });
  };
  return {
    opened: !!at,
    events: {
      onContextMenu: open,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") open(event);
      },
    },
    button: () => (
      <IconButton
        label="File actions"
        icon={<Ellipsis />}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={open}
      />
    ),
    menu: (children: ReactNode) =>
      at && (
        <AnchoredMenu
          open
          anchor={at.anchor}
          onClose={() => setAt(undefined)}
          finalFocus={() => at.focus}
        >
          {children}
        </AnchoredMenu>
      ),
  };
}
