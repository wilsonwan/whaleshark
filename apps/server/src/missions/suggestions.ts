import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  isBranchName,
  maxThreadMentions,
  maxTitleLength,
  missionLimits,
  partHasRun,
  type ParsedParams,
  type PermissionMode,
  type Result,
  type ThreadMention,
} from "@whaleshark/protocol";
import { requireDurableWrite } from "../full-disk.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { ActionError, sender, type SentBy, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { takenKinds } from "../adapter.ts";
import {
  checkValues,
  resolveWorktree,
  startMode,
  withPassedFiles,
  type Conversation,
  type StoredFiles,
} from "../tools/session-tools.ts";
import { missionLink, type MissionLink } from "./link.ts";
import { type PlanRoom, TooManyThreads } from "./old-parts.ts";
import {
  hasStarted,
  newId,
  type MissionStore,
  type StoredMission,
  type StoredPart,
  type ThreadRow,
} from "./store.ts";
import { isSuggested, readStart, SuggestionStore, type StoredStart } from "./suggestion-store.ts";
import type { ThreadAct } from "./untold.ts";
import { couldNotStart, marksOf, onlyChoices, withoutMessage } from "./waiting-starts.ts";

/** How long the line rests after a start for which the computer had no room. */
export const roomRetryMs = 30_000;

/** The place of a thread under the limit, from before its session is made until it runs. */
export interface Place {
  link: MissionLink;
  release: (started: boolean) => void;
}

interface Host {
  db: DatabaseSync;
  clock: SessionClock;
  log: (line: string) => void;
  sessions: Sessions;
  store: MissionStore;
  projects: Conversation["projects"];
  attachments: StoredFiles;
  check: (params: ParsedParams<"sessions.start">) => Promise<void>;
  start: (
    params: ParsedParams<"sessions.start"> & SentBy & { [missionLink]: MissionLink },
  ) => Promise<Result<"sessions.start">>;
  send: (params: ParsedParams<"sessions.send"> & SentBy) => unknown;
  /** Takes back a session that never got its first message, with its worktree. */
  undo: (session: string) => Promise<void>;
  /** Throws while nothing of the project may start. */
  active: (mission: string) => StoredMission;
  coordinator: (mission: string) => string | undefined;
  parts: (mission: string, ids?: Iterable<string>) => StoredPart[];
  room: PlanRoom;
  isStarting: (mission: string, part: string) => boolean;
  freePlaces: (mission: string) => number;
  hold: (mission: string, part: string) => Place;
  /** The folder with that id, or the one that the thread gets without a choice. */
  folder: (
    mission: StoredMission,
    folder: string | undefined,
    thread: string | undefined,
  ) => { id: string } | undefined;
  worker: (
    mission: StoredMission,
    start: StoredStart,
  ) => Pick<ParsedParams<"sessions.start">, "agent" | "model" | "thinkingLevel">;
  mention: (coordinator: string, part: StoredPart, session: string | null) => ThreadMention;
  noteEdit: (mission: string, part: string, act: ThreadAct | "suggested") => () => void;
  save: (mission: StoredMission, isWork: boolean) => void;
  durable: <T>(write: () => T) => T;
  /** Tells the apps, and looks what can go on now. */
  changed: (mission: string, parts: Iterable<string>, added?: Iterable<string>) => void;
  states: (mission: string, parts: ReadonlySet<string>) => { id: string; state: string }[];
  noteStarted: (coordinator: string, session: string) => void;
  /** Tells the coordinator the next end of the thread at once. */
  wake: (mission: string, part: string) => void;
  background: (work: Promise<void>) => void;
}

/** What the coordinator suggests, with all text as the person is to read it. */
export interface SuggestedThread {
  /** One that has not started, which this takes the place of. */
  thread?: string | undefined;
  title: string;
  task: string;
  start: StoredStart;
}

type SavedPart = Omit<StoredPart, "session">;

/** Says that the computer has no room now, so the thread keeps its place in the line. */
const noRoom = new Set<string>([
  errorCode.limitReached,
  errorCode.tooManySessions,
  errorCode.gitBusy,
  errorCode.sessionBusy,
  errorCode.storageFull,
]);

const refusal = (code: string, { id, title }: SavedPart, text: string) =>
  new ActionError(code, `“${title}” (part ${id}) ${text}`);

/** What was kept with what is given now. What depends on a choice goes with that choice. */
export function chooseAnew(kept: StoredStart, given: StoredStart): StoredStart {
  const { model, thinkingLevel, baseBranch, branch, worktree, ...rest } = onlyChoices(kept);
  const isOther = (key: "agent" | "model" | "folder") =>
    given[key] !== undefined && given[key] !== kept[key];
  const keepsBranch = !isOther("folder") && given.worktree !== false;
  return withoutOpen({
    ...rest,
    ...(!isOther("agent") && !isOther("model") && { model, thinkingLevel }),
    ...(!isOther("folder") && { worktree }),
    ...(keepsBranch && { baseBranch, branch }),
    ...withoutOpen(onlyChoices(given)),
  });
}

const withoutOpen = (start: StoredStart): StoredStart =>
  Object.fromEntries(Object.entries(start).filter(([, value]) => value !== undefined));

/**
 * The threads that the coordinator suggests, the card in its chat that shows them, and the line of
 * those that wait for room. No other thread of the project starts before the line is empty.
 */
export class Suggestions {
  readonly #host: Host;
  readonly #store: SuggestionStore;
  readonly #starts = new Set<{ mission: string; stop: AbortController; end: Promise<void> }>();
  readonly #resting = new Map<string, unknown>();
  #begun = false;
  #closed = false;

  constructor(host: Host) {
    this.#host = host;
    this.#store = new SuggestionStore(host.db);
  }

  /** Goes on with the lines from before the server started. */
  begin(missions: readonly string[], halfMade: readonly { mission: string; session: string }[]) {
    this.#begun = true;
    for (const { mission, session } of halfMade)
      this.#host.background(this.#undo(session).then(() => this.next(mission)));
    for (const mission of missions) this.next(mission);
  }

  close(): void {
    this.#closed = true;
    for (const { stop } of this.#starts) stop.abort();
    for (const timer of this.#resting.values()) this.#host.clock.clearTimeout(timer);
    this.#resting.clear();
  }

  /** What the entity of a thread without a session says of it. */
  standing(mission: string, part: string, row: ThreadRow | undefined) {
    const isQueued = row?.waitsSince != null;
    const isFailed = row?.problem != null;
    if (!row || (!isQueued && !isFailed && !isSuggested(row))) return undefined;
    const coordinator = this.#host.coordinator(mission);
    return {
      card: (coordinator && this.#store.cards(coordinator).get(part)) ?? null,
      ...(isQueued && this.#host.isStarting(mission, part) && { starting: true as const }),
      ...(isFailed && !isQueued && { failed: true as const }),
    };
  }

  /** The parts that were started and wait for room. */
  line(mission: string): string[] {
    return this.#store.line(mission);
  }

  /** How many places the line needs before the coordinator gets one. */
  waiting(mission: string): number {
    return this.line(mission).filter((part) => !this.#host.isStarting(mission, part)).length;
  }

  /** A part whose start elsewhere needs a retry, outside the local line. */
  plan(
    mission: StoredMission,
    part: SavedPart,
    task: string,
    choices: StoredStart,
    isNew: boolean,
  ): void {
    const { id } = mission;
    this.#host.durable(() => {
      this.#host.room.make(id, { adds: isNew ? 1 : 0, back: [part.id], named: [part.id] });
      this.saveTask(id, part, task, choices);
      this.#host.save(mission, true);
    });
    this.#host.changed(id, [part.id], isNew ? [part.id] : []);
  }

  /** Keeps the start choices and full first message beside the shorter detail in the plan. */
  saveTask(id: string, part: SavedPart, task: string, choices: StoredStart): void {
    const { store } = this.#host;
    const now = this.#host.clock.now();
    const detail = part.detail || cutString(task, missionLimits.detail);
    store.savePart(id, { ...part, detail, updatedAt: now });
    store.keepThread(id, part, now);
    const start = readStart(store.thread(id, part.id)?.start) ?? { planned: true as const };
    const awayRetry = { task, start: choices, ...(!part.detail && { preview: true as const }) };
    this.#store.setStart(id, part.id, { ...start, awayRetry }, now);
  }

  /** A suggestion, or the task for a retry on another computer. */
  kept(
    mission: string,
    key: string,
    isAway: boolean,
  ): { task: string; start: StoredStart } | undefined {
    const start = readStart(this.#host.store.thread(mission, key)?.start);
    const [part] = this.#host.parts(mission, [key]);
    if (!part || hasStarted(part) || partHasRun(part.state) || !start) return undefined;
    if (isAway && start.awayRetry) return start.awayRetry;
    if (!start.planned) return { task: part.detail || part.title, start };
    return undefined;
  }

  /** Runs once the thread has a session, in whatever way it got one. */
  started(mission: string, part: string): void {
    this.#store.started(mission, part, this.#host.clock.now());
  }

  leaveLine(mission: string): void {
    this.#store.leaveLine(mission, this.#host.clock.now());
  }

  /** Before some of the chat leaves it, or comes back. The threads follow once that is done. */
  leaving(mission: string, coordinator: string): void {
    this.#store.forgetCards(coordinator);
    this.#host.background(
      Promise.resolve().then(() => {
        this.#store.forgetCards(coordinator);
        if (!this.#closed) this.#host.changed(mission, this.#host.parts(mission).map(idOf));
      }),
    );
  }

  /** Writes the suggestions into the plan, and a card with them into the chat. All of it, or nothing. */
  async suggest(mission: string, coordinator: string, threads: readonly SuggestedThread[]) {
    const { store, sessions, clock, db } = this.#host;
    const named = new Set(threads.flatMap(({ thread }) => thread ?? []));
    if (named.size < threads.filter(({ thread }) => thread !== undefined).length)
      throw new ActionError("invalid_input", "Name each thread once");
    const checked: SuggestedThread[] = [];
    for (const { thread, ...one } of threads) {
      const { start } = this.#planned(mission, { thread, ...one });
      const checkedStart = await this.check(mission, coordinator, start, thread);
      checked.push({ thread, ...one, start: checkedStart });
    }
    const made = checked.map((one) => ({ ...this.#planned(mission, one), isNew: !one.thread }));
    const added = made.filter(({ isNew }) => isNew).map(({ part }) => part.id);
    const change = { adds: added.length, back: named };
    this.#host.room.check(mission, change);
    const cards = this.#store.cards(coordinator);
    const rows = store.threads(mission);
    const dismissed = store.dismissed(mission);
    const taken = this.#host
      .parts(mission)
      .filter(
        (part) =>
          !hasStarted(part) &&
          !partHasRun(part.state) &&
          !named.has(part.id) &&
          !dismissed.has(part.id) &&
          cards.has(part.id) &&
          isSuggested(rows.get(part.id)) &&
          rows.get(part.id)!.waitsSince === null &&
          !this.#host.isStarting(mission, part.id),
      )
      .slice(-(maxThreadMentions - made.length));
    const row = (part: SavedPart, { about }: StoredStart) => ({
      ...this.#host.mention(coordinator, { ...part, session: null }, null),
      ...(about && { about: sessions.scrubCheck(coordinator, about) }),
    });
    const card = [
      ...taken.map((part) => row(part, readStart(rows.get(part.id)!.start)!)),
      ...made.map(({ part, start }) => row(part, start)),
    ];
    requireDurableWrite(db);
    const now = clock.now();
    let settled: (() => void)[] = [];
    const isWritten = sessions.addThreads(coordinator, "suggested", card, () => {
      this.#host.room.make(mission, change);
      settled = made.map(({ part, start }) => {
        store.savePart(mission, part);
        store.keepThread(mission, part, now);
        this.#store.suggest(mission, part.id, start, now);
        return this.#host.noteEdit(mission, part.id, "suggested");
      });
      this.#host.save(store.get(mission), true);
    });
    if (!isWritten)
      throw new ActionError(errorCode.sessionBusy, "This chat is being moved. Try again later");
    this.#store.forgetCards(coordinator);
    for (const settle of settled) settle();
    this.#host.changed(mission, card.map(idOf), added);
    return card.map(({ id, title }, index) => ({
      id,
      title,
      state: "suggested",
      ...(index < taken.length && { takenOver: true as const }),
    }));
  }

  #planned(
    mission: string,
    { thread, title, task, start }: SuggestedThread,
  ): { part: SavedPart; start: StoredStart } {
    const { store, parts, isStarting, clock } = this.#host;
    const updatedAt = clock.now();
    const part = { title, detail: task, state: "next", note: "", updatedAt } as const;
    if (thread === undefined) return { part: { id: newId(), ...part }, start };
    const [found] = parts(mission, [thread]);
    if (!found) throw new ActionError(errorCode.notFound, `The project has no thread ${thread}`);
    const { session: _, isAway: __, ...old } = found;
    const row = store.thread(mission, thread);
    if (hasStarted(found))
      throw refusal(errorCode.notAllowed, old, "has started or is resolved. Go on in that thread");
    if (partHasRun(old.state))
      throw refusal(errorCode.notAllowed, old, "has no conversation and cannot be suggested again");
    if (row?.waitsSince != null || isStarting(mission, thread))
      throw refusal(errorCode.notAllowed, old, "is started already, so it stays as it is");
    const kept = readStart(row?.start) ?? {};
    return {
      part: { ...old, ...part, id: thread, note: old.note },
      start: {
        ...chooseAnew(kept, start),
        ...(kept.changed && task === old.detail && { changed: true }),
      },
    };
  }

  /** Refuses what a start would refuse for good. Gives the choices as they are to be kept. */
  async check(
    id: string,
    coordinator: string,
    start: StoredStart,
    thread: string | undefined,
  ): Promise<StoredStart> {
    const mission = this.#host.active(id);
    const conversation = this.#host.sessions.conversation();
    const { agent, model, thinkingLevel, baseBranch, branch } = start;
    checkValues(conversation, coordinator, [
      start.folder,
      agent,
      model,
      thinkingLevel,
      baseBranch,
      branch,
    ]);
    const folder = this.#host.folder(mission, start.folder, thread);
    if (!folder)
      throw new ActionError(errorCode.notFound, "The project has no folder with that id");
    for (const name of [baseBranch, branch])
      if (name !== undefined && !isBranchName(name))
        throw new ActionError(errorCode.invalidBranch, `“${name}” is not a valid branch name`);
    resolveWorktree(this.#host, folder.id, start);
    if (agent !== undefined || model !== undefined || thinkingLevel !== undefined) {
      const worker = this.#host.worker(mission, start);
      conversation.adapter(worker.agent);
      const mode = startMode(conversation, worker.agent, this.#ceiling(coordinator));
      await this.#host.check({ project: folder.id, ...worker, mode }).catch((error: unknown) => {
        if (!(error instanceof MethodError) || error.code !== errorCode.tooManySessions)
          throw error;
      });
    }
    return baseBranch !== undefined || branch !== undefined ? { ...start, worktree: true } : start;
  }

  #ceiling(coordinator: string): PermissionMode {
    return this.#host.sessions.conversation().session(coordinator).mode;
  }

  /** Puts a thread that the coordinator starts into the line, and its line into the chat. */
  enter(id: string, coordinator: string, part: SavedPart, start: StoredStart, isNew: boolean) {
    const { store, sessions, clock, db } = this.#host;
    requireDurableWrite(db);
    const now = clock.now();
    const line = [this.#host.mention(coordinator, { ...part, session: null }, null)];
    let settle = () => {};
    const change = { adds: isNew ? 1 : 0, back: [part.id], named: [part.id] };
    const isWritten = sessions.addThreads(coordinator, "started", line, () => {
      this.#host.room.make(id, change);
      store.savePart(id, part);
      store.keepThread(id, part, now);
      store.reopenThread(id, part.id, now);
      this.#store.setStart(id, part.id, { ...start, fromCoordinator: true }, now);
      this.#store.enter(id, part.id, now);
      settle = this.#host.noteEdit(id, part.id, "suggested");
      this.#host.save(store.get(id), true);
    });
    if (!isWritten)
      throw new ActionError(errorCode.sessionBusy, "This chat is being moved. Try again later");
    settle();
    this.#host.changed(id, [part.id], isNew ? [part.id] : []);
  }

  /** Forgets the message that a thread was to begin with, as its task in the plan is new. */
  forgetMessage(id: string, part: string): void {
    const start = readStart(this.#host.store.thread(id, part)?.start);
    if (start?.message || start?.awayRetry)
      this.#store.setStart(id, part, withoutMessage(start), this.#host.clock.now());
  }

  /** Puts threads into the line, as a person's wish. It never waits for a session. */
  startThreads({
    id,
    threads,
  }: ParsedParams<"missions.startThreads">): Result<"missions.startThreads"> {
    const { store, clock } = this.#host;
    const parts = new Map(this.#host.parts(id, threads).map((part) => [part.id, part]));
    for (const thread of threads)
      if (!parts.has(thread))
        throw new MethodError(errorCode.notFound, "The project has no such thread.");
    const mission = this.#host.active(id);
    const rows = store.threads(id, threads);
    const wanted = threads.flatMap((thread) => {
      const part = parts.get(thread)!;
      const isOpen = !hasStarted(part) && !partHasRun(part.state);
      return isOpen && rows.get(thread)?.waitsSince == null ? part : [];
    });
    if (wanted.length) {
      const now = clock.now();
      const settled = this.#host.durable(() => {
        this.#host.room.make(id, { back: wanted.map(idOf), named: threads });
        const settled = wanted.map((part) => {
          store.keepThread(id, part, now);
          const { fromCoordinator, ...start } = readStart(rows.get(part.id)?.start) ?? {};
          if (fromCoordinator) this.#store.setStart(id, part.id, start, now);
          this.#store.enter(id, part.id, now);
          return this.#host.noteEdit(id, part.id, "started");
        });
        this.#host.save(mission, true);
        return settled;
      });
      for (const settle of settled) settle();
    }
    const states = new Map(
      this.#host.states(id, new Set(threads)).map((one) => [one.id, one.state]),
    );
    if (wanted.length) this.#host.changed(id, wanted.map(idOf));
    return { threads: threads.map((thread) => ({ id: thread, state: states.get(thread)! })) };
  }

  /** Refuses a new thread that the plan has no room for. */
  checkPlan(id: string): void {
    try {
      this.#host.room.check(id, { adds: 1 });
    } catch (error) {
      if (!(error instanceof TooManyThreads)) throw error;
      throw new MethodError(
        errorCode.limitReached,
        "This project has too many open threads. Resolve some of them first.",
      );
    }
  }

  /** Makes a thread as a person's wish and puts it into the line. `alongside` commits with it. */
  startNew(
    id: string,
    { title, task, start }: SuggestedThread,
    alongside: (part: string) => void,
  ): void {
    this.checkPlan(id);
    const { store, clock } = this.#host;
    const mission = this.#host.active(id);
    const now = clock.now();
    const part = {
      id: newId(),
      title,
      detail: task,
      state: "next",
      note: "",
      updatedAt: now,
    } as const;
    const settle = this.#host.durable(() => {
      this.#host.room.make(id, { adds: 1 });
      store.savePart(id, part);
      store.keepThread(id, part, now);
      this.#store.setStart(id, part.id, start, now);
      this.#store.enter(id, part.id, now);
      alongside(part.id);
      this.#host.save(mission, true);
      return this.#host.noteEdit(id, part.id, "started");
    });
    settle();
    this.#host.changed(id, [part.id], [part.id]);
  }

  changeTask({
    id,
    thread,
    task,
    ifUnchanged,
  }: ParsedParams<"missions.changeTask">): Result<"missions.changeTask"> {
    const { store, clock } = this.#host;
    const [found] = this.#host.parts(id, [thread]);
    if (!found) throw new MethodError(errorCode.notFound, "The project has no such thread.");
    const mission = this.#host.active(id);
    const { session: _, isAway: __, ...part } = found;
    const row = store.thread(id, thread);
    const refused = hasStarted(found)
      ? "This thread has started, so its task stays as it is. Write to it instead."
      : row?.waitsSince != null || this.#host.isStarting(id, thread)
        ? "This thread is being started, so its task stays as it is."
        : partHasRun(part.state)
          ? "This thread is resolved, so its task stays as it is."
          : store.dismissed(id, [thread]).has(thread)
            ? "This suggestion was turned down. Bring it back to change its task."
            : undefined;
    if (refused) throw new MethodError(errorCode.notAllowed, refused);
    if (part.detail === task) return {};
    if (ifUnchanged !== undefined && ifUnchanged !== part.detail)
      throw new MethodError(errorCode.conflict, "The task was changed in the meantime.");
    const now = clock.now();
    const settle = this.#host.durable(() => {
      store.savePart(id, { ...part, detail: task, updatedAt: now });
      store.keepThread(id, part, now);
      const start = readStart(row?.start) ?? { planned: true as const };
      this.#store.setStart(id, thread, { ...withoutMessage(start), changed: true }, now);
      this.#host.save(mission, false);
      return this.#host.noteEdit(id, thread, "changed");
    });
    settle();
    this.#host.changed(id, [thread]);
    return {};
  }

  /** Starts as many of the line as there is room for, the one that waits longest first. */
  next(id: string): void {
    if (!this.#begun || this.#closed || this.#resting.has(id)) return;
    const line = this.line(id);
    if (!line.length || !this.#mayStart(id) || !this.#host.coordinator(id)) return;
    for (const part of line) {
      if (this.#host.isStarting(id, part)) continue;
      if (this.#host.freePlaces(id) <= 0) return;
      this.#begin(id, part);
    }
  }

  #mayStart(id: string): boolean {
    try {
      this.#host.active(id);
      return true;
    } catch (error) {
      if (error instanceof MethodError) return false;
      throw error;
    }
  }

  #begin(mission: string, part: string): void {
    const place = this.#host.hold(mission, part);
    const stop = new AbortController();
    const end = Promise.resolve().then(() => this.#start(mission, part, place, stop.signal));
    const start = { mission, stop, end };
    this.#starts.add(start);
    this.#host.background(end.finally(() => this.#starts.delete(start)));
  }

  /** Ends the starts of a project, before it is archived. They stay in the line until then. */
  async stop(id: string): Promise<void> {
    const starts = [...this.#starts].filter(({ mission }) => mission === id);
    for (const { stop } of starts) stop.abort();
    await Promise.allSettled(starts.map(({ end }) => end));
  }

  /** By the same steps as a thread that the coordinator starts. */
  async #start(id: string, key: string, place: Place, signal: AbortSignal): Promise<void> {
    let session: string | undefined;
    let ceiling: PermissionMode | undefined;
    try {
      const mission = this.#host.active(id);
      const coordinator = this.#host.coordinator(id);
      const [part] = this.#host.parts(id, [key]);
      if (!coordinator || !part)
        throw new MethodError(errorCode.sessionBusy, "The project has no coordinator now.");
      const conversation = this.#host.sessions.conversation();
      const start = readStart(this.#host.store.thread(id, key)?.start) ?? {};
      const folder = this.#host.folder(mission, start.folder, key);
      if (!folder)
        throw new MethodError(errorCode.notFound, "Its folder no longer belongs to the project.");
      const worker = this.#host.worker(mission, start);
      conversation.adapter(worker.agent);
      ceiling = this.#ceiling(coordinator);
      const mode = startMode(conversation, worker.agent, ceiling);
      const { worktree, base } = resolveWorktree(this.#host, folder.id, start);
      const title = cutString(conversation.scrub(coordinator, part.title), maxTitleLength);
      const from: SentBy = {
        [sender]: {
          session: coordinator,
          signal,
          ...marksOf(start),
          check: () => void this.#host.active(id),
        },
      };
      const made = await this.#host.start({
        project: folder.id,
        ...worker,
        mode,
        ...(worktree && { worktree: { base, branch: start.branch, hint: title } }),
        ...from,
        [missionLink]: place.link,
      });
      session = made.session.id;
      this.#host.sessions.rename({ session, title });
      from[sender].accepted = () => {
        if (start.wakeMe) this.#host.wake(id, key);
        if (!start.fromCoordinator) this.#host.noteStarted(coordinator, made.session.id);
      };
      const { text = part.detail || part.title, files } = start.message ?? {};
      const takes = takenKinds(conversation.adapter(worker.agent));
      await withPassedFiles(this.#host, from, files, takes, false, (attachments) =>
        this.#host.send({
          session: made.session.id,
          text,
          ...(attachments && { attachments, again: true }),
          ...from,
        }),
      );
    } catch (error) {
      try {
        const isOtherMode = ceiling !== undefined && this.#modeOf(id) !== ceiling;
        await this.#failed(id, key, session, error, isOtherMode);
      } finally {
        place.release(false);
      }
      if (!(error instanceof MethodError)) throw error;
      return;
    }
    this.#wake(id);
    place.release(true);
  }

  #modeOf(id: string): PermissionMode | undefined {
    const coordinator = this.#host.coordinator(id);
    return coordinator === undefined ? undefined : this.#ceiling(coordinator);
  }

  /** After a start that did not come about. Only a real failure takes the thread out of the line. */
  async #failed(
    id: string,
    part: string,
    session: string | undefined,
    error: unknown,
    isOtherMode: boolean,
  ): Promise<void> {
    if (this.#closed) return;
    if (session !== undefined) await this.#undo(session);
    if (this.#closed || isOtherMode || !this.#mayStart(id)) return;
    const code = error instanceof MethodError ? error.code : errorCode.internal;
    if (code === errorCode.projectPaused) return;
    this.#host.log(`Could not start the thread ${part} of the project ${id}: ${code}`);
    if (noRoom.has(code)) return this.#rest(id);
    const problem = this.#host.sessions.hideGiven(problemWords(error));
    try {
      this.#host.durable(() => this.#leave(id, part, problem));
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#rest(id);
    }
  }

  #leave(id: string, key: string, problem: string): void {
    const { store, clock } = this.#host;
    const at = clock.now();
    this.#store.fail(id, key, problem, at);
    const part = store.parts(id).find((one) => one.id === key);
    if (part && readStart(store.thread(id, key)?.start)?.fromCoordinator)
      store.addNews(id, { kind: "failed", session: null, text: couldNotStart(part, problem), at });
  }

  async #undo(session: string): Promise<void> {
    try {
      await this.#host.undo(session);
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#host.log(`Could not take back the session ${session}: ${error.code}`);
    }
  }

  #rest(id: string): void {
    const { clock } = this.#host;
    clock.clearTimeout(this.#resting.get(id));
    this.#resting.set(
      id,
      clock.setTimeout(() => {
        this.#resting.delete(id);
        this.next(id);
      }, roomRetryMs),
    );
  }

  #wake(id: string): void {
    this.#host.clock.clearTimeout(this.#resting.get(id));
    this.#resting.delete(id);
  }
}

const idOf = ({ id }: { id: string }) => id;

const maxProblemLength = 300;

/** Why a thread could not start, in words for a person. */
export function problemWords(error: unknown): string {
  const generic = "Whaleshark could not start it. Try again.";
  if (!(error instanceof MethodError) || error.code === errorCode.internal) return generic;
  if (error.code === errorCode.notAllowed || error.code === errorCode.modeUnavailable)
    return "Its agent has no permission mode that the coordinator allows.";
  const [line = ""] = error.message.trim().split("\n");
  if (!line || /[0-9a-f]{8}-[0-9a-f]{4}-/iu.test(line)) return generic;
  const words = cutString(line, maxProblemLength);
  return /[.!?…]$/u.test(words) ? words : `${words}.`;
}
