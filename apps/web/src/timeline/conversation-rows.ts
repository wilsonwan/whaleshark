import { mcpMethods } from "@whaleshark/protocol";
import { joinRequests } from "./joined-requests";
import { type MadePlaces, withMade } from "./made-files";
import { lastTime, markRows } from "./marks";
import type { TimelineItem } from "./model";
import { groupNews } from "./news";
import { type OpenedPullsRow, withPulls } from "./opened-pulls";
import { withoutSteps } from "./project-steps";
import {
  continuesAnswer,
  type FileCall,
  type Mode,
  opensMinimalTurn,
  type ReaderRow,
  readerRows,
  type TurnNames,
  withRequest,
} from "./reader";
import { placeOf } from "./row-groups";
import { endsTurn, hangNotes, leadNews, placeNotes } from "./thread-notes";
import { groupWork, hasMore, type StepRow, type TimelineRow } from "./work";

export interface ConversationParts {
  items: readonly TimelineItem[];
  mode: Mode;
  /** Whether the agent works or waits. */
  active: boolean;
  /** The `seq` up to which the turns have ended, also while the agent works again. */
  rested?: number;
  /** Whether the steps of the agent are among the rows, which they are unless it says no. */
  steps?: boolean;
  names?: TurnNames | undefined;
  /** The place of the open request. */
  requestSeq?: number | undefined;
  /** The id of a message that shows in every mode. */
  revealed?: string | undefined;
  pulls?: readonly OpenedPullsRow[];
  /** The files that stand under messages about threads. */
  made?: MadePlaces;
  /** What is known of the time before the items, where the conversation says when things were said. */
  moments?: Moments | null;
}

export interface Moments {
  /** The items before those shown that are loaded. */
  earlier: readonly TimelineItem[];
  /** Whether there are older ones that are not loaded. */
  hasOlder: boolean;
  /** The place of the newest item that the person has seen, or null when that is not known. */
  seen: number | null;
}

function hasMinimalContent(row: ReaderRow) {
  if (row.kind !== "entry" || row.item.kind !== "tool") return true;
  const { tool } = row.item;
  return (
    tool.kind === "other" && mcpMethods["mcp.app"].params.shape.app.safeParse(tool.app).success
  );
}

/** The rows that a conversation shows, each thing in its place. */
export function conversationRows({
  items,
  mode,
  active,
  rested = -1,
  steps = true,
  names,
  requestSeq,
  revealed,
  pulls = [],
  made = new Map(),
  moments = null,
}: ConversationParts): readonly TimelineRow[] {
  const isJoined = mode === "Balanced";
  const read = (given: readonly TimelineItem[]) => {
    const rows = readerRows(joinRequests(given), mode, active, names, revealed, rested);
    return withRequest(mode === "Minimal" ? rows.filter(hasMinimalContent) : rows, requestSeq);
  };
  const first = read(items);
  const places = placeNotes(first, isJoined);
  const unplaced = !places.size
    ? first
    : mode === "Minimal"
      ? first.filter((row) => row.kind !== "entry" || !places.has(row.item.id))
      : read(items.filter(({ id }) => !places.has(id)));
  const rows = steps ? unplaced : withoutSteps(unplaced);
  const grouped = groupNews(isJoined ? groupWork(rows) : rows, isJoined);
  const all = withPulls(grouped, pulls);
  const marked = moments
    ? markRows(all, {
        before: lastTime(moments.earlier) ?? (moments.hasOlder ? undefined : null),
        seen: moments.seen,
      })
    : all;
  return withMade(leadNews(hangNotes(marked, items, places)), made);
}

/** Put a turn's steps next to its last answer, or at its end if there is no answer. */
export function withTurnWork(
  rows: readonly TimelineRow[],
  items: readonly TimelineItem[],
  from = 0,
) {
  const result: TimelineRow[] = [];
  let next = 0;
  let steps: StepRow[] = [];
  let answer: number | undefined;
  function finish(end: number) {
    if (hasMore(steps)) {
      while (next < rows.length && (placeOf(rows[next]!) ?? -1) < (answer ?? end))
        result.push(rows[next++]!);
      result.push({ kind: "work", steps });
    }
    steps = [];
    answer = undefined;
  }
  let start = from;
  while (start > 0 && !opensMinimalTurn(items[start]) && !endsTurn(items[start - 1])) start--;
  for (let index = start; index < items.length; index++) {
    const item = items[index]!;
    if (opensMinimalTurn(item) || endsTurn(item)) finish(item.seq);
    if (item.kind === "agent" && !continuesAnswer(items[index - 1], item)) answer = item.seq;
    if (item.kind === "user") answer = undefined;
    if (item.kind !== "thinking" && item.kind !== "tool") continue;
    answer = undefined;
    if (item.kind === "tool" && (item.tool.kind === "edit" || item.tool.kind === "read"))
      steps.push({ kind: "files", calls: [item as FileCall], tight: true });
    else steps.push({ kind: "entry", item, tight: true });
  }
  finish(Infinity);
  return result.concat(rows.slice(next));
}
