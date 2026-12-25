import type { MissionPart } from "@whaleshark/protocol";
import { counted } from "../links";
import type { Session } from "../sessions";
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
  return total ? `${done} of ${counted(total, "part")} done` : "No parts yet";
}

export const stateOf = ({ data }: Pick<MissionRow, "data">) =>
  data.archivedAt !== null ? "Archived" : data.state === "reached" ? "Goal reached" : undefined;

export type PartTone = "working" | "failed" | "done" | "next";

export function partTone({ state }: Pick<MissionPart, "state">, session?: Session): PartTone {
  if (state === "done") return "done";
  if (state !== "working" && state !== "checking") return "next";
  return session?.state === "error" && !session.limitWait ? "failed" : "working";
}

export function partWords(part: MissionPart, session: Session | undefined, now: number): string {
  const { state, note, pullRequests } = part;
  const pulls = pullRequests.map(({ number }) => `#${number}`).join(", ");
  if (state === "done") return [note, pulls].filter(Boolean).join(" · ");
  const tone = partTone(part, session);
  if (tone === "next") return note;
  const says = note || (state === "checking" ? "Being checked" : "");
  const since =
    session?.state === "working" && session.workingSince !== undefined
      ? lasting(now - session.workingSince)
      : "";
  return [tone === "failed" ? "Stopped with an error" : says, since, pulls]
    .filter(Boolean)
    .join(" · ");
}
