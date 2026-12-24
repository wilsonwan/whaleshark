import type { Attributes } from "./attributes.ts";
import { record } from "./index.ts";

/** Records what happened with the links of guests, and never whose or of what. */
export function guestsChanged(
  change: NonNullable<Attributes["whaleshark.guests.change"]>,
  count = 1,
): void {
  record.event("guests.changed", {
    "whaleshark.guests.change": change,
    "whaleshark.guests.count": count,
    ...(change === "failed" && { "error.type": "guests_failed" }),
  });
}
