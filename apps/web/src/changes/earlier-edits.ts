import { useEffect, useState } from "react";
import { useSource, type SessionSource } from "../sessions";
import type { Feed, FeedView, TimelineItem } from "../timeline";

export type EarlierEdits =
  | { kind: "reading" }
  | { kind: "failed" }
  /** The session's server gives only whole timelines. */
  | { kind: "unsupported" }
  | { kind: "read"; items: readonly TimelineItem[]; commandsRan: boolean };

const reading: EarlierEdits = { kind: "reading" };
const none: EarlierEdits = { kind: "read", items: [], commandsRan: false };

async function readEdits(
  source: SessionSource,
  session: string,
  before: number,
  wanted: () => boolean,
): Promise<EarlierEdits> {
  const items: TimelineItem[] = [];
  let commandsRan = false;
  for (let from = before; wanted();) {
    const page = await source.fetchEdits(session, from);
    if (!page) return { kind: "unsupported" };
    items.unshift(...page.items);
    commandsRan ||= page.commandsRan;
    const oldest = page.items[0];
    if (!page.hasOlder || !oldest) break;
    from = oldest.seq;
  }
  return { kind: "read", items, commandsRan };
}

/** The edits placed before the items the feed has loaded, read once and again after a reload. */
export function useEarlierEdits(
  session: string,
  feed: Feed | undefined,
  { timeline: { loaded, hasOlder }, reloads }: FeedView,
  wanted: boolean,
) {
  const source = useSource();
  const [attempt, setAttempt] = useState(0);
  const [held, setHeld] = useState<{ feed: Feed; reloads: number; edits: EarlierEdits }>();
  const due = wanted && loaded && hasOlder;
  useEffect(() => {
    if (!due || !feed) return;
    let live = true;
    const settle = (edits: EarlierEdits) => {
      if (live) setHeld({ feed, reloads, edits });
    };
    settle(reading);
    readEdits(source, session, feed.getView().timeline.from, () => live).then(settle, () =>
      settle({ kind: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [due, feed, reloads, source, session, attempt]);
  const current = held?.feed === feed && held?.reloads === reloads ? held.edits : reading;
  return { edits: due ? current : none, retry: () => setAttempt((count) => count + 1) };
}

/** Earlier edits and the versions a feed holds as one list in `seq` order, each at its latest. */
export function withEarlier(
  earlier: readonly TimelineItem[],
  versions: ReadonlyMap<string, TimelineItem>,
): TimelineItem[] {
  const latest = new Map(versions);
  for (const item of earlier) {
    const held = latest.get(item.id);
    if (!held || held.rev < item.rev) latest.set(item.id, item);
  }
  return [...latest.values()].sort((a, b) => a.seq - b.seq);
}
