import type { MissionNews, ThreadMention } from "@whaleshark/protocol";
import { counted } from "../links";
import type { ThreadsItem, TimelineItem, UserMessage } from "./model";
import type { TimelineRow } from "./work";

type EntryRow = Extract<TimelineRow, { kind: "entry" }>;
type NewsEntry = EntryRow & { item: UserMessage & { news: MissionNews } };

/** What a coordinator was told, with the work it did about it, up to its next words. */
export interface NewsRow {
  kind: "news";
  news: MissionNews;
  rows: readonly TimelineRow[];
}

const isNews = (row: TimelineRow): row is NewsEntry =>
  row.kind === "entry" && row.item.kind === "user" && row.item.news !== undefined;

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

/** Puts each run of news, and the work between them, in one row. */
export function groupNews(rows: readonly TimelineRow[]): readonly TimelineRow[] {
  if (!rows.some(isNews)) return rows;
  const grouped: TimelineRow[] = [];
  let open: { kind: "news"; news: MissionNews; rows: TimelineRow[] } | undefined;
  for (const row of rows) {
    if (isNews(row)) {
      if (open) open.news = add(open.news, row.item.news);
      else grouped.push((open = { kind: "news", news: row.item.news, rows: [] }));
    } else if (!open || !isQuiet(row)) {
      open = undefined;
      grouped.push(row);
      continue;
    }
    open.rows.push(row);
  }
  return grouped;
}

export function newsWords({ reported, merged, decided }: MissionNews): string {
  const words = [
    reported && `${counted(reported, "session")} reported`,
    merged && `${counted(merged, "part")} merged`,
    decided && counted(decided, "decision"),
  ].filter(Boolean);
  return words.join(" · ") || "Update for the coordinator";
}

export function threadsWords({ act, threads }: Pick<ThreadsItem, "act" | "threads">): string {
  const one = threads.length === 1;
  const several = counted(threads.length, "thread");
  const what =
    act === "started"
      ? `Started ${one ? "a thread" : several}`
      : act === "sent"
        ? `Wrote to ${one ? "a thread" : several}`
        : one
          ? "Thread"
          : "Threads";
  return `${what}: ${threads.map(({ title }) => title).join(", ")}`;
}

export interface Fold {
  /** The items from here on are shown. */
  from: number;
  words: string;
}

const day = 24 * 60 * 60 * 1000;

const isWritten = (item: TimelineItem) =>
  item.kind === "agent" ? item.text !== "" : item.kind === "user" && !item.news;

/**
 * What to fold away of the days before `today`, which is when that began. The last thing the person
 * wrote and what came after it always stay.
 */
export function foldEarlier(
  items: readonly TimelineItem[],
  today: number,
  hasOlder: boolean,
): Fold | null {
  const ofToday = items.findIndex((item) => item.time >= today);
  const written = items.findLastIndex((item) => item.kind === "user" && !item.news);
  const from = ofToday < 0 ? Math.max(written, 0) : ofToday;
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
