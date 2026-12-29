import { plainText } from "../git";
import { missionsOf, type Missions, projectKey, type SessionSource } from "../sessions";
import { openLater } from "./open-later";
import {
  canOpen,
  canStart,
  type CardPage,
  type Known,
  lineOf,
  sessionOf,
  type Standing,
  standingOf,
  type SuggestedItem,
  titleOf,
} from "./suggested";
import { problemWords, suggestedTasks, type SuggestedTasks } from "./suggested-tasks";
import { threadBoard } from "./thread-board";

/** How long a start may stand in the line before it counts as waiting for room, in milliseconds. */
export const roomWait = 2_000;
/** How long an accepted start may show nothing of itself before the row can be pressed again. */
export const startWait = 10_000;

/** Several starts whose outcome is said in one sentence. */
interface Batch {
  open: Set<string>;
  started: string[];
  waiting: string[];
  problems: string[];
}

interface Start {
  /** Whether it has stood in the line for so long that it waits for room. */
  hasWaited: boolean;
  /** The version of what the directory said of the thread then. */
  seq: number | undefined;
  /** Whether the server took it. */
  isTaken: boolean;
  /** Whether nothing came of it for too long after that. */
  isLate: boolean;
  batch: Batch;
}

/** What the person can do with the suggestions of a project now. */
export interface Limits {
  /** Whether they are only a record: nothing can be started, read or put away. */
  isReadOnly: boolean;
  isAway: boolean;
  isPaused: boolean;
  /** Whether a suggestion can be put away. */
  putsAway: boolean;
}

export interface RowView extends Limits {
  standing: Standing;
  title: string;
  line: string;
  isChanged: boolean;
  isOpen: boolean;
  /** Whether the server was asked to put it away or to bring it back. */
  isMoving: boolean;
  failure: string;
}

const rowKey = (item: string, thread: string) => `${item}/${thread}`;
const threadsWord = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);

function saidOf({ started, waiting, problems }: Batch) {
  const said = (threads: readonly string[], one: (title: string) => string, more: string) =>
    threads.length === 0
      ? []
      : [threads.length === 1 ? one(threads[0]!) : `${threadsWord(threads.length)} ${more}`];
  return [
    ...(started.length > 1
      ? [`Started ${threadsWord(started.length)}`]
      : started.map((title) => `Started the thread ${title}`)),
    ...said(waiting, (title) => `${title} starts when there is room`, "start when there is room"),
    ...new Set(problems),
  ].join(". ");
}

function createDesk(source: SessionSource, store: Missions, machine: string, mission: string) {
  const board = threadBoard(source, machine, mission);
  const listeners = new Set<() => void>();
  const starts = new Map<string, Start>();
  const failures = new Map<string, string>();
  /** What went wrong with the button for all, by the card. */
  const cardFailures = new Map<string, string>();
  const opened = new Set<string>();
  const moving = new Set<string>();
  const opener = openLater(machine, mission);
  let said: { key: number; text: string } | null = null;
  const tasks: SuggestedTasks = suggestedTasks(store, mission, tell);

  function tell() {
    for (const listener of listeners) listener();
  }
  const say = (text: string) => {
    if (text) said = { key: (said?.key ?? 0) + 1, text };
  };

  const namedOf = (thread: string) => store.snapshot().threads.get(thread);
  function known(thread: string): Known {
    const detail = store.known(mission);
    const named = namedOf(thread);
    const listed = named ? null : board.thread(thread);
    return {
      named: listed?.state === "resolved" ? { ...listed, about: listed.line } : named,
      part: detail?.parts.find((part) => part.id === thread),
      readAt: listed === undefined ? undefined : detail?.mission.updatedAt,
      isStarting: starts.has(thread),
    };
  }
  const nameOf = (thread: string) => {
    const { named, part } = known(thread);
    return plainText(named?.title ?? part?.title ?? "") || "The thread";
  };

  /** What became of a start, or undefined while it is on its way. */
  function outcomeOf(thread: string, { hasWaited, seq, isTaken, isLate }: Start) {
    const facts = known(thread);
    const named = namedOf(thread);
    if (sessionOf(facts) !== null) return "started";
    if (named?.state === "queued")
      return hasWaited && !named.suggestion?.starting ? "waiting" : undefined;
    if (!isTaken) return undefined;
    if (named && named.seq !== seq) {
      if (named.suggestion?.failed) return "failed";
      if (named.state !== "suggested") return "over";
    }
    return isLate ? "over" : undefined;
  }

  function finish(thread: string, note?: (batch: Batch) => void) {
    const start = starts.get(thread);
    if (!start) return;
    starts.delete(thread);
    const { batch } = start;
    note?.(batch);
    batch.open.delete(thread);
    if (!batch.open.size) say(saidOf(batch));
  }

  function look() {
    tasks.look((thread) => sessionOf(known(thread)) !== null);
    const arrived: string[] = [];
    for (const [thread, start] of starts) {
      const outcome = outcomeOf(thread, start);
      if (!outcome) continue;
      finish(thread, ({ started, waiting, problems }) => {
        if (outcome === "started") started.push(nameOf(thread));
        else if (outcome === "waiting") waiting.push(nameOf(thread));
        else if (outcome === "failed")
          problems.push(`Could not start ${nameOf(thread)}. ${namedOf(thread)?.about ?? ""}`);
      });
      if (outcome === "started") arrived.push(thread);
      else opener.forget(thread);
    }
    tell();
    for (const thread of arrived) opener.arrived(thread);
  }
  store.subscribe(look);

  /** Saves what the person changed, and says at the row why it could not. */
  async function saveFirst(item: string, thread: string) {
    const problem = await tasks.save(thread);
    if (problem === null) return true;
    opened.add(rowKey(item, thread));
    if (!tasks.view(thread)?.problem && !tasks.view(thread)?.isConflict)
      failures.set(thread, problem);
    finish(thread, ({ problems }) => problems.push(`${nameOf(thread)}: ${problem}`));
    opener.forget(thread);
    tell();
    return false;
  }

  async function begin(item: string, threads: readonly string[], refuse: (words: string) => void) {
    const fresh = threads.filter((thread) => !starts.has(thread));
    if (!fresh.length) return;
    const batch: Batch = { open: new Set(fresh), started: [], waiting: [], problems: [] };
    const begun = fresh.map((thread): Start => ({
      seq: namedOf(thread)?.seq,
      hasWaited: false,
      isTaken: false,
      isLate: false,
      batch,
    }));
    const later = (wait: number, note: "hasWaited" | "isLate") =>
      setTimeout(() => {
        for (const start of begun) start[note] = true;
        look();
      }, wait);
    fresh.forEach((thread, index) => {
      starts.set(thread, begun[index]!);
      failures.delete(thread);
      opened.delete(rowKey(item, thread));
    });
    cardFailures.delete(item);
    tell();
    later(roomWait, "hasWaited");
    const isSaved = await Promise.all(fresh.map((thread) => saveFirst(item, thread)));
    const ready = fresh.filter((_, index) => isSaved[index]);
    if (!ready.length) return;
    try {
      await store.call("missions.startThreads", { id: mission, threads: ready });
      for (const start of begun) start.isTaken = true;
      later(startWait, "isLate");
      look();
    } catch (failure) {
      const words = problemWords(failure);
      refuse(words);
      for (const thread of ready) {
        finish(thread, ({ problems }) => problems.push(words));
        opener.forget(thread);
      }
      tell();
    }
  }

  function limits(): Limits {
    const { connection, startsThreads, editsThreads, rows } = store.snapshot();
    const about = rows.get(mission)?.data ?? store.known(mission)?.mission;
    return {
      isReadOnly: !startsThreads || (about?.archivedAt ?? null) !== null,
      isAway: connection === undefined,
      isPaused: (about?.pausedAt ?? null) !== null,
      putsAway: editsThreads,
    };
  }

  const standing = (page: CardPage, thread: string) => standingOf(thread, known(thread), page);

  return {
    machine,
    mission,
    tasks,
    limits,
    standing,
    said: () => said,
    cardFailure: (item: string) => cardFailures.get(item) ?? "",
    row(page: CardPage, item: SuggestedItem, thread: string): RowView {
      const mention = item.threads.find(({ id }) => id === thread)!;
      const facts = known(thread);
      const now = standingOf(thread, facts, page);
      const open = canStart(now);
      return {
        ...limits(),
        standing: now,
        title: titleOf(facts, mention),
        line: lineOf(now, facts, mention),
        isChanged: open && tasks.isChanged(thread),
        isOpen: open && opened.has(rowKey(item.id, thread)),
        isMoving: moving.has(thread),
        failure: canOpen(now) || now === "starting" ? "" : (failures.get(thread) ?? ""),
      };
    },
    /** The threads of a card that can be started, in their order. */
    ready: (page: CardPage, item: SuggestedItem) =>
      item.threads.flatMap(({ id }) => (canStart(standing(page, id)) ? [id] : [])),
    setOpen(item: string, thread: string, isOpen: boolean) {
      if (isOpen) opened.add(rowKey(item, thread));
      else opened.delete(rowKey(item, thread));
      tell();
    },
    /** Starts a thread, and opens it beside the chat once it is there. */
    start(item: string, thread: string) {
      if (starts.has(thread)) return;
      opener.expect(thread);
      void begin(item, [thread], (words) => failures.set(thread, words));
    },
    /** Starts several threads with one call. None of them opens by itself. */
    startAll(item: string, threads: readonly string[]) {
      opener.forget();
      void begin(item, threads, (words) => cardFailures.set(item, words));
    },
    async save(thread: string, isForced = false) {
      failures.delete(thread);
      const problem = await tasks.save(thread, isForced);
      if (problem === null) return;
      if (!tasks.view(thread)?.isConflict) failures.set(thread, problem);
      say(problem);
      tell();
    },
    /** Puts a suggestion away, or brings it back. */
    async putAway(thread: string, isAway: boolean) {
      if (moving.has(thread)) return;
      moving.add(thread);
      failures.delete(thread);
      tell();
      try {
        await store.call("missions.changeThread", { id: mission, thread, dismissed: isAway });
        say(isAway ? `Put away ${nameOf(thread)}` : `Brought back ${nameOf(thread)}`);
      } catch (failure) {
        failures.set(thread, problemWords(failure));
        say(problemWords(failure));
      }
      moving.delete(thread);
      tell();
    },
    subscribe(this: void, listener: () => void, thread?: string) {
      listeners.add(listener);
      const stop = thread === undefined ? undefined : board.subscribe(listener, thread);
      return () => {
        stop?.();
        listeners.delete(listener);
      };
    },
  };
}
export type SuggestedDesk = ReturnType<typeof createDesk>;

const desks = new WeakMap<SessionSource, Map<string, SuggestedDesk>>();

/** What the person does with the suggestions of a project, kept for as long as the window is open. */
export function suggestedDesk(
  source: SessionSource,
  machine: string,
  mission: string,
): SuggestedDesk | undefined {
  const store = missionsOf(source, machine);
  if (!store) return undefined;
  let ofSource = desks.get(source);
  if (!ofSource) desks.set(source, (ofSource = new Map<string, SuggestedDesk>()));
  const key = projectKey({ machine, id: mission });
  let desk = ofSource.get(key);
  if (!desk) ofSource.set(key, (desk = createDesk(source, store, machine, mission)));
  return desk;
}
