import { useEffect } from "react";
import { closePalette, getOverlays } from "../shell/overlays";
import { commandForKey, runCommand } from "./registry";

/**
  Runs the command whose shortcut was pressed, wherever the focus is. A shortcut is
  consumed even when its command cannot run, so the browser does not act on it. While the
  palette, the settings window or the Add project dialog is open, shortcuts do nothing, except
  that the palette's own shortcut closes it.
*/
export function handleShortcut(event: KeyboardEvent) {
  const command = commandForKey(event);
  if (!command) return;
  event.preventDefault();
  if (event.repeat) return;
  const overlays = getOverlays();
  if (overlays.palette) {
    if (command.id === "palette.open") closePalette();
    return;
  }
  if (overlays.settings !== null || overlays.addProject !== null) return;
  runCommand(command);
}

/** Listens for shortcuts on the window while the component is mounted. */
export function useGlobalShortcuts() {
  useEffect(() => {
    // The capture phase sees the key before any control does.
    window.addEventListener("keydown", handleShortcut, { capture: true });
    return () => window.removeEventListener("keydown", handleShortcut, { capture: true });
  }, []);
}
