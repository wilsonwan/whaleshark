import { maxThreadMentions, type MissionNews, type ThreadMention } from "@whaleshark/protocol";
import { counted } from "../links";
import type { ThreadNote } from "../missions";
import { pause, type RowMark } from "./marks";
import type { TimelineItem, UserMessage } from "./model";
import { isNewsItem, notesOf, oncePerThread } from "./thread-notes";
import type { TimelineRow } from "./work";

type EntryRow = Extract<TimelineRow, { kind: "entry" }>;
type NewsEntry = EntryRow & { item: UserMessage & { news: MissionNews } };

/** What a coordinator was told, with the work it did about it, up to its next words. */
export interface NewsRow {
  kind: "news";
  news: MissionNews;
  rows: readonly TimelineRow[];
  /** Its threads, each once. */
  notes: readonly ThreadNote[];
  /** Whether it stands as the line above the sentence that comes next. */
  leads?: boolean;
  /** The model and the effort, when they changed with it and it is one message. */
  divider?: string;
  mark?: RowMark;
}

const isNews = (row: TimelineRow): row is NewsEntry => row.kind === "entry" && isNewsItem(row.item);

const isQuiet = (row: TimelineRow) =>
  row.kind === "work" || row.kind === "files" || row.kind === "changes" || isNews(row);

/** Each thread has its first place and is called what it was called last. */
function add(a: MissionNews, b: MissionNews): MissionNews {
  const threads = new Map<string, ThreadMention>();
  for (const thread of [...(a.threads ?? []), ...(b.threads ?? [])]) threads.set(thread.id, thread);
  return {
    reported: a.reported + b.reported,
    merged: a.merged + b.merged,
    decided: a.decided + b.decided,
    ...(threads.size && { threads: [...threads.values()] }),
  };
}

/**
 * Puts each run of news, and the work between them, in one row. Unless `joins`, every message of
 * news has a row of its own.
 */
export function groupNews(rows: readonly TimelineRow[], joins = true): readonly TimelineRow[] {
  if (!rows.some(isNews)) return rows;
  const grouped: TimelineRow[] = [];
  let open: (Omit<NewsRow, "rows"> & { rows: TimelineRow[] }) | undefined;
  for (const row of rows) {
    if (isNews(row)) {
      const notes = notesOf(row.item);
      if (open && joins) {
        open.news = add(open.news, row.item.news);
        open.notes = oncePerThread([...open.notes, ...notes]);
      } else {
        open = { kind: "news", news: row.item.news, rows: [], notes };
        if (!joins && row.divider) open.divider = row.divider;
        grouped.push(open);
      }
    } else if (!open || !joins || !isQuiet(row)) {
      open = undefined;
      grouped.push(row);
      continue;
    }
    open.rows.push(row);
  }
  return grouped;
}

/** Whether one of its messages names as many threads as one can, so that there may be more. */
export const mayHaveMore = ({ rows }: Pick<NewsRow, "rows">) =>
  rows.some((row) => isNews(row) && row.item.news.threads?.length === maxThreadMentions);

/** "3 threads", or "20 or more threads". */
export const threadCount = (count: number, isMore = false) =>
  isMore ? `${count} or more threads` : counted(count, "thread");

export function newsWords(
  { reported, merged, decided, threads }: MissionNews,
  isMore = false,
): string {
  const from = threads?.length ? threadCount(threads.length, isMore) : counted(reported, "session");
  const words = [
    reported && `${from} reported`,
    merged && `${counted(merged, "part")} merged`,
    decided && counted(decided, "decision"),
  ].filter(Boolean);
  return words.join(" · ") || "Update for the coordinator";
}

export interface Fold {
  /** The items from here on are shown. */
  from: number;
  words: string;
}

const day = 24 * 60 * 60 * 1000;

const isByPerson = (item: TimelineItem) => item.kind === "user" && !item.news;

const isWritten = (item: TimelineItem) =>
  item.kind === "agent" ? item.text !== "" : isByPerson(item);

const isWithoutPause = (items: readonly TimelineItem[]) =>
  items.every((item, index) => index === 0 || item.time - items[index - 1]!.time < pause);

/**
 * What to fold away of the days before `today`, which is when that began. The last thing the person
 * wrote on those days and what came after it stay, unless `today` began in a pause.
 */
export function foldEarlier(
  items: readonly TimelineItem[],
  today: number,
  hasOlder: boolean,
): Fold | null {
  const ofToday = items.findIndex((item) => item.time >= today);
  const before = ofToday < 0 ? items : items.slice(0, ofToday);
  const written = before.findLastIndex(isByPerson);
  const goesOn = ofToday < 0 || (written >= 0 && isWithoutPause(items.slice(written, ofToday + 1)));
  const from = goesOn ? Math.max(written, 0) : ofToday;
  if (from === 0) return null;
  const folded = items.slice(0, from);
  const messages = folded.filter(isWritten).length;
  const latest = folded.at(-1)!.time;
  const when =
    latest >= today ? "Earlier" : latest >= today - day ? "Yesterday and before" : "Earlier days";
  return {
    from,
    words: hasOlder || !messages ? when : `${when} · ${counted(messages, "message")}`,
  };
}
