import { startsTurn, type TimelineItem, type ToolCall } from "./model";
import type { TimelineRow } from "./work";

export interface PullAddress {
  host: string;
  owner: string;
  name: string;
  number: number;
}

/** The pull requests the agent opened in one turn, at the place where it opened the last. */
export interface OpenedPullsRow {
  kind: "pulls";
  /** The place in the conversation of the step that opened the last of them. */
  seq: number;
  pulls: readonly PullAddress[];
}

const opensOne = /(?:^|[\s;&|(])gh\s+pr\s+create\b/;
const opensOneByName = /(?:pull_request_create|create_pull_request)$/;
const reused = /"created"\s*:\s*false/;
const address = /https:\/\/([a-z\d.-]+)\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d{0,9})(?![\w-])/gi;

function openedBy({ tool, status }: ToolCall): PullAddress[] {
  if (status !== "done") return [];
  const opens =
    tool.kind === "command"
      ? opensOne.test(tool.command)
      : tool.kind === "other" && opensOneByName.test(tool.name) && !reused.test(tool.output ?? "");
  if (!opens || !("output" in tool) || !tool.output) return [];
  return Array.from(tool.output.matchAll(address), ([, host, owner, name, number]) => ({
    host: host!,
    owner: owner!,
    name: name!,
    number: Number(number),
  }));
}

export const pullKey = ({ host, owner, name, number }: PullAddress) =>
  [host, owner, name, number].join("/").toLowerCase();

export function openedPulls(items: readonly TimelineItem[]): OpenedPullsRow[] {
  const rows: OpenedPullsRow[] = [];
  const known = new Set<string>();
  let pulls: PullAddress[] = [];
  for (const item of items) {
    if (startsTurn(item)) pulls = [];
    if (item.kind !== "tool") continue;
    const opened = openedBy(item).filter((pull) => {
      const key = pullKey(pull);
      return !known.has(key) && known.add(key);
    });
    if (opened.length === 0) continue;
    if (pulls.length > 0) rows.pop();
    pulls = [...pulls, ...opened];
    rows.push({ kind: "pulls", seq: item.seq, pulls });
  }
  return rows;
}

function startOf(row: TimelineRow): number {
  switch (row.kind) {
    case "entry":
      return row.item.seq;
    case "files":
      return row.calls[0]!.seq;
    case "changes":
      return row.edits.at(-1)!.seq;
    case "news":
      return startOf(row.rows[0]!);
    case "work":
      return startOf(row.steps[0]!);
    case "request":
    case "pulls":
    case "made":
      return row.seq;
  }
}

/** The rows with each of `opened` after the row that holds its step. */
export function withPulls(
  rows: readonly TimelineRow[],
  opened: readonly OpenedPullsRow[],
): readonly TimelineRow[] {
  if (opened.length === 0) return rows;
  const placed = [...rows];
  for (const pulls of opened.toReversed()) {
    const next = placed.findIndex((row) => startOf(row) > pulls.seq && row.kind !== "changes");
    placed.splice(next === -1 ? placed.length : next, 0, pulls);
  }
  return placed;
}
