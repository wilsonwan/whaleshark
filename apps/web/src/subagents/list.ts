import { useEffect, useState } from "react";
import { identity, useHidden } from "./hidden";
import { agentRunning } from "../sessions/current";
import {
  ready,
  useRemoteSubagent,
  useSource,
  useFromSource,
  sameEntries,
  type SessionSource,
  byLastActivity,
  type Session,
  families,
} from "../sessions";
import { openFeed, type Feed, type FeedView } from "../timeline/feed";
import { emptyTimeline } from "../timeline/merge";
import type { SubagentItem } from "../timeline/model";

const itemsPerLook = 500;

export const activeSubagent = (session: Session) => agentRunning(session) || session.hold !== null;

interface Search {
  view: FeedView;
  failed: boolean;
  searching: boolean;
}

interface SharedSearch {
  feed: Feed;
  search: Search;
  users: number;
  asked: number | undefined;
  listeners: Set<() => void>;
  lookFurther(): void;
  retry(): void;
  close(): void;
}

const searches = new WeakMap<SessionSource, Map<string, SharedSearch>>();

function startSearch(source: SessionSource, session: string): SharedSearch {
  const feed = openFeed(source, session);
  let searchEnd: number | undefined;
  const shared: SharedSearch = {
    feed,
    search: { view: emptyView, failed: false, searching: true },
    users: 0,
    asked: undefined,
    listeners: new Set(),
    lookFurther() {
      searchEnd = feed.getView().timeline.from - 1;
      update();
    },
    close() {
      unsubscribe();
      feed.close();
    },
    retry() {
      shared.asked = undefined;
      update();
    },
  };
  function update() {
    const view = feed.getView();
    const { timeline, loadingOlder } = view;
    const online = ready(source.getConnection());
    if (!online || view.reloads !== shared.search.view.reloads) shared.asked = undefined;
    searchEnd ??= timeline.items.at(-1)?.seq;
    const lastInBatch = timeline.items[itemsPerLook - 1];
    const searching =
      !timeline.loaded ||
      (timeline.hasOlder &&
        (!lastInBatch || searchEnd === undefined || lastInBatch.seq > searchEnd));
    const due = online && searching && timeline.loaded && !loadingOlder;
    const failed = due && shared.asked === timeline.from;
    shared.search = { view, failed, searching: searching && !failed };
    if (due && !failed) {
      shared.asked = timeline.from;
      feed.loadOlder();
      if (feed.getView() !== view) return;
    }
    for (const listener of shared.listeners) listener();
  }
  const unsubscribe = source.subscribeConnection(update);
  feed.subscribe(update);
  update();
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
    shared.close();
    shared.listeners.clear();
    sessions.delete(session);
  };
  return { shared, leave };
}

function runningFirst<Entry>(entries: readonly Entry[], running: (entry: Entry) => boolean) {
  return [...entries.filter(running), ...entries.filter((entry) => !running(entry))];
}

export function independentTasks(children: readonly Session[], tasks: readonly SubagentItem[]) {
  const ids = new Set(children.map(identity));
  return tasks
    .toReversed()
    .filter((task) => {
      const key = identity(task);
      if (ids.has(key)) return false;
      ids.add(key);
      return true;
    })
    .reverse();
}

const none: readonly Session[] = [];
const emptyView: FeedView = { timeline: emptyTimeline, loadingOlder: false, reloads: 0 };

/** The descendant sessions of a session. The list stays the same one until one of them changes. */
export function useDescendants(session: Session) {
  return useFromSource(
    (state) => families(state?.sessions).descendants.get(session.id) ?? none,
    sameEntries,
  );
}

/**
  The subagents of a session: its descendant sessions and the subagent tasks found in its
  timeline, running ones first. Every caller for the same session and source shares one search
  of the timeline, so they see the same list.
*/
export function useSubagents(session: Session) {
  const source = useSource();
  const below = useDescendants(session);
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
  const children = runningFirst(byLastActivity(below), activeSubagent);
  const tasks = runningFirst(
    independentTasks(
      children,
      timeline.items.filter((item): item is SubagentItem => item.kind === "subagent"),
    ).reverse(),
    (item) => item.status === "running",
  );
  useRemoteSubagent(session, tasks);
  const { hidden, setHidden } = useHidden(session, [
    ...children.filter(activeSubagent).map(identity),
    ...tasks.filter((task) => task.status === "running").map(identity),
  ]);
  return {
    children: children.filter((child) => !hidden(child)),
    tasks: tasks.filter((task) => !hidden(task)),
    hidden: [...children, ...tasks].filter(hidden),
    setHidden,
    items: timeline.items,
    feed: current?.shared.feed,
    reloads: view.reloads,
    hasOlder: timeline.hasOlder,
    failed,
    searching: current?.search.searching ?? true,
    retry: () => current?.shared.retry(),
    lookFurther: () => current?.shared.lookFurther(),
  };
}
