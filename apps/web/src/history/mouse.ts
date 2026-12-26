import { useEffect } from "react";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory } from "./history";
import { overlayOpen } from "../shell/overlays";

/** The mouse's back and forward buttons, as MouseEvent.button reports them. */
const mouseButtons: Record<number, string> = { 3: "history.back", 4: "history.forward" };

/**
  Goes back or forward on the mouse's back and forward buttons, anywhere in the window. The
  browser's own action on them is prevented, so the document never navigates. While the
  palette, a dialog or Getting started is open, they do nothing.
*/
export function handleMouseButton(event: MouseEvent) {
  const id = mouseButtons[event.button];
  if (!id) return;
  event.preventDefault();
  if (event.type !== "mouseup" || overlayOpen()) return;
  if (
    currentView(getHistory()).kind === "start" ||
    document.querySelector('[role="dialog"],[role="alertdialog"]')
  )
    return;
  runCommand(commandById(id));
}

export function useMouseHistoryButtons() {
  useEffect(() => {
    for (const type of ["mousedown", "mouseup"] as const) {
      window.addEventListener(type, handleMouseButton, { capture: true });
    }
    return () => {
      for (const type of ["mousedown", "mouseup"] as const) {
        window.removeEventListener(type, handleMouseButton, { capture: true });
      }
    };
  }, []);
}
