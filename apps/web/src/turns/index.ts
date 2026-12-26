import type { TimelineItem } from "../timeline";

/** Whether a turn starts here: at a message, or at the notice of a turn the agent began itself. */
export const startsTurn = (item: TimelineItem) =>
  item.kind === "user" || (item.kind === "notice" && item.startsTurn === true);
