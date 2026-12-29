import { startedText } from "../session-line-text.ts";
import type { StoredPart } from "./store.ts";

/** A place under the limit that a thread holds, from before its session is made until it runs. */
export interface Start {
  /** In milliseconds since the epoch. */
  at: number;
  /** What starts it: the line of those that waited for room, the coordinator, or an automation. */
  by: "line" | "coordinator" | "schedule";
  /** Its part, for one that comes into the plan only with its session. */
  added: Omit<StoredPart, "session"> | undefined;
  /** Undefined until it is made. */
  session?: string;
}

/** Who made the thread, for one that comes into the plan with its session. */
export const originOf = ({ by }: Start) => (by === "schedule" ? by : "coordinator");

export type Starts = ReadonlyMap<string, Start>;

/** The parts, and after them the threads that wait for their session to come into the plan. */
export function withStarts(parts: readonly StoredPart[], starts: Starts): StoredPart[] {
  const known = new Set(parts.map(({ id }) => id));
  const added = [...starts.values()].flatMap(({ added }) =>
    added && !known.has(added.id) ? { ...added, session: null } : [],
  );
  return [...parts, ...added];
}

/** A part as the apps show it while its session is made. One from the line shows that it waits. */
export function asStarting(part: StoredPart, starts: Starts): StoredPart {
  const start = starts.get(part.id);
  const starting = start !== undefined && start.by !== "line" && start.session === undefined;
  const shown = starting ? { ...part, state: "working", note: startedText } : part;
  return shown.state === "working" && shown.session === null ? { ...shown, starting } : shown;
}
