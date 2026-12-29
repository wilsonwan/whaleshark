import { joinRequests } from "./joined-requests";
import { type MadePlaces, withMade } from "./made-files";
import { lastTime, markRows } from "./marks";
import type { TimelineItem } from "./model";
import { groupNews } from "./news";
import { type OpenedPullsRow, withPulls } from "./opened-pulls";
import { withoutSteps } from "./project-steps";
import { type Mode, readerRows, type TurnNames, withRequest } from "./reader";
import { hangNotes, leadNews, placeNotes } from "./thread-notes";
import { groupWork, type TimelineRow } from "./work";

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
  const read = (given: readonly TimelineItem[]) =>
    withRequest(readerRows(joinRequests(given), mode, active, names, revealed, rested), requestSeq);
  const first = read(items);
  const places = placeNotes(first, isJoined);
  const unplaced = places.size ? read(items.filter(({ id }) => !places.has(id))) : first;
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
