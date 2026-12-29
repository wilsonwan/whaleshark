import { counted } from "../links";
import type { MissionRow } from "../sessions";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** How long something lasts, such as "24 min". */
export function lasting(ms: number): string {
  if (ms < minute) return "just now";
  if (ms < hour) return `${Math.floor(ms / minute)} min`;
  if (ms < day) return `${Math.floor(ms / hour)} h`;
  return counted(Math.floor(ms / day), "day");
}

type Progress = Pick<MissionRow["data"], "done" | "total">;

export function progressWords({ done, total }: Progress): string {
  return total ? `${done} of ${total} done` : "No threads yet";
}

export const stateOf = ({ data }: Pick<MissionRow, "data">) =>
  data.archivedAt !== null ? "Archived" : data.state === "reached" ? "Goal reached" : undefined;
