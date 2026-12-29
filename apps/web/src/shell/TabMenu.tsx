import { useRef, type HTMLAttributes, type KeyboardEvent, type MouseEvent } from "react";
import { AnchoredMenu, MenuItem } from "../ui/Menu";
import type { ToolsTab } from "./tools-tab";

export interface TabMenuPlace {
  tab: ToolsTab;
  /** The tab itself, which gets the focus back. */
  opener: HTMLElement;
  /** Where it was pressed. Undefined when a key opened it. */
  point?: DOMRect;
  /** False from when it closes, so that its entries stay until it is gone. */
  isOpen: boolean;
}

const tabOf = ({ target }: { target: EventTarget }) =>
  target instanceof Element ? target.closest<HTMLElement>('[role="tab"]') : null;

/** What a tab needs to open its menu by a right click, Shift+F10 or the menu key. */
export function opensTabMenu(
  tab: ToolsTab,
  open: (place: TabMenuPlace) => void,
): Pick<HTMLAttributes<HTMLElement>, "onContextMenu" | "onKeyDown"> {
  return {
    onContextMenu: (event: MouseEvent) => {
      const opener = tabOf(event);
      if (!opener) return;
      event.preventDefault();
      open({
        tab,
        opener,
        point: new DOMRect(event.clientX, event.clientY, 0, 0),
        isOpen: true,
      });
    },
    onKeyDown: (event: KeyboardEvent) => {
      const isMenuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
      const opener = tabOf(event);
      if (!isMenuKey || !opener || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      open({ tab, opener, isOpen: true });
    },
  };
}

export function TabMenu({
  place,
  tabs,
  onLeave,
  close,
}: {
  place: TabMenuPlace | null;
  /** All tabs in their order, also those that do not fit in the row. */
  tabs: readonly ToolsTab[];
  onLeave: () => void;
  /** Closes what an entry says and gives the focus to what is chosen then. */
  close: {
    one: (tab: ToolsTab) => void;
    /** `next` is chosen when the chosen tab is among them. */
    several: (tabs: readonly ToolsTab[], next?: ToolsTab) => void;
  };
}) {
  const isDone = useRef(false);
  if (!place) return null;
  const { tab, opener, point, isOpen } = place;
  const others = tabs.filter((other) => other !== tab);
  const right = tabs.slice(tabs.indexOf(tab) + 1);
  const act = (run: () => void) => () => {
    isDone.current = true;
    run();
  };
  return (
    <AnchoredMenu
      open={isOpen}
      onClose={onLeave}
      anchor={point ? { getBoundingClientRect: () => point } : opener}
      finalFocus={() => {
        const hasActed = isDone.current;
        isDone.current = false;
        return hasActed ? false : opener;
      }}
    >
      <MenuItem onClick={act(() => close.one(tab))}>Close</MenuItem>
      <MenuItem disabled={!others.length} onClick={act(() => close.several(others, tab))}>
        Close others
      </MenuItem>
      <MenuItem disabled={!right.length} onClick={act(() => close.several(right, tab))}>
        Close tabs to the right
      </MenuItem>
      <MenuItem onClick={act(() => close.several(tabs))}>Close all</MenuItem>
    </AnchoredMenu>
  );
}
