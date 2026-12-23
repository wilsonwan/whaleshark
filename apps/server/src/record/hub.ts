import type { Attributes } from "./attributes.ts";
import { record } from "./index.ts";

type HubState = NonNullable<Attributes["whaleshark.hub.state"]>;

const working: ReadonlySet<HubState> = new Set(["off", "new", "open", "taken", "off-at-hub"]);

/** Records how one of the three things that this computer does with its hub stands now. */
export function hubChanged(
  line: NonNullable<Attributes["whaleshark.hub.line"]>,
  state: HubState,
): void {
  record.event("hub.changed", {
    "whaleshark.hub.line": line,
    "whaleshark.hub.state": state,
    ...(!working.has(state) && { "error.type": "hub_failed" }),
  });
}
