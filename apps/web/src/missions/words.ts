import { counted } from "../links";
import { agoText, type MissionRow } from "../sessions";
import type { ListSort } from "./list-view";
import type { ListedProject } from "./use";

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

export interface CardWord {
  text: string;
  /** Whether it is what the person is asked for. */
  isCall?: boolean;
}

/** What a card says under the name, in the order it is shown. */
export function cardWords(
  project: ListedProject,
  { sort, now, computer }: { sort: ListSort; now: number; computer: string | undefined },
): CardWord[] {
  const { needsYou, working, isCoordinating, active, data } = project;
  const state = stateOf(project);
  return [
    ...(needsYou ? [{ text: `${needsYou} for you`, isCall: true }] : []),
    ...(working ? [{ text: `${working} working` }] : isCoordinating ? [{ text: "working" }] : []),
    ...(state ? [{ text: state }] : []),
    { text: agoText(sort === "created" ? data.createdAt : active, now) },
    ...(computer ? [{ text: computer }] : []),
  ];
}
