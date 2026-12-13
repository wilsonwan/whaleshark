import { moveDialogOpen } from "../worktrees/move-command";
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
  if (
    command.id.startsWith("forge.") &&
    (!(event.target instanceof HTMLElement) ||
      !event.target.closest("[data-forge]") ||
      (command.id === "forge.search" &&
        document.querySelector("[data-forge-log]") &&
        !event.target.closest("[data-forge-log]")) ||
      !command.available() ||
      document.querySelector('[role="dialog"]:not([data-ending-style])'))
  )
    return;
  if (
    (command.id === "history.back" || command.id === "history.forward") &&
    event.target instanceof HTMLElement &&
    event.target.closest("[data-browser-pane]")
  )
    return;
  const terminal =
    event.target instanceof HTMLElement && event.target.hasAttribute("data-terminal-input");
  if (!terminal && (command.id === "terminal.next" || command.id === "terminal.previous")) return;
  if (terminal) {
    if (
      ![
        "layout.bottom",
        "layout.tools",
        "settings.open",
        "files.show",
        "files.search",
        "git.show",
        "terminal.new",
        "terminal.next",
        "terminal.previous",
      ].includes(command.id)
    )
      return;
    event.stopPropagation();
  }
  if (
    !getOverlays().palette &&
    document.querySelector('[role="dialog"]:not([data-ending-style])') &&
    (command.id.startsWith("terminal.") || command.id === "layout.bottom")
  )
    return;
  event.preventDefault();
  if (event.repeat || moveDialogOpen()) return;
  const overlays = getOverlays();
  if (overlays.palette) {
    if (command.id === "palette.open") closePalette();
    return;
  }
  if (overlays.cleanup || overlays.settings !== null || overlays.addProject !== null) return;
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
