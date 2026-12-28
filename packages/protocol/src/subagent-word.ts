import type { QueueEntry } from "./sessions.ts";

export interface SubagentWord {
  /** `report` when the turn ended, `question` when it needs an answer. */
  kind: "report" | "question";
  title: string;
}

const openings = ['Subagent "', 'Session "'];
const kinds = [
  ["ended its turn: ", "report"],
  ["is waiting for an answer to question ", "question"],
] as const;

/**
 * What a waiting entry is that the server queued for a subagent, or for a session that an agent
 * started for the person. Null for every other entry.
 */
export function subagentWord({ from, text }: Pick<QueueEntry, "from" | "text">) {
  const opening = openings.find((start) => text.startsWith(start));
  if (!from || !opening) return null;
  const closing = `" (${from.session}) `;
  const end = text.indexOf(closing);
  if (end === -1) return null;
  const rest = text.slice(end + closing.length);
  const kind = kinds.find(([start]) => rest.startsWith(start))?.[1];
  return kind ? ({ kind, title: text.slice(opening.length, end) } satisfies SubagentWord) : null;
}
