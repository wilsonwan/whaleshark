import type { SessionBackground } from "@whaleshark/protocol";
import { plainText } from "../git";
import { sessionTitle, type Session } from "../sessions";
import { activeSubagent } from "../subagents";
import type { SubagentItem } from "../timeline";

export type RowState = "running" | "done" | "failed" | "stopped";

interface RowFields {
  key: string;
  name: string;
  /** What it does now. */
  doing?: string;
  since: number;
  state: RowState;
  /** When it ended. Null when it is not known. */
  endedAt: number | null;
}

/** Something that runs, or ran, beside the conversation. */
export type BackgroundRow = RowFields &
  (
    | { kind: "entry"; entry: SessionBackground }
    | { kind: "task"; item: SubagentItem }
    | { kind: "session"; session: Session }
  );

const ends: Readonly<Record<string, RowState>> = {
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

const doingOf = (item: SubagentItem | undefined) =>
  item?.progress?.summary ?? item?.progress?.lastTool ?? undefined;

const nameOf = ({ description, name }: SubagentItem) =>
  plainText(description || (name ?? "Subagent"));

function entryRow(entry: SessionBackground, item: SubagentItem | undefined): BackgroundRow {
  const { end } = entry;
  return {
    kind: "entry",
    key: entry.id,
    entry,
    name: plainText(entry.text),
    doing: doingOf(item),
    since: entry.since,
    state: end ? (Object.hasOwn(ends, end.how) && ends[end.how]) || "done" : "running",
    endedAt: end?.at ?? null,
  };
}

function taskRow(item: SubagentItem): BackgroundRow {
  return {
    kind: "task",
    key: item.id,
    item,
    name: nameOf(item),
    doing: doingOf(item),
    since: item.time,
    state: item.status,
    endedAt: item.duration === null ? null : item.time + item.duration,
  };
}

function sessionRow(session: Session): BackgroundRow {
  const runs = activeSubagent(session);
  const failed = session.state === "error";
  return {
    kind: "session",
    key: session.id,
    session,
    name: sessionTitle(session),
    doing: session.line && plainText(session.line.text),
    since: session.workingSince ?? session.lastActivity,
    state: runs ? "running" : failed ? "failed" : session.state === "stopped" ? "stopped" : "done",
    endedAt: runs ? null : session.lastActivity,
  };
}

/** All that runs beside a conversation, and what ended there, the oldest first. */
export function backgroundRows(
  background: readonly SessionBackground[] | undefined,
  children: readonly Session[],
  tasks: readonly SubagentItem[],
): BackgroundRow[] {
  const byId = new Map(tasks.map((item) => [item.id, item]));
  const entries = background ?? [];
  const listed = new Set(entries.map((entry) => entry.item));
  return [
    ...entries.map((entry) =>
      entryRow(entry, entry.item === undefined ? undefined : byId.get(entry.item)),
    ),
    ...children.map(sessionRow),
    ...tasks.filter((item) => !listed.has(item.id)).map(taskRow),
  ].sort((a, b) => a.since - b.since);
}

export const isRunning = (row: BackgroundRow) => row.state === "running";

/**
 * The rows of an open list: those it showed before, as they are now, and those that run. One that
 * is gone from what is known was ended with its agent.
 */
export function shownRows(
  before: readonly BackgroundRow[],
  now: readonly BackgroundRow[],
): BackgroundRow[] {
  const current = new Map(now.map((row) => [row.key, row]));
  const known = new Set(before.map((row) => row.key));
  return [
    ...before.map(
      (row): BackgroundRow =>
        current.get(row.key) ?? (isRunning(row) ? { ...row, state: "stopped" } : row),
    ),
    ...now.filter((row) => isRunning(row) && !known.has(row.key)),
  ];
}

/** A time in words that stay short for hours. */
function inWords(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const two = (value: number) => String(value).padStart(2, "0");
  if (minutes < 60) return `${minutes}m ${two(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${two(minutes % 60)}m`;
}

const shownFromMs = 10_000;

/** How long it ran, or runs already. Null while that is short, and where its end is not known. */
export function ranFor(row: BackgroundRow, now: number): string | null {
  if (row.endedAt !== null) return inWords(Math.max(0, row.endedAt - row.since));
  const runs = now - row.since;
  return isRunning(row) && runs >= shownFromMs ? inWords(runs) : null;
}
