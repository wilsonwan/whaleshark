import { dialogOpen } from "../ui/dialog-open";
import { moveDialogOpen } from "../worktrees/move-command";
import { useEffect } from "react";
import { currentView, getHistory } from "../history";
import { closePalette, getOverlays } from "../shell/overlays";
import { actsInForge } from "./choices";
import { commandForKey, runCommand, type Command } from "./registry";
import { settleFocus } from "./settle-focus";

const isHistory = ({ id }: Command) => id === "history.back" || id === "history.forward";

function isInForge(command: Command, target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !target.closest("[data-forge]")) return false;
  const isInLog =
    command.id === "forge.search" &&
    document.querySelector("[data-forge-log]") &&
    !target.closest('[data-forge-log], [data-column="list"]');
  return !isInLog;
}

const isInBrowserPane = (target: EventTarget | null) =>
  target instanceof HTMLElement && !!target.closest("[data-browser-pane]");

const isForTerminals = ({ id }: Command) => id.startsWith("terminal.") || id === "layout.bottom";

const hasPlace = (command: Command) =>
  currentView(getHistory()).kind !== "start" || command.id.startsWith("settings.");

/** Whether a press of its key would run the command now, with the focus where it is. */
function canRun(command: Command, target: EventTarget | null) {
  if (getOverlays().palette) return command.id === "palette.open";
  if (!command.available() || !hasPlace(command)) return false;
  if (actsInForge(command.id) && !isInForge(command, target)) return false;
  if (isHistory(command) && isInBrowserPane(target)) return false;
  return !(
    dialogOpen() &&
    (!command.normalShortcut ||
      isHistory(command) ||
      isForTerminals(command) ||
      actsInForge(command.id))
  );
}

/**
  Runs the command whose shortcut was pressed, wherever the focus is. A shortcut is
  consumed even when its command cannot run, so the browser does not act on it.
*/
export function handleShortcut(event: KeyboardEvent) {
  const { target } = event;
  if (target instanceof HTMLElement && target.hasAttribute("data-desktop-input")) return;
  if (getOverlays().settings === "shortcuts" && document.querySelector("[data-record-shortcut]"))
    return;
  const terminal = target instanceof HTMLElement && target.hasAttribute("data-terminal-input");
  const command = commandForKey(event, terminal, (each) => canRun(each, target));
  if (!command) return;
  if (
    (command.id === "session.sendNext" || command.id === "thread.resolve") &&
    (event.isComposing || event.keyCode === 229 || !command.available())
  )
    return;
  if (!command.normalShortcut && dialogOpen()) {
    if (terminal) event.stopPropagation();
    event.preventDefault();
    return;
  }
  if (
    actsInForge(command.id) &&
    (!isInForge(command, target) || !command.available() || dialogOpen())
  )
    return;
  const history = isHistory(command);
  if (history && isInBrowserPane(target)) return;
  if (terminal || command.id === "thread.resolve") event.stopPropagation();
  if (!getOverlays().palette && dialogOpen() && isForTerminals(command)) return;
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
  if (!hasPlace(command)) return;
  if (overlays.settings && dialogOpen()) return;
  if (runCommand(command) && !command.normalShortcut) settleFocus(command);
}

export function useGlobalShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", handleShortcut, { capture: true });
    return () => window.removeEventListener("keydown", handleShortcut, { capture: true });
  }, []);
}
