import type { Desktop } from "../desktop/desktop";
import { createTerminalServerSource, type TerminalSource } from "./source";

export function chooseTerminalSource(desktop: Desktop, mock: () => TerminalSource) {
  return desktop.server ? createTerminalServerSource(desktop.server) : mock();
}
