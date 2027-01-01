import { dialogOpen } from "../ui/dialog-open";
import { moveDialogOpen } from "../worktrees/move-command";
import { useEffect } from "react";
import { currentView, getHistory } from "../history";
import { closePalette, getOverlays, overlayOpen, subscribeOverlays } from "../shell/overlays";
import { holdOrder, leaveVisits, letOrderGo, visitKeyDown, visitKeyUp } from "../sessions";
import { isFolderCommand } from "./folder-id";
import { actsInForge, goesToSession } from "./choices";
import { isCovered } from "./covered";
import { commandForKey, runCommand, type Command } from "./registry";
import { settleFocus } from "./settle-focus";
import { eventKey } from "./shortcuts";
import { leavePlaces, placesKeyDown, placesKeyUp, placesPointerMove } from "./shown-places";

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
  currentView(getHistory()).kind !== "start" ||
  command.id.startsWith("settings.") ||
  command.id === "appearance.themes" ||
  command.id === "appearance.cycle";

/** Whether a press of its key would run the command now, with the focus where it is. */
function canRun(command: Command, target: EventTarget | null) {
  if (getOverlays().palette) return command.id === "palette.open";
  if (!command.available() || !hasPlace(command)) return false;
  if (actsInForge(command.id) && !isInForge(command, target)) return false;
  if (isHistory(command) && isInBrowserPane(target)) return false;
  if (goesToSession(command.id) && isCovered()) return false;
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
  consumed even when its command cannot run, so the browser does not act on it. Only a caller that
  passes every event of the keyboard on says that the release of the keys will be seen too.
*/
export function handleShortcut(event: KeyboardEvent, isReleaseSeen = false) {
  const { target } = event;
  if (target instanceof HTMLElement && target.hasAttribute("data-desktop-input")) return;
  if (document.querySelector("[data-record-shortcut]")) return;
  const terminal = target instanceof HTMLElement && target.hasAttribute("data-terminal-input");
  const command = commandForKey(event, terminal, (each) => canRun(each, target));
  if (!command) return;
  if (
    (isFolderCommand(command.id) ||
      command.id === "session.sendNext" ||
      command.id === "thread.resolve") &&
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
  const isToSession = goesToSession(command.id);
  if ((history && dialogOpen()) || (isToSession && isCovered())) {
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
  const isHeld = event.ctrlKey || event.altKey;
  if (isToSession && isHeld) {
    if (!isReleaseSeen) letOrderGo();
    holdOrder();
  }
  if (command.hold && isHeld && isReleaseSeen) return command.hold(event);
  if (runCommand(command) && !command.normalShortcut) settleFocus(command);
}

function keyDown(event: KeyboardEvent) {
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    /^[1-9]$/.test(event.key) &&
    event.target instanceof Element &&
    event.target.closest("[data-model-picker]")
  )
    return;
  if (document.querySelector("[data-record-shortcut]")) return;
  if (visitKeyDown(event, eventKey(event))) return;
  placesKeyDown(event);
  handleShortcut(event, true);
}

function keyUp(event: KeyboardEvent) {
  visitKeyUp(event);
  placesKeyUp(event);
}

function leaveHeld() {
  leaveVisits();
  leavePlaces();
}

const onVisibility = () => document.hidden && leaveHeld();

const onOverlays = () => overlayOpen() && leaveHeld();

export function useGlobalShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", keyDown, { capture: true });
    window.addEventListener("keyup", keyUp, { capture: true });
    window.addEventListener("pointermove", placesPointerMove, { capture: true, passive: true });
    window.addEventListener("blur", leaveHeld);
    document.addEventListener("visibilitychange", onVisibility);
    const stop = subscribeOverlays(onOverlays);
    return () => {
      window.removeEventListener("keydown", keyDown, { capture: true });
      window.removeEventListener("keyup", keyUp, { capture: true });
      window.removeEventListener("pointermove", placesPointerMove, { capture: true });
      window.removeEventListener("blur", leaveHeld);
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
      leaveHeld();
    };
  }, []);
}
