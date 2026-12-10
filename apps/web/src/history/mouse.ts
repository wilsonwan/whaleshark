import { useEffect } from "react";
import { commandById, runCommand } from "../commands/registry";
import { overlayOpen } from "../shell/overlays";

/** The mouse's back and forward buttons, as MouseEvent.button reports them. */
const mouseButtons: Record<number, string> = { 3: "history.back", 4: "history.forward" };

/**
  Goes back or forward on the mouse's back and forward buttons, anywhere in the window. The
  browser's own action on them is prevented, so the document never navigates. While the
  palette or the settings window is open, they do nothing.
*/
export function handleMouseButton(event: MouseEvent) {
  const id = mouseButtons[event.button];
  if (!id) return;
  event.preventDefault();
  if (event.type !== "mouseup" || overlayOpen()) return;
  runCommand(commandById(id));
}

/** Listens for the mouse's back and forward buttons while the component is mounted. */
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
