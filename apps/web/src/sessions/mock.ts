import {
  pageSize,
  type TimelineItem,
  type TimelinePage,
  type ToolCall,
  type ToolStatus,
} from "../timeline/model";
import type { SessionSource, SourceChange, SourceState } from "./data";
import type { Project, Session, SessionState } from "./model";

/*
  A source held in memory. It starts from a sample set and keeps its changes until the page
  reloads. Nothing is stored. Tests make their own, and change entities in it to drive the UI.
*/

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An item as the mock writes it. The mock gives it its sequence numbers. */
export type ItemDraft = DistributiveOmit<TimelineItem, "seq" | "rev">;

/** An item a script adds. It takes the time the step plays. */
export type ScriptItem = DistributiveOmit<ItemDraft, "time">;

/**
  A change to a tool call. A status other than running with no duration given takes the time
  since the call was added.
*/
export interface ToolUpdate {
  id: string;
  status?: ToolStatus;
  /** For a command only. */
  exitCode?: number | null;
  duration?: number | null;
}

/**
  One timed step of a script. `delay` is the time after the step before it, in milliseconds.
  `append` adds text to an agent message, or output to a tool call. `finish` ends an agent
  message's streaming, and `tool` changes a tool call.
*/
export type ScriptStep = { delay: number } & (
  | { add: ScriptItem }
  | { append: { id: string; text: string } }
  | { finish: string }
  | { tool: ToolUpdate }
  | { state: Exclude<SessionState, "needs-you"> }
);

/** Data that lists timed steps for one session. */
export interface Script {
  session: string;
  steps: readonly ScriptStep[];
}

export interface SampleSet {
  projects: readonly Project[];
  sessions: readonly Session[];
  /** Each session's timeline, oldest first. Each item is written as one row. */
  timelines?: Readonly<Record<string, readonly ItemDraft[]>>;
  /** Scripts the source plays once, from when it is made. */
  scripts?: readonly Script[];
}

export interface MockSource extends SessionSource {
  /** Adds or replaces whole entities, as a server would report them. */
  put(entities: { projects?: readonly Project[]; sessions?: readonly Session[] }): void;
  /** Removes entities by id. */
  remove(ids: { projects?: readonly string[]; sessions?: readonly string[] }): void;
  /**
    Writes an item into a session's timeline as one row: a new item, or a new version of the
    item with the same id, which keeps its place and its time. Returns the version written.
  */
  write(session: string, item: ItemDraft): TimelineItem;
  /** Plays a script with timers. Returns a way to stop it. */
  play(script: Script): () => void;
}

/** The delay of a page older than the first, so the loading state can be seen. */
export const olderPageDelay = 300;

interface StoredTimeline {
  /** The last sequence number given. */
  last: number;
  /** The latest version of each item, in `seq` order. */
  items: TimelineItem[];
  /** Each item's index in `items`. */
  index: Map<string, number>;
  listeners: Set<(item: TimelineItem) => void>;
}

/** A tool call with text added to its output. A tool with no output field is left as it is. */
function withOutput(call: ToolCall, text: string): ToolCall {
  const { tool } = call;
  if (tool.kind === "edit" || tool.kind === "read") return call;
  return { ...call, tool: { ...tool, output: (tool.output ?? "") + text } };
}

function updateTool(call: ToolCall, update: ToolUpdate): ToolCall {
  const status = update.status ?? call.status;
  let duration = update.duration === undefined ? call.duration : update.duration;
  if (update.duration === undefined && status !== "running" && call.status === "running") {
    duration = Date.now() - call.time;
  }
  const tool =
    call.tool.kind === "command" && update.exitCode !== undefined
      ? { ...call.tool, exitCode: update.exitCode }
      : call.tool;
  return { ...call, tool, status, duration };
}

export function createMockSource(sample: SampleSet): MockSource {
  let state: SourceState = { projects: [...sample.projects], sessions: [...sample.sessions] };
  const listeners = new Set<(change: SourceChange) => void>();
  const timelines = new Map<string, StoredTimeline>();

  function publish(change: Partial<SourceChange>) {
    const full: SourceChange = {
      projects: change.projects ?? [],
      sessions: change.sessions ?? [],
      removedProjects: change.removedProjects ?? [],
      removedSessions: change.removedSessions ?? [],
    };
    const replace = <T extends { id: string }>(
      list: readonly T[],
      changed: readonly T[],
      removed: readonly string[],
    ) => {
      const byId = new Map(changed.map((entity) => [entity.id, entity]));
      const kept = list
        .filter((entity) => !removed.includes(entity.id))
        .map((entity) => byId.get(entity.id) ?? entity);
      const known = new Set(list.map((entity) => entity.id));
      return [...kept, ...changed.filter((entity) => !known.has(entity.id))];
    };
    state = {
      projects: replace(state.projects, full.projects, full.removedProjects),
      sessions: replace(state.sessions, full.sessions, full.removedSessions),
    };
    for (const listener of listeners) listener(full);
  }

  /** Applies a rule to one session and reports the whole session. */
  function update(id: string, change: (session: Session) => Session): Promise<void> {
    const session = state.sessions.find((candidate) => candidate.id === id);
    if (session) publish({ sessions: [change(session)] });
    return Promise.resolve();
  }

  function timeline(session: string): StoredTimeline {
    let stored = timelines.get(session);
    if (!stored) {
      stored = { last: 0, items: [], index: new Map(), listeners: new Set() };
      timelines.set(session, stored);
    }
    return stored;
  }

  function write(session: string, draft: ItemDraft): TimelineItem {
    const stored = timeline(session);
    const rev = ++stored.last;
    const position = stored.index.get(draft.id);
    const previous = position === undefined ? undefined : stored.items[position]!;
    const item = {
      ...draft,
      seq: previous?.seq ?? rev,
      rev,
      time: previous?.time ?? draft.time,
    } as TimelineItem;
    if (position === undefined) {
      stored.index.set(item.id, stored.items.length);
      stored.items.push(item);
    } else {
      stored.items[position] = item;
    }
    for (const listener of stored.listeners) listener(item);
    return item;
  }

  function latest(session: string, id: string) {
    const stored = timelines.get(session);
    const position = stored?.index.get(id);
    return position === undefined ? undefined : stored!.items[position];
  }

  function playStep(session: string, step: ScriptStep) {
    if ("add" in step) {
      write(session, { ...step.add, time: Date.now() } as ItemDraft);
    } else if ("append" in step) {
      const item = latest(session, step.append.id);
      if (item?.kind === "agent") write(session, { ...item, text: item.text + step.append.text });
      if (item?.kind === "tool") write(session, withOutput(item, step.append.text));
    } else if ("tool" in step) {
      const item = latest(session, step.tool.id);
      if (item?.kind === "tool") write(session, updateTool(item, step.tool));
    } else if ("finish" in step) {
      const item = latest(session, step.finish);
      if (item?.kind === "agent") write(session, { ...item, streaming: false });
    } else {
      void update(session, ({ request: _request, ...entry }) => ({ ...entry, state: step.state }));
    }
  }

  function play(script: Script) {
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      const step = script.steps[index];
      if (!step) return;
      timer = setTimeout(() => {
        index++;
        playStep(script.session, step);
        next();
      }, step.delay);
    };
    next();
    return () => clearTimeout(timer);
  }

  function page(session: string, before: number | undefined): TimelinePage {
    const items = timelines.get(session)?.items ?? [];
    let end = items.length;
    if (before !== undefined) {
      let low = 0;
      while (low < end) {
        const middle = (low + end) >>> 1;
        if (items[middle]!.seq < before) low = middle + 1;
        else end = middle;
      }
    }
    const start = Math.max(0, end - pageSize);
    return { items: items.slice(start, end), hasOlder: start > 0 };
  }

  for (const [session, drafts] of Object.entries(sample.timelines ?? {})) {
    for (const draft of drafts) write(session, draft);
  }
  for (const script of sample.scripts ?? []) play(script);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    pin: (id) => update(id, (session) => ({ ...session, pinnedAt: Date.now() })),
    unpin: (id) => update(id, (session) => ({ ...session, pinnedAt: null })),
    rename: (id, title) => update(id, (session) => ({ ...session, title: title.trim() })),
    snooze: (id, until) => update(id, (session) => ({ ...session, snoozedUntil: until })),
    wake: (id) => update(id, (session) => ({ ...session, snoozedUntil: null })),
    archive: (id) =>
      update(id, (session) => ({
        ...session,
        archivedAt: Date.now(),
        pinnedAt: null,
        snoozedUntil: null,
      })),
    unarchive: (id) => update(id, (session) => ({ ...session, archivedAt: null })),
    markRead: (id) => update(id, (session) => ({ ...session, unread: false })),
    markUnread: (id) => update(id, (session) => ({ ...session, unread: true })),
    fetchTimeline(session, before) {
      const result = page(session, before);
      if (before === undefined) return Promise.resolve(result);
      return new Promise((resolve) => setTimeout(() => resolve(result), olderPageDelay));
    },
    subscribeTimeline(session, listener) {
      const stored = timeline(session);
      // Each subscription is its own entry, so the same function can subscribe twice.
      const entry = (item: TimelineItem) => listener(item);
      stored.listeners.add(entry);
      return () => {
        stored.listeners.delete(entry);
      };
    },
    put: ({ projects = [], sessions = [] }) => publish({ projects, sessions }),
    remove: ({ projects = [], sessions = [] }) =>
      publish({ removedProjects: projects, removedSessions: sessions }),
    write,
    play,
  };
}
