import type {
  Attachment,
  QuoteLink,
  MissionNews,
  MissionRulesChange,
  TimelineItem as ProtocolItem,
  Forwarded,
  NamedThreads,
  StartedSuggestion,
} from "@whaleshark/protocol";
import type { FileChange } from "../diff";
import type { RequestRecord } from "../requests/model";

/*
  Every change to a timeline is a row, appended with the session's next sequence number. A row
  adds an item or holds a new version of one. Rows are never changed or removed, and neither are
  items.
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
  turn?: { model: string | null; effort: string | null };
  continuesTurn?: true;
  automatic?: string;
  automaticId?: string;
  quotes?: QuoteLink[];
  /** What happened in a mission, when the server wrote it to its coordinator. */
  news?: MissionNews;
  text: string;
  from?: { session: string };
  /** Present when the coordinator of a project passed on what the person wrote. */
  forwarded?: Forwarded;
  /** The threads of its project that the text names. */
  names?: NamedThreads;
  /** Present in the first message of a thread that began as a suggestion. */
  suggestion?: StartedSuggestion;
  attachments?: readonly Attachment[];
}

export function validWatchId(id?: string) {
  return !!id && /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2 ** 31 - 1;
}

export interface AgentMessage extends ItemFields {
  kind: "agent";
  /** The agent's display name. */
  author: string;
  model: string | null;
  text: string;
  streaming: boolean;
}

export interface Thinking extends ItemFields {
  kind: "thinking";
  text: string;
  streaming: boolean;
}

/** An item of a kind this app cannot show. It only holds its place. */
export interface UnknownItem extends ItemFields {
  kind: "unknown";
}

export const turnOutcomes = ["stopped", "interrupted", "failed"] as const;
export type TurnOutcome = (typeof turnOutcomes)[number];

/** Added only when a turn ends early. */
export type TurnEnd = ItemFields & { kind: "turn-end" } & (
    | {
        outcome: "failed";
        error: string;
        limit?: { resetsAt: number | null };
        /** No one is signed in to the agent, and what it said itself. */
        signedOut?: { words: string | null };
        /** The agent does not run in a project that is not trusted. */
        untrusted?: true;
        /** Why it failed, in one plain sentence. */
        why?: string;
      }
    | { outcome: "stopped"; error?: never; stoppedBy?: "pause" | "restart" }
    | { outcome: "interrupted"; error?: never }
  );

export const toolStatuses = ["running", "done", "failed", "declined", "cancelled"] as const;
/** Declined means a person refused the call. Cancelled means the turn ended before it finished. */
export type ToolStatus = (typeof toolStatuses)[number];

interface Output {
  output: string | null;
  outputTruncated?: boolean;
}

export interface CommandTool extends Output {
  kind: "command";
  command: string;
  exitCode: number | null;
}

export interface EditTool {
  kind: "edit";
  /** One or more file changes, in order. */
  changes: readonly FileChange[];
  /** How many changes after these the server dropped to keep the item within its size limit. */
  changesOmitted?: number;
}

export interface ReadTool {
  kind: "read";
  path: string;
  /** The first and last line read, or null for the whole file. */
  lines: { first: number; last: number } | null;
}

export interface SearchTool extends Output {
  kind: "search";
  query: string;
  path: string | null;
  results: number | null;
}

export interface FetchTool extends Output {
  kind: "fetch";
  url: string;
}

export interface OtherTool extends Output {
  app?: string;
  kind: "other";
  /** The tool's name as the agent gave it. */
  name: string;
  /** A one-line summary. */
  summary: string | null;
  input: string | null;
}

export type Tool = CommandTool | EditTool | ReadTool | SearchTool | FetchTool | OtherTool;
export type ToolKind = Tool["kind"];

/** A tool call the agent made. Output grows while it runs, each growth a new version. */
export interface ToolCall extends ItemFields {
  kind: "tool";
  tool: Tool;
  status: ToolStatus;
  /** How long it ran in milliseconds, once it is no longer running. Or null. */
  duration: number | null;
  /** How long it waited for answers so far, in milliseconds. Present only while it runs. */
  waited?: number;
}

/**
  A request the agent made of a person, and how it stands. It is added open, and gets one new
  version when it closes.
*/
export type RequestItem = ItemFields & {
  kind: "request";
  /** The request's id. */
  request: string;
  background?: boolean;
} & RequestRecord;

export const compactionStatuses = ["running", "done", "failed", "cancelled"] as const;
export type CompactionStatus = (typeof compactionStatuses)[number];

export type Compaction = ItemFields & {
  kind: "compaction";
  automatic: boolean;
  /** Each null when the agent did not report it. */
  tokensBefore: number | null;
  tokensAfter: number | null;
} & (
    | { status: "failed"; error: string }
    | { status: Exclude<CompactionStatus, "failed">; error?: never }
  );

export interface PageItem extends ItemFields {
  kind: "page";
  page: string;
  title: string;
  size: number;
  removed: boolean;
  /** The number of the newest version. Absent from older servers. */
  version?: number;
  /** How many versions are kept, up to the newest. Absent from older servers. */
  versions?: number;
}

export type BuildItem = Extract<ProtocolItem, { kind: "build" }>;
export type ProofItem = Extract<ProtocolItem, { kind: "proof" }>;
export type ThreadsItem = Extract<ProtocolItem, { kind: "threads" }>;
export type AgentSwitch = Extract<ProtocolItem, { kind: "agent-switch" }>;
export type SubagentItem = Extract<ProtocolItem, { kind: "subagent" }>;

export type TimelineItem =
  | AgentSwitch
  | Extract<ProtocolItem, { kind: "session-move" }>
  | SubagentItem
  | (ItemFields & {
      kind: "notice";
      text: string;
      cacheCleanup?: string;
      browserPage?: string;
      startsTurn?: true;
      rules?: MissionRulesChange;
    })
  | PageItem
  | BuildItem
  | ProofItem
  | ThreadsItem
  | UserMessage
  | AgentMessage
  | Thinking
  | TurnEnd
  | ToolCall
  | RequestItem
  | Compaction
  | UnknownItem;

export { startsTurn } from "../turns";

/** A page of a timeline: at most `pageSize` items, oldest first, each in its latest version. */
export interface TimelinePage {
  items: readonly TimelineItem[];
  hasOlder: boolean;
}

/** A page of the edits in a timeline, oldest first, each in its latest version. */
export interface EditsPage extends TimelinePage {
  /** Whether a command that was not declined is anywhere before the place the page was asked for. */
  commandsRan: boolean;
}

export const pageSize = 50;

const outcomeLabels: Record<TurnOutcome, string> = {
  stopped: "Stopped",
  interrupted: "Interrupted",
  failed: "Failed",
};

const stoppedLabels = {
  pause: "Stopped by the pause",
  restart: "Cut off by the restart",
};

export const outcomeLabel = (end: TurnEnd): string =>
  end.outcome === "stopped" && end.stoppedBy
    ? stoppedLabels[end.stoppedBy]
    : outcomeLabels[end.outcome];
