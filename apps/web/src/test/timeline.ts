import type {
  AgentMessage,
  Compaction,
  TimelineItem,
  Tool,
  ToolCall,
  ToolStatus,
  TurnEnd,
  UserMessage,
} from "../timeline/model";
import type { TimelineListener } from "../sessions";
import { T0 } from "./sessions";

export { pageSize } from "../timeline/model";

/*
  Each takes its `seq`, and its `rev` defaults to the same.
*/

export function userItem(seq: number, text = `Message ${seq}`, fields: Partial<UserMessage> = {}) {
  return { id: `i${seq}`, kind: "user", seq, rev: seq, time: T0, text, ...fields } as UserMessage;
}

export function agentItem(
  seq: number,
  text = `Reply ${seq}`,
  fields: Partial<AgentMessage> = {},
): AgentMessage {
  return {
    id: `i${seq}`,
    kind: "agent",
    seq,
    rev: seq,
    time: T0,
    author: "Claude Code",
    model: "Opus (High)",
    text,
    streaming: false,
    ...fields,
  };
}

export function turnEndItem(
  seq: number,
  outcome: TurnEnd["outcome"],
  fields: Partial<Pick<TurnEnd, "id" | "rev" | "time">> = {},
): TurnEnd {
  const base = { id: `i${seq}`, kind: "turn-end" as const, seq, rev: seq, time: T0, ...fields };
  return outcome === "failed"
    ? { ...base, outcome, error: "The agent process exited with code 137." }
    : { ...base, outcome };
}

/** A new version of an item, written as row `rev`. */
export function version<T extends TimelineItem>(item: T, rev: number, change: Partial<T> = {}): T {
  return { ...item, ...change, rev };
}

/** A tool call. Its duration defaults to 0.4s once it is no longer running. */
export function toolItem(
  seq: number,
  tool: Tool,
  status: ToolStatus = "done",
  fields: Partial<ToolCall> = {},
): ToolCall {
  return {
    id: `i${seq}`,
    kind: "tool",
    seq,
    rev: seq,
    time: T0,
    tool,
    status,
    duration: status === "running" ? null : 400,
    ...fields,
  };
}

/** A timeline listener that takes items and fails the test on a reload. */
export function itemListener(item: (item: TimelineItem) => void): TimelineListener {
  return {
    item,
    reload: () => {
      throw new Error("Unexpected reload");
    },
  };
}

type CompactionFields = Partial<Omit<Compaction, "status" | "error">> &
  ({ status: "failed"; error: string } | { status: Exclude<Compaction["status"], "failed"> });

export function compactionItem(seq: number, fields: CompactionFields): Compaction {
  return {
    id: `i${seq}`,
    kind: "compaction",
    seq,
    rev: seq,
    time: T0,
    automatic: false,
    tokensBefore: 84_000,
    tokensAfter: 12_000,
    ...fields,
  } as Compaction;
}
