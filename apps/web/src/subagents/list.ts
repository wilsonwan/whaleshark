import { useEffect, useState } from "react";
import { agentRunning } from "../sessions/current";
import { useSource, useSourceState, type SessionSource } from "../sessions/data";
import { byLastActivity, type Session } from "../sessions/model";
import { families } from "../sessions/subagents";
import { openFeed, type Feed, type FeedView } from "../timeline/feed";
import { emptyTimeline } from "../timeline/merge";
import type { SubagentItem } from "../timeline/model";

const itemsPerLook = 500;

export const activeSubagent = (session: Session) => agentRunning(session) || session.hold !== null;

interface Search {
  view: FeedView;
  failed: boolean;
  looks: number;
}

interface SharedSearch {
  feed: Feed;
  search: Search;
  users: number;
  asked: number | undefined;
  listeners: Set<() => void>;
  lookFurther(): void;
  retry(): void;
}

const searches = new WeakMap<SessionSource, Map<string, SharedSearch>>();

function startSearch(source: SessionSource, session: string): SharedSearch {
  const feed = openFeed(source, session);
  const shared: SharedSearch = {
    feed,
    search: { view: feed.getView(), failed: false, looks: 1 },
    users: 0,
    asked: undefined,
    listeners: new Set(),
    lookFurther() {
      update(shared.search.looks + 1);
    },
    retry() {
      shared.asked = undefined;
      update(shared.search.looks);
    },
  };
  function update(looks: number) {
    const view = feed.getView();
    const { timeline, loadingOlder } = view;
    const due =
      timeline.items.length < looks * itemsPerLook &&
      timeline.loaded &&
      timeline.hasOlder &&
      !loadingOlder;
    if (due && shared.asked !== timeline.from) {
      shared.asked = timeline.from;
      feed.loadOlder();
      if (feed.getView() !== view) return;
    }
    shared.search = { view, failed: due && shared.asked === timeline.from, looks };
    for (const listener of shared.listeners) listener();
  }
  feed.subscribe(() => update(shared.search.looks));
  return shared;
}

function join(source: SessionSource, session: string) {
  let bySession = searches.get(source);
  if (!bySession) searches.set(source, (bySession = new Map<string, SharedSearch>()));
  const sessions = bySession;
  const shared = sessions.get(session) ?? startSearch(source, session);
  sessions.set(session, shared);
  shared.users++;
  const leave = () => {
    shared.users--;
    if (shared.users > 0) return;
    shared.feed.close();
    shared.listeners.clear();
    sessions.delete(session);
  };
  return { shared, leave };
}

function runningFirst<Entry>(entries: readonly Entry[], running: (entry: Entry) => boolean) {
  return [...entries.filter(running), ...entries.filter((entry) => !running(entry))];
}

const emptyView: FeedView = { timeline: emptyTimeline, loadingOlder: false, reloads: 0 };

/**
  The subagents of a session: its descendant sessions and the subagent tasks found in its
  timeline, running ones first. Every caller for the same session and source shares one search
  of the timeline, so they see the same list.
*/
export function useSubagents(session: Session) {
  const source = useSource();
  const state = useSourceState();
  const [held, setHeld] = useState<{
    source: SessionSource;
    session: string;
    shared: SharedSearch;
    search: Search;
  } | null>(null);
  useEffect(() => {
    const { shared, leave } = join(source, session.id);
    const update = () => setHeld({ source, session: session.id, shared, search: shared.search });
    shared.listeners.add(update);
    update();
    return () => {
      shared.listeners.delete(update);
      leave();
    };
  }, [source, session.id]);
  const current = held?.source === source && held.session === session.id ? held : null;
  const view = current?.search.view ?? emptyView;
  const { timeline } = view;
  const failed = current?.search.failed ?? false;
  const looks = current?.search.looks ?? 1;
  const children = runningFirst(
    byLastActivity(families(state?.sessions).descendants.get(session.id) ?? []),
    activeSubagent,
  );
  const tasks = runningFirst(
    timeline.items.filter((item): item is SubagentItem => item.kind === "subagent").reverse(),
    (item) => item.status === "running",
  );
  return {
    children,
    tasks,
    feed: current?.shared.feed,
    reloads: view.reloads,
    hasOlder: timeline.hasOlder,
    failed,
    searching:
      !timeline.loaded ||
      (timeline.hasOlder && timeline.items.length < looks * itemsPerLook && !failed),
    retry: () => current?.shared.retry(),
    lookFurther: () => current?.shared.lookFurther(),
  };
}

export function subagentCounts({
  children,
  tasks,
}: Pick<ReturnType<typeof useSubagents>, "children" | "tasks">) {
  const needsYou = children.filter((child) => child.state === "needs-you").length;
  const running =
    children.filter((child) => activeSubagent(child) && child.state !== "needs-you").length +
    tasks.filter((item) => item.status === "running").length;
  return { all: children.length + tasks.length, running, needsYou };
}
