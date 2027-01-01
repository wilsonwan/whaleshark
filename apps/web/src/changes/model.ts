import type { FileChange } from "../diff";
import { startsTurn, type TimelineItem } from "../timeline/model";

export const changeRanges = [
  "session",
  "turn",
  "choose",
  "uncommitted",
  "base",
  "commits",
] as const;
export type ChangeRange = (typeof changeRanges)[number];

export const rangeLabels: Record<ChangeRange, string> = {
  session: "This session",
  turn: "Last turn",
  choose: "Choose turn",
  uncommitted: "Not committed",
  base: "Against base branch",
  commits: "Commits",
};

export interface EditedFile {
  path: string;
  /** The file's changes from the conversation, oldest first. */
  changes: readonly FileChange[];
}

export interface RecordedChanges {
  files: readonly EditedFile[];
  /** True when a shell command ran in the range, which may have changed files not listed. */
  commandsRan: boolean;
  /** Changes the server left out of edit items to keep them within their size limit. */
  omitted: number;
}

export const holdsTurnStart = (items: readonly TimelineItem[]) => items.some(startsTurn);

function lastTurnStart(items: readonly TimelineItem[]) {
  for (let index = items.length - 1; index >= 0; index--) {
    if (startsTurn(items[index]!)) return index;
  }
  return 0;
}

/** The edits a session's conversation records, for the whole session or from the last message on. */
export function recordedChanges(
  items: readonly TimelineItem[],
  range: "session" | "turn",
  fileKey = (path: string) => path,
): RecordedChanges {
  const byPath = new Map<string, FileChange[]>();
  let commandsRan = false;
  let omitted = 0;
  for (const item of items.slice(range === "turn" ? lastTurnStart(items) : 0)) {
    if (item.kind !== "tool") continue;
    if (item.tool.kind === "command") {
      if (item.status !== "declined") commandsRan = true;
      continue;
    }
    if (item.tool.kind !== "edit" || item.status !== "done") continue;
    omitted += item.tool.changesOmitted ?? 0;
    for (const change of item.tool.changes) {
      const key = fileKey(change.path);
      const list = byPath.get(key);
      if (list) list.push(change);
      else byPath.set(key, [change]);
    }
  }
  return {
    files: [...byPath.values()].map((changes) => ({ path: changes[0]!.path, changes })),
    commandsRan,
    omitted,
  };
}
