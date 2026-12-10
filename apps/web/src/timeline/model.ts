/*
  A session's timeline as the UI sees it. Every change to a timeline is a row, appended with
  the session's next sequence number. A row adds an item or holds a new version of one.
  Rows are never changed or removed, and neither are items.
*/

interface ItemFields {
  /** Unique within its session. */
  id: string;
  /** The sequence number of the row that added the item. It places the item, which never moves. */
  seq: number;
  /** The sequence number of the row that holds this version. The first version's equals `seq`. */
  rev: number;
  /** When the item was added, in milliseconds since the epoch. */
  time: number;
}

export interface UserMessage extends ItemFields {
  kind: "user";
  text: string;
}

export interface AgentMessage extends ItemFields {
  kind: "agent";
  /** The agent's display name. */
  author: string;
  model: string | null;
  text: string;
  streaming: boolean;
}

export const turnOutcomes = ["stopped", "interrupted", "failed"] as const;
export type TurnOutcome = (typeof turnOutcomes)[number];

/** Added only when a turn ends early. Only a failed turn has an error text. */
export type TurnEnd = ItemFields & { kind: "turn-end" } & (
    | { outcome: "failed"; error: string }
    | { outcome: Exclude<TurnOutcome, "failed">; error?: never }
  );

export type TimelineItem = UserMessage | AgentMessage | TurnEnd;

/** A page of a timeline: at most `pageSize` items, oldest first, each in its latest version. */
export interface TimelinePage {
  items: readonly TimelineItem[];
  /** Whether items older than the page exist. */
  hasOlder: boolean;
}

export const pageSize = 50;

/** The words for each outcome, as shown and as announced. */
export const outcomeLabels: Record<TurnOutcome, string> = {
  stopped: "Stopped",
  interrupted: "Interrupted",
  failed: "Failed",
};
