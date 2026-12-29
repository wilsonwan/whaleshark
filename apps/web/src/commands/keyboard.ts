import { dialogOpen } from "../ui/dialog-open";
import { moveDialogOpen } from "../worktrees/move-command";
import { useEffect } from "react";
import { currentView, getHistory } from "../history";
import { closePalette, getOverlays } from "../shell/overlays";
import { commandForKey, runCommand } from "./registry";

/**
  Runs the command whose shortcut was pressed, wherever the focus is. A shortcut is
  consumed even when its command cannot run, so the browser does not act on it.
*/
export function handleShortcut(event: KeyboardEvent) {
  if (event.target instanceof HTMLElement && event.target.hasAttribute("data-desktop-input"))
    return;
  if (getOverlays().settings === "shortcuts" && document.querySelector("[data-record-shortcut]"))
    return;
  const terminal =
    event.target instanceof HTMLElement && event.target.hasAttribute("data-terminal-input");
  const command = commandForKey(event, terminal);
  if (!command) return;
  if (
    (command.id === "session.sendNext" || command.id === "thread.resolve") &&
    (event.isComposing || event.keyCode === 229 || !command.available())
  )
    return;
  if (
    command.id.startsWith("forge.") &&
    (!(event.target instanceof HTMLElement) ||
      !event.target.closest("[data-forge]") ||
      (command.id === "forge.search" &&
        document.querySelector("[data-forge-log]") &&
        !event.target.closest('[data-forge-log], [data-column="list"]')) ||
      !command.available() ||
      dialogOpen())
  )
    return;
  const history = command.id === "history.back" || command.id === "history.forward";
  if (history && event.target instanceof HTMLElement && event.target.closest("[data-browser-pane]"))
    return;
  // The message box sends with Enter whatever else is pressed with it.
  if (terminal || command.id === "thread.resolve") event.stopPropagation();
  if (
    !getOverlays().palette &&
    dialogOpen() &&
    (command.id.startsWith("terminal.") || command.id === "layout.bottom")
  )
    return;
  event.preventDefault();
  if (history && dialogOpen()) {
    event.stopPropagation();
    return;
  }
  if (event.repeat || moveDialogOpen()) return;
  const overlays = getOverlays();
  if (overlays.palette) {
    if (command.id === "palette.open") closePalette();
    return;
  }
  if (overlays.cli || overlays.cleanup || overlays.addProject !== null) return;
  if (currentView(getHistory()).kind === "start" && !command.id.startsWith("settings.")) return;
  if (overlays.settings && dialogOpen()) return;
  runCommand(command);
}

export function useGlobalShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", handleShortcut, { capture: true });
    return () => window.removeEventListener("keydown", handleShortcut, { capture: true });
  }, []);
}
