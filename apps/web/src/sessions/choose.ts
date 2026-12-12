import type { Desktop } from "../desktop/desktop";
import type { SessionSource } from "./data";
import { createServerSource } from "./server-source";

/**
  The source the app shows: the server, whenever the desktop interface has a valid `server`
  part, and otherwise the mock source with sample data. The mock source is made only when it is
  used. There is no setting that chooses.
*/
export function chooseSource(desktop: Desktop, mock: () => SessionSource): SessionSource {
  return desktop.server ? createServerSource(desktop.server, desktop.localServer) : mock();
}
