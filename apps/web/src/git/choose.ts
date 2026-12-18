import type { Desktop } from "../desktop/desktop";
import { createGitServerSource } from "./server-source";
import type { GitSource } from "./source";

export function chooseGitSource(desktop: Desktop, mock: () => GitSource): GitSource {
  return desktop.server ? createGitServerSource(desktop.server) : mock();
}
