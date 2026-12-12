import type { Desktop } from "../desktop/desktop";
import { createFilesServerSource } from "./server-source";
import type { FilesSource } from "./source";

export function chooseFilesSource(desktop: Desktop, mock: () => FilesSource): FilesSource {
  return desktop.server ? createFilesServerSource(desktop.server) : mock();
}
