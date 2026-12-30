import type { TimelineItem } from "./model";
import { isNewsItem, isSentence } from "./thread-notes";
import type { TimelineRow } from "./work";

/** What stands above a row, across the column. */
export interface RowMark {
  /** When the message was said, in milliseconds since the epoch. */
  time?: number;
  /** Whether the person has seen what is above, but not this. */
  isNew?: true;
}

/** The silence, in milliseconds, after which a conversation starts again. */
export const pause = 60 * 60 * 1000;

const isMessage = (item: TimelineItem) => item.kind === "user" || isSentence(item);

const dayOf = (time: number) => new Date(time).setHours(0, 0, 0, 0);

/** The messages of a row, of which news can have several. */
const messagesIn = (row: TimelineRow): readonly TimelineItem[] =>
  row.kind === "entry" && isMessage(row.item)
    ? [row.item]
    : row.kind === "news"
      ? row.rows.flatMap((inner) =>
          inner.kind === "entry" && isNewsItem(inner.item) ? [inner.item] : [],
        )
      : [];

/** What can be new to the person: not what they wrote. */
const lastNews = (row: TimelineRow) =>
  row.kind === "news"
    ? messagesIn(row).at(-1)
    : row.kind === "entry" && (isSentence(row.item) || row.item.kind === "threads")
      ? row.item
      : undefined;

/** When the last message of some items was said. */
export const lastTime = (items: readonly TimelineItem[]) =>
  items.findLast((item) => isMessage(item) && item.time > 0)?.time;

/**
 * Marks the first message, the first one of each day and one after a pause with their time, and the
 * first row that holds something newer than `seen`.
 *
 * `before` is when the last message before the rows was said. It is null when there is none, and
 * undefined when that is not known. `seen` is null when that is not known.
 */
export function markRows(
  rows: readonly TimelineRow[],
  { before, seen }: { before: number | null | undefined; seen: number | null },
): readonly TimelineRow[] {
  let previous = typeof before === "number" ? { time: before, day: dayOf(before) } : before;
  const newRow =
    seen === null ? undefined : rows.find((row) => (lastNews(row)?.seq ?? -Infinity) > seen);
  return rows.map((row) => {
    const mark: RowMark = {};
    const messages = messagesIn(row).filter(({ time }) => time > 0);
    const first = messages[0];
    if (first) {
      const day = dayOf(first.time);
      const isTold =
        previous === null ||
        (previous && (previous.day !== day || first.time - previous.time >= pause));
      if (isTold) mark.time = first.time;
      previous = { time: messages.at(-1)!.time, day };
    }
    if (row === newRow) mark.isNew = true;
    if (!Object.keys(mark).length || !(row.kind === "entry" || row.kind === "news")) return row;
    return { ...row, mark };
  });
}
