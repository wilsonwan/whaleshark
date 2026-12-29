import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  type AgentModel,
  defaultMissionRules,
  defaultMissionSessions,
  errorCode,
  maxThreadMentions,
  maxThreadTitleLength,
  missionIndexFile,
  missionLimits,
  noFolderFeature,
  partHasRun,
  type LinkedPullRequest,
  type Mission,
  type MissionAsk,
  type MissionNews,
  type NamedThreads,
  type ParsedParams,
  permissionModes,
  type PriceRow,
  timelineItemSchema,
  type PermissionMode,
  type Result,
  type SessionEntity,
  type ThreadMention,
  type TimelineItem,
} from "@whaleshark/protocol";
import { takenKinds } from "../adapter.ts";
import type { Directory } from "../directory.ts";
import { osReason } from "../exit.ts";
import type { PullDetails } from "../forge.ts";
import { requireDurableWrite } from "../full-disk.ts";
import { cutString } from "../item-size.ts";
import { isOpen } from "../link-state.ts";
import { MethodError } from "../method-error.ts";
import { isUnseen, noticeLevel, tells, type MissionMoment } from "../notifications/rules.ts";
import { threadsDeletedWithFolder } from "../project-records.ts";
import { inTransaction, type SessionStore } from "../session-store.ts";
import type { Writer } from "../live-session.ts";
import {
  ActionError,
  ListingError,
  SessionLimitError,
  sender,
  type PauseHook,
  type SentBy,
  type Sessions,
} from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import type { LimitSettings } from "../usage/continuations.ts";
import { missionUsageReport } from "../usage/mission-report.ts";
import { activeWatches, saveWatch } from "../watch-state.ts";
import { startMode, withPassedFiles, type StoredFiles } from "../tools/session-tools.ts";
import { filesComing, filesMissed, FirstFiles } from "./first-files.ts";
import { isEnd, longestNewsQuietMs, newsQuietMs, tellable } from "./hold.ts";
import { instructionsVersion, leftThreads, newInstructions } from "./instructions.ts";
import { LeftThreads, type AskedStart } from "./left-threads.ts";
import { hasLeftToSee, saysNothingOfFiles, staysOpen } from "./left-to-see.ts";
import { Members } from "./members.ts";
import { modelLine, type ModelChoice } from "./model-line.ts";
import { allowedNotice, FolderAsks, type ComputerFolders } from "./folder-asks.ts";
import { filesNamed, namedNote, namesIn, threadsNamed, type SentWords } from "./named.ts";
import { folderNamed } from "./named-folder.ts";
import { NewsFiles, type ToldSession } from "./news-files.ts";
import { PlanRoom, TooManyThreads } from "./old-parts.ts";
import { personMessage } from "./person-message.ts";
import { PlainAsks } from "./plain-asks.ts";
import { quietNotice, QuietWeeks } from "./quiet.ts";
import { RuleChanges, type RuleEdit } from "./rule-changes.ts";
import { asStarting, originOf, type Start, type Starts, withStarts } from "./starts.ts";
import { Telling } from "./telling.ts";
import { threadLink } from "./thread-link.ts";
import { canAct, resolver, standing, Threads } from "./threads.ts";
import { Untold, type EditAct, type ThreadAct } from "./untold.ts";
import {
  beforeTheFirstMessage,
  beginning,
  changed,
  firstTurn,
  givenGoal,
  goalFrom,
} from "./opening.ts";
import {
  missionAnswer,
  missionLink,
  missionNews,
  type MissionLink,
  type NewsDelivery,
} from "./link.ts";
import { isSuggested, readStart, type StoredStart } from "./suggestion-store.ts";
import { ScheduledThreads } from "./scheduled.ts";
import { type Place, Suggestions } from "./suggestions.ts";
import { AwayThreads } from "./away-threads.ts";
import { Library, type LibraryOptions } from "./library.ts";
import { fileList, fileNews, type ToldFiles } from "./library-words.ts";
import { maxUnreadMessages, Messages, takesMessages, unreadMessages } from "./messages.ts";
import { Moves } from "./moves.ts";
import { isPaused, Pauses, refusePaused } from "./pause.ts";
import { noCoordinator, Restarts } from "./restart.ts";
import { Silence } from "./silence.ts";
import {
  hasStarted,
  MissionStore,
  newId,
  type Definition,
  type Member,
  type News,
  type NewsKind,
  type StoredMission,
  type StoredPart,
} from "./store.ts";
import {
  beginText,
  changedRules,
  coordinatorBrief,
  foldersOf,
  maxReportLength,
  newsBatch,
  partBrief,
  projectUpdate,
  threadNews,
  uncheckedText,
  type Folder,
  type MarkedPart,
} from "./words.ts";

/** How long a coordinator that has to begin anew waits for others that change the project. */
export const quietMs = 5000;
/** How full the context of a coordinator is when it gets a fresh conversation. */
export const fullContext = 0.7;
/** The phone app knows these two by their exact words and draws them as one quiet line. */
export const resolvedNotice = "The coordinator resolved this thread.";
export const resolvedItselfNotice = "This thread resolved itself.";
const maxShown = 5;
const retryMs = 5 * 60_000;
const longestRetryMs = 60 * 60_000;
export const maxMissions = 100;

type Session = SessionEntity["data"];

const higher = (mode: PermissionMode, ceiling: PermissionMode) =>
  permissionModes.indexOf(mode) > permissionModes.indexOf(ceiling);

/** How many pages of a chat are read to find what was said last. */
const maxPages = 10;

const noNews: MissionNews = { reported: 0, merged: 0, decided: 0 };

interface Told extends Pick<StoredMission, "rules" | "endless"> {
  goal: string | undefined;
  folders: string | undefined;
  library: ToldFiles;
}

interface Options {
  db: DatabaseSync;
  directory: Directory;
  sessions: Sessions;
  items: Pick<SessionStore, "itemKind" | "lastSaidSeq" | "page" | "session">;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  project: (id: string) => Folder | undefined;
  /** A folder that was removed from this server. */
  goneProject: (id: string) => { id: string; name: string; path: string } | undefined;
  folders: ComputerFolders;
  check: (params: ParsedParams<"sessions.start">) => Promise<void>;
  start: (
    params: ParsedParams<"sessions.start"> & { [missionLink]: MissionLink },
  ) => Promise<Result<"sessions.start">>;
  send: (
    params: ParsedParams<"sessions.send"> & {
      [missionNews]?: NewsDelivery;
      [missionAnswer]?: () => void;
    } & Partial<SentBy>,
  ) => Result<"sessions.send"> | Promise<Result<"sessions.send">>;
  notify: (session: string, notice: MissionNotice) => void;
  /** The id of the request that the standing notice about a session is of. */
  standing: (session: string) => string | undefined;
  /** Ends the notice about something that no longer waits for the person. */
  answered: (session: string, request: string) => void;
  /** Ends the notices about the sessions of a mission. */
  quieted: (mission: string) => void;
  library: LibraryOptions;
  newsFiles: Pick<ConstructorParameters<typeof NewsFiles>[0], "files" | "folder">;
  projects: ConstructorParameters<typeof Suggestions>[0]["projects"];
  attachments: StoredFiles;
  undoStart: (session: string) => Promise<void>;
}

export type MissionNotice =
  | { cause: "needs-you"; request: { id: string; kind: string } }
  | { cause: "finished" | "failed"; request: null };

type SavedPart = Omit<StoredPart, "session" | "isAway">;

/**
 * Who changes a thread. `message` stands for a schedule or a session of another thread, and `quiet`
 * for a week in which nothing happened.
 */
type Actor = "person" | "coordinator" | "message" | "thread" | "quiet";

/** What the coordinator wants a new thread to be, beside the part. */
interface Wanted {
  part?: string | undefined;
  title?: string | undefined;
  /** The task, for the plan while the thread waits for room. */
  task: string;
  /** Whether it is to run on another computer. */
  isAway?: boolean;
  choices?: StoredStart;
}

const runs = (state: string | undefined) => state === "working" || state === "needs-you";

const lostConversation = (part: StoredPart) => !hasStarted(part) && partHasRun(part.state);
const deletedConversation =
  "This thread’s conversation was deleted. It cannot receive messages or be started";

const nameForMessage = ({ id, title, state, session, isAway }: StoredPart) =>
  isAway ? { id, title, state, hasStarted: true } : { id, title, state, session };

const refusedEdit = ({ id, title }: StoredPart, code: string, text: string) =>
  new ActionError(code, `“${title}” (part ${id}) ${text}`);

const stillWorks = (part: StoredPart) =>
  refusedEdit(
    part,
    errorCode.sessionBusy,
    "still works. Wait until it ends its turn, or stop it first",
  );

const chosen = ({ agent, model, thinkingLevel }: Mission["coordinator"]) => ({
  agent,
  ...(model !== null && { model }),
  ...(thinkingLevel !== null && { thinkingLevel }),
});

export class Missions {
  readonly library: Library;
  readonly suggestions: Suggestions;
  readonly moves: Moves;
  readonly scheduled: ScheduledThreads;
  /** Called when room may have come free in a project, or it was paused or archived. */
  onRoom?: () => void;
  readonly messages: Messages;
  readonly folderAsks: FolderAsks;
  /** Which coordinators work and give no sign. */
  readonly silence: Silence;
  /** The threads whose sessions run on other computers. */
  readonly away: AwayThreads;
  #options: Options;
  #store: MissionStore;
  #threads: Threads;
  #room: PlanRoom;
  #quiet: QuietWeeks;
  #untold: Untold;
  #telling: Telling;
  #newsFiles: NewsFiles;
  #left: LeftThreads;
  #rules: RuleChanges;
  #plainAsks: PlainAsks;
  #firstFiles: FirstFiles;
  /** Since when each piece of news can be told, by its id. */
  #tellableSince = new Map<string, ReadonlyMap<number, number>>();
  /** The threads that said in their running turn that nothing is left to do. */
  #closing = new Set<string>();
  /** The coordinators whose running turn carries the instructions, with its message. */
  #teaching = new Map<string, string | undefined>();
  /** The goal and rules that were handed to a running turn, until its agent took them. */
  #handed = new WeakMap<Member, Pick<Told, "goal" | "rules" | "endless">>();
  #pauses: Pauses;
  #restarts: Restarts;
  #members = new Members();
  #briefs = new WeakMap<Member, Told>();
  #timers = new Map<string, unknown>();
  #archiving = new Set<string>();
  #busy = new Map<string, Promise<void>>();
  /** The news that the person asked to have told now. */
  #tellingNow = new Map<string, Promise<void>>();
  /** Those whose coordinator is told the news without a wait for an earlier failure. */
  #resumed = new Set<string>();
  #starting = new Map<string, Map<string, Start>>();
  #answering = new Set<string>();
  #failures = new Map<string, number>();
  /** Not before then is a coordinator woken that could not be woken. */
  #retryAt = new Map<string, number>();
  #noticed = new Set<string>();
  /** What waited for the person when each mission was published last. */
  #lastAsks = new Map<string, readonly MissionAsk[]>();
  /** The sessions whose failure the person heard of, or was not to hear of, until they run again. */
  #toldFailures = new Set<string>();
  /** The last text of each coordinator when it came to rest. */
  #said = new Map<string, number>();
  #justReached = new Set<string>();
  /** The parts whose turns are stopped to resolve them, each until that is done. */
  #resolving = new Map<string, Promise<void>>();
  #newsTold = new Set<string>();
  #work = new Set<Promise<void>>();
  #started = false;
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
    this.#store = new MissionStore(options.db);
    this.#firstFiles = new FirstFiles(options.clock);
    this.library = new Library({
      ...options.library,
      db: options.db,
      clock: options.clock,
      log: options.log,
      find: (id) => void this.#store.get(id),
      active: (id) => void this.#openMission(id),
      titles: (id) => this.#store.titles(id),
      publish: (id) => this.#publish(id),
      changed: (id, rows) => {
        if (this.#firstFiles.changed(id, rows)) this.#arm(id);
      },
    });
    this.#untold = new Untold(this.#store);
    this.#telling = new Telling(options.db);
    this.#newsFiles = new NewsFiles({ ...options, ...options.newsFiles });
    this.#left = new LeftThreads(options.db);
    this.#plainAsks = new PlainAsks({
      store: this.#store,
      newest: (session) => this.#newest(session),
      itemKind: (session, item) => options.items.itemKind(session, item),
      clean: (text) => options.sessions.hideGiven(text),
      open: (id, ask) => void this.ask(id, ask),
      close: (id, ask) => void this.closeAsk(id, ask),
      isAnswering: (ask) => this.#answering.has(ask),
      carried: (id) => this.#carriedNews(id),
      log: options.log,
    });
    this.#room = new PlanRoom({
      store: this.#store,
      resting: (id) => this.#threads.resting(id),
      busy: (id) => [...(this.#starting.get(id)?.keys() ?? []), ...this.#resolving.keys()],
      now: () => options.clock.now(),
    });
    this.away = new AwayThreads({
      ...options,
      store: this.#store,
      coordinator: (id) => this.#coordinator(id)?.session,
      isPutAway: (id) => this.#isPutAway(id),
      isStarting: (id, part) => !!this.#starting.get(id)?.has(part),
      tell: (mission, kind, session, text) => this.#tell({ mission, session }, kind, text),
      forgetEnd: (mission, session) => this.#forgetEnd(mission, session),
      reopen: (id, part, by) => this.#reopen(id, part, by),
      saveTask: (id, part, task, choices) => this.suggestions.saveTask(id, part, task, choices),
      started: (id, part) => this.suggestions.started(id, part),
      noteThread: (coordinator, id, part, act) => this.#noteAway(coordinator, id, part, act),
      wake: (id, part) => this.#telling.wake(id, part),
      forgetWake: (id, part) => this.#telling.forget(id, part),
      changed: (id, parts, isWork) =>
        this.#guard(() => {
          if (isWork) this.#touch(id);
          else this.#publishWaiting(id);
          this.#refreshThreads(id, new Set(parts));
          this.#arm(id);
        }),
      hold: (id, part) => {
        this.#checkRoom(id, true);
        return this.#hold(id, part, "coordinator");
      },
      checkActive: (id) => void this.#activeMission(id),
      makeRoom: (id, part, isNew) =>
        this.#room.make(id, { adds: isNew ? 1 : 0, back: [part], named: [part] }),
      background: (work) => this.#background(work),
    });
    this.suggestions = new Suggestions({
      ...options,
      store: this.#store,
      room: this.#room,
      undo: options.undoStart,
      active: (id) => this.#activeMission(id),
      coordinator: (id) => this.#coordinator(id)?.session,
      parts: (id, ids) => this.#parts(id, ids),
      isStarting: (id, part) => !!this.#starting.get(id)?.has(part),
      freePlaces: (id) => this.#freePlaces(id),
      hold: (id, part) => {
        const place = this.#hold(id, part, "line");
        this.#refreshThreads(id, new Set([part]));
        return place;
      },
      folder: (mission, folder, thread) => this.#folder(mission, folder, thread),
      worker: (mission, start) => this.#worker(mission, start),
      mention: (coordinator, part, session) => this.#mention(coordinator, part, session),
      noteEdit: (id, part, act) =>
        act === "suggested"
          ? this.#untold.forget(id, part)
          : this.#noteEdit(id, part, act, "person"),
      save: (mission, isWork) => this.#markChanged(isWork ? atWork(mission) : mission),
      durable: (write) => this.#durable(write),
      changed: (id, parts, added) => {
        this.#publish(id);
        this.#refreshThreads(id, new Set(parts), new Set(added));
        this.#arm(id);
      },
      states: (id, parts) => this.#threads.standing(id, parts),
      noteStarted: (coordinator, session) => this.noteThread(coordinator, session, "started"),
      wake: (id, part) => this.#telling.wake(id, part),
      background: (work) => this.#background(work),
    });
    this.#rules = new RuleChanges({ ...options, store: this.#store });
    this.scheduled = new ScheduledThreads({
      ...options,
      store: this.#store,
      untold: this.#untold,
      coordinates: (session) => {
        const member = this.#members.get(session);
        return member?.part === null ? member.mission : undefined;
      },
      isArchiving: (id) => this.#archiving.has(id),
      room: (id) => this.#freePlaces(id) - this.suggestions.waiting(id),
      folder: (mission, folder) => this.#folder(mission, folder, undefined),
      folders: (mission) => this.#folders(mission),
      newPart: (mission, title) => this.#newPart(mission, title),
      hold: (id, part, joined) => {
        const place = this.#hold(id, part.id, "schedule", part, joined);
        this.#showStart(id, part.id);
        return place;
      },
      worker: (mission) => this.#worker(mission, {}),
      noteStarted: (coordinator, session) => this.noteThread(coordinator, session, "started"),
    });
    this.messages = new Messages({
      db: options.db,
      store: this.#store,
      sessions: options.sessions,
      now: () => options.clock.now(),
      coordinated: (session) => this.coordinated(session),
      coordinator: (id) => this.#coordinator(id)?.session,
      isOpen: ({ id, archivedAt }) => archivedAt === null && !this.#archiving.has(id),
      told: (id) => {
        this.#publishWaiting(id);
        this.#arm(id);
      },
    });
    this.folderAsks = new FolderAsks({
      ...options,
      store: this.#store,
      suggestions: this.suggestions,
      computer: options.folders,
      active: (id) => this.#activeMission(id),
      parts: (id, ids) => this.#parts(id, ids),
      folders: (mission) => this.#folders(mission),
      folder: options.project,
      ask: (id, ask, kept) => this.ask(id, ask, kept),
      noteSent: (coordinator, session) => this.noteThread(coordinator, session, "sent"),
      say: (session, notice) => this.#say([session], notice),
    });
    this.#threads = new Threads({
      suggestions: this.suggestions,
      startsSoon: (id) => [...this.suggestions.line(id), ...(this.#starting.get(id)?.keys() ?? [])],
      starts: (id) => this.#startsOf(id),
      store: this.#store,
      directory: options.directory,
      sessions: options.sessions,
      parts: (id, ids) => this.#listedParts(id, ids),
      busyOutside: (id) => this.#busyOutside(id),
      canCoordinatorAct: (id) => this.#canCoordinatorAct(id),
      away: this.away,
    });
    this.#pauses = new Pauses({
      ...options,
      store: this.#store,
      open: (id) => this.#openMission(id),
      members: (id) => this.#membersOf(id),
      turned: (id) => this.#turned(id),
      changed: (id) => this.#publishWaiting(id),
      away: this.away,
    });
    this.moves = new Moves({
      ...options,
      store: this.#store,
      path: (folder) => options.project(folder)?.path,
      isArchived: ({ id, archivedAt }) => archivedAt !== null || this.#archiving.has(id),
      owner: (session) => this.#owner(session),
      members: (id) => this.#membersOf(id),
      coordinator: (id) => this.#coordinator(id)?.session,
      ceiling: (id) => this.#ceiling(id),
      part: (id, part) => this.#part(id, part),
      states: (id, parts) => this.#threads.states(id, parts),
      room: this.#room,
      isChanging: (id, part) => !!this.#starting.get(id)?.has(part) || this.#resolving.has(part),
      carried: (id) => this.#carriedNews(id),
      isHeld: (session) => this.pauseHook.of(session) !== undefined,
      forget: (id, part, sessions) => {
        this.#telling.forget(id, part);
        this.folderAsks.forget(id, part);
        for (const session of sessions) this.#pauses.removed(session);
        return this.#untold.forget(id, part);
      },
      entered: (member) => this.#entered(member),
      left: (id, session) => {
        this.#forget(session);
        this.#plainAsks.end(id, session);
      },
      save: (mission, isWork) => this.#markChanged(isWork ? atWork(mission) : mission),
      durable: (write) => this.#durable(write),
      changed: (id, parts, added) => {
        this.#publish(id);
        this.#refreshThreads(id, new Set(parts), new Set(added));
        this.#arm(id);
      },
      line: (coordinator, act, thread) =>
        this.#guard(() => {
          const mention = this.#mention(coordinator, thread, thread.session);
          options.sessions.addThreads(coordinator, act, [mention]);
        }),
    });
    this.#quiet = new QuietWeeks({
      ...options,
      store: this.#store,
      threads: this.#threads,
      isBeingArchived: (id) => this.#archiving.has(id),
      isStarting: (id, part) => !!this.#starting.get(id)?.has(part),
      isCutOff: (session) => this.#pauses.isCutOff(session),
      away: this.away,
      resolve: (id, parts) => this.#resolveQuiet(id, parts),
    });
    this.#restarts = new Restarts({
      sessions: options.sessions,
      active: (id) => void this.#activeMission(id),
      coordinator: (id) => this.#coordinator(id)?.session,
      tellsNews: (session) => this.#telling.carried(session).length > 0,
      tellNews: async (id, isOver) => {
        if (this.#store.news(id).length) return this.#tellNow(id, isOver);
        const coordinator = this.#coordinator(id);
        if (coordinator) this.#remember(coordinator, "idle");
      },
      over: (id) => this.#guard(() => this.#restarted(id)),
    });
    this.silence = new Silence({
      clock: options.clock,
      owesSign: (session) => options.sessions.owesSign(session),
      changed: (session) => this.#guard(() => this.#publishWaiting(this.#owner(session)!.mission)),
    });
    for (const member of this.#store.members()) this.#members.set(member.session, member);
    this.#store.sessionsOf = (mission, part) =>
      this.#members.ofPart(mission, part).map(({ session }) => session);
    options.directory.observeSessions({
      log: options.log,
      changed: (previous, current) => {
        this.#guard(() => this.#changed(previous, current));
        this.#guard(() => this.#threadChanged(previous, current));
      },
      removed: (session) => this.#guard(() => this.#removed(session)),
    });
  }

  /** Runs once the sessions are there and those that a restart cut off go on. */
  start(): void {
    const { db, clock, log } = this.#options;
    const halfMade = this.#store.halfMade();
    this.moves.start();
    try {
      inTransaction(db, () => this.#store.tidyThreads(clock.now()));
    } catch (error) {
      log(`Could not tidy up the threads of the projects: ${osReason(error)}`);
    }
    for (const stopping of this.#pauses.start(this.#store.all())) this.#background(stopping);
    for (const member of this.#members.values()) {
      const data = this.#data(member.session);
      if (!data || data.state === member.state) continue;
      if (member.part === null && member.state === "idle" && data.state === "done") continue;
      if (member.part !== null && runs(member.state) && !runs(data.state))
        this.#ended(member, data);
      this.#remember(member, data.state);
    }
    for (const { session, mission, part, state } of this.#members.values()) {
      if (part === null) this.#said.set(session, this.#options.items.lastSaidSeq(session));
      else if (state === "error" && this.#level(mission) === "all") this.#toldFailures.add(session);
    }
    this.#guard(() => this.away.start());
    const missions = this.#store.all().map(({ id }) => id);
    for (const id of missions) {
      const open = this.#store.parts(id).filter(({ state }) => state !== "done");
      const openParts = new Set(open.map((part) => part.id));
      this.#plainAsks.tidy(id, openParts);
      const untold = this.#plainAsks.untold(id);
      for (const ask of this.#store.asks(id)) if (!untold.has(ask.id)) this.#noticed.add(ask.id);
      this.#publish(id);
      this.#arm(id);
    }
    this.#started = true;
    this.#follow(missions);
    this.suggestions.begin(missions, halfMade);
    this.library.start();
    this.#quiet.look();
  }

  /** What stands so from before the server started, or before the mission was back, is no news. */
  #follow(missions: readonly string[]): void {
    for (const session of this.#threads.follow(missions)) this.#toldFailures.add(session);
  }

  #level(mission: string) {
    return noticeLevel(this.#store.get(mission).notify);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#quiet.close();
    this.library.close();
    this.suggestions.close();
    this.silence.close();
    for (const timer of this.#timers.values()) this.#options.clock.clearTimeout(timer);
    this.#timers.clear();
    await Promise.all(this.#work);
  }

  /** The mission that a session belongs to, by itself or by the session it is a subagent of. */
  of(session: string, parent?: string | null): { id: string; part?: string } | undefined {
    const member = this.#members.get(session) ?? (parent ? this.#owner(parent) : undefined);
    return member && { id: member.mission, ...(member.part !== null && { part: member.part }) };
  }

  /** The line about another model for a thread or a coordinator that already has a message. */
  modelLine(
    session: string,
    before: ModelChoice,
    now: ModelChoice,
    offered: AgentModel | undefined,
  ): string | undefined {
    if (!this.#members.has(session) || !this.#store.hasMessage(session)) return undefined;
    return modelLine(before, now, offered);
  }

  #owner(session: string): Member | undefined {
    let id: string | null | undefined = session;
    for (let depth = 0; id && depth <= 8; depth++) {
      const member = this.#members.get(id);
      if (member) return member;
      const data = this.#data(id);
      id = data ? data.parent : this.#options.items.session(id)?.parent;
    }
    return undefined;
  }

  get #conversation() {
    return this.#options.sessions.conversation();
  }

  #data(session: string): Session | undefined {
    return this.#options.directory.get("session", session)?.data;
  }

  #coordinator(mission: string): Member | undefined {
    return this.#members.ofPart(mission, null)[0];
  }

  #membersOf(mission: string): Member[] {
    return this.#members.ofMission(mission);
  }

  #guard(work: () => void): void {
    if (this.#closed) return;
    try {
      work();
    } catch (error) {
      if (error instanceof MethodError) this.#options.log(`A project: ${error.code}`);
      else this.#options.fail(error);
    }
  }

  #background(work: Promise<void>): void {
    const done = work.catch((error: unknown) => {
      if (this.#closed) return;
      if (error instanceof MethodError) this.#options.log(`A project: ${error.code}`);
      else this.#options.fail(error);
    });
    this.#work.add(done);
    void done.finally(() => this.#work.delete(done));
  }

  #remember(member: Member, state: string): void {
    member.state = state;
    this.#store.setMemberState(member.session, state);
  }

  #removed(session: string): void {
    const member = this.#members.get(session);
    if (!member) return;
    this.finishNews(session, false);
    this.#pauses.removed(session);
    this.#forget(session);
    this.#plainAsks.end(member.mission, session);
    this.#telling.forgetFiles(session);
    this.#touch(member.mission);
    if (member.part !== null) this.#arm(member.mission);
    if (member.part === null) {
      this.#refreshFailedThreads(member.mission);
      this.#noticeQuestions(member.mission);
      this.#arm(member.mission);
    } else this.#refreshThreads(member.mission, new Set([member.part]));
  }

  #forget(session: string): void {
    this.#members.delete(session);
    this.#toldFailures.delete(session);
    this.#said.delete(session);
    this.#closing.delete(session);
  }

  /** The session is a thread now. What was so before is no news and makes no notice. */
  #entered(member: Member): void {
    const { session, state } = member;
    this.#members.set(session, member);
    if (state === "error") this.#toldFailures.add(session);
    const request = this.#data(session)?.request;
    if (request) this.#noticed.add(request.id);
  }

  #threadChanged(previous: SessionEntity | undefined, current: SessionEntity): void {
    if (!this.#started) return;
    const owner = this.#owner(current.id);
    if (!owner) return;
    const { mission, part } = owner;
    if (part !== null) {
      if (!previous || !isDeepStrictEqual(standing(previous.data), standing(current.data))) {
        this.#refreshThreads(mission, new Set([part]));
        this.#arm(mission);
      }
    } else if (owner.session === current.id) this.#coordinatorChanged(mission, previous, current);
  }

  #coordinatorChanged(
    mission: string,
    previous: SessionEntity | undefined,
    { id, data }: SessionEntity,
  ): void {
    const before = previous?.data;
    const isDone = !!before && runs(before.state) && data.state === "done";
    let isCalled = false;
    if (this.#newsTold.delete(mission) || canAct(before) !== canAct(data))
      isCalled = this.#refreshFailedThreads(mission);
    if (isDone || (canAct(before) && !canAct(data)))
      isCalled = this.#noticeQuestions(mission) || isCalled;
    if (!before || !runs(before.state) || runs(data.state)) return;
    const said = this.#options.items.lastSaidSeq(id);
    const isNew = said > (this.#said.get(id) ?? 0);
    this.#said.set(id, said);
    if (isDone && data.archivedAt == null)
      this.#noticeCoordinator(
        mission,
        id,
        isNew && !isCalled && isUnseen(before, data, this.#options.clock.now()),
      );
  }

  standingChanged(session: string): void {
    const owner = this.#owner(session);
    if (owner?.part != null)
      this.#guard(() => {
        this.#refreshThreads(owner.mission, new Set([owner.part!]));
        this.#arm(owner.mission);
      });
  }

  /** Whether the person was told of a failure that is left to them. */
  #refreshThreads(
    mission: string,
    parts: ReadonlySet<string>,
    added?: ReadonlySet<string>,
  ): boolean {
    if (!this.#started || this.#archiving.has(mission)) return false;
    const left = this.#threads.refresh(mission, parts, added);
    this.#publishWaiting(mission);
    if (isPaused(this.#store.find(mission))) return false;
    const news = left.filter((session) => !this.#toldFailures.has(session));
    for (const session of news) this.#toldFailures.add(session);
    const notice = { cause: "failed", request: null } as const;
    return (
      news.filter((session) => this.#tellOfThread(session, "thread-failed", notice)).length > 0
    );
  }

  #failedParts(mission: string): Set<string> {
    const failed = this.#membersOf(mission).flatMap(({ session, part }) =>
      part !== null && this.#data(session)?.state === "error" ? part : [],
    );
    failed.push(...this.away.failed(mission));
    const plan = new Set(failed.length ? this.#store.planIds(mission) : []);
    return new Set(failed.filter((part) => plan.has(part)));
  }

  #refreshFailedThreads(mission: string): boolean {
    return this.#refreshThreads(mission, this.#failedParts(mission));
  }

  #changed(previous: SessionEntity | undefined, current: SessionEntity): void {
    const owner = this.#owner(current.id);
    if (!owner) return;
    const { data } = current;
    const { mission } = owner;
    const asked = previous?.data.request;
    if (asked?.id !== data.request?.id) {
      this.#publish(mission);
      if (asked?.kind === "question" && owner.part !== null) this.#withdrawReply(mission);
    }
    if (owner.session !== current.id) return;
    if (previous?.data.mode !== data.mode) this.#modeChanged(owner, data);
    if (owner.part === null) this.silence.follow(current.id, runs(data.state));
    this.#pauses.sessionChanged(mission, current.id, previous?.data);
    if (
      previous?.data.state !== data.state ||
      (previous.data.archivedAt == null) !== (data.archivedAt == null)
    )
      this.#publishWaiting(mission);
    if (data.archivedAt != null) return;
    if (owner.part === null) {
      if (runs(data.state)) this.#resumed.delete(mission);
      if (previous && runs(previous.data.state) && !runs(data.state)) this.#rested(owner, data);
      else if (previous?.data.queue?.count && !data.queue?.count) this.#arm(mission);
      return;
    }
    if (previous) this.#partChanged(owner, previous.data, data);
  }

  /** What the message box of the chat proposes may answer a question that has ended. */
  #withdrawReply(mission: string): void {
    const coordinator = this.#coordinator(mission)?.session;
    if (coordinator !== undefined) this.#options.sessions.withdrawSuggestion(coordinator);
  }

  #partChanged(member: Member, before: Session, data: Session): void {
    if (data.state !== "error") this.#toldFailures.delete(member.session);
    if (this.#archiving.has(member.mission) || this.#store.find(member.mission)?.archivedAt != null)
      return;
    const { session, mission } = member;
    if (
      data.state === "error" &&
      runs(before.state) &&
      this.#level(mission) === "all" &&
      isUnseen(before, data, this.#options.clock.now())
    )
      this.#toldFailures.add(session);
    if (data.request && data.request.id !== before.request?.id) {
      this.#waits(member, data);
      if (!this.#canCoordinatorAct(mission)) this.#noticeQuestions(mission);
    }
    if (before.request && !data.request && runs(data.state)) {
      this.#store.forgetStand(mission, session);
      this.#publishWaiting(mission);
    }
    if (data.queue && data.queue.version !== before.queue?.version) this.#closing.delete(session);
    if (!runs(before.state) && runs(data.state)) {
      this.#forgetEnd(mission, session);
      this.#plainAsks.end(mission, session);
      this.#publishWaiting(mission);
    }
    if (runs(before.state) && !runs(data.state) && !this.#resolving.has(member.part!)) {
      if (this.#closing.delete(session) && data.state === "done") this.#resolveItself(member, data);
      this.#ended(member, data);
    }
    if (data.state !== member.state) this.#remember(member, data.state);
    if (
      runs(before.state) !== runs(data.state) &&
      this.#members.ofPart(mission, member.part).at(-1) !== member
    )
      this.#touch(mission);
  }

  #carriedNews(mission: string): number[] {
    const coordinator = this.#coordinator(mission)?.session;
    return coordinator === undefined ? [] : this.#telling.carried(coordinator);
  }

  #endQuestions(mission: string, part: string): void {
    for (const member of this.#membersOf(mission))
      if (member.part === part) this.#plainAsks.end(mission, member.session);
  }

  /** Whether a thread that ended its turn well does nothing more by itself, and is not resolved. */
  #rests({ mission, part, session }: Member): boolean {
    const { sessions } = this.#options;
    const state = this.#store.parts(mission).find(({ id }) => id === part)?.state;
    if (state === undefined || state === "done") return false;
    return !sessions.sendsQueue(session) && !sessions.hasRunningChildren(session);
  }

  #forgetEnd(mission: string, session: string): void {
    this.#store.forgetEnd(mission, session, this.#carriedNews(mission));
  }

  /** Whether it is archived, or on its way there. */
  #isPutAway(mission: string): boolean {
    return this.#archiving.has(mission) || this.#store.find(mission)?.archivedAt != null;
  }

  /** The thread of a session, here or on another computer. */
  #partOf(session: string): string | null | undefined {
    return this.#members.get(session)?.part ?? this.away.partOf(session);
  }

  #waits(member: Member, { request }: Session): void {
    const asks =
      request!.kind === "question"
        ? "It asks a question. Read it with session_read. If it is not one for the person, answer it with mission_follow_up, or with session_answer when it has choices or several questions."
        : "It needs a permission that only the person gives, and they see it already.";
    this.#tell(member, "waits", asks);
  }

  #ended(member: Member, { state }: Session): void {
    const kind = state === "error" ? "failed" : state === "stopped" ? "stopped" : "done";
    if (kind === "stopped" && this.#pauses.isCutOff(member.session)) {
      this.#store.forgetStand(member.mission, member.session);
      return this.#publishWaiting(member.mission);
    }
    const shown = kind === "stopped" ? "" : this.#shown(member.session);
    const asked =
      kind === "done" && this.#rests(member) ? this.#plainAsks.ask(member, shown) : undefined;
    if (asked !== undefined) return this.#tell(member, "waits", asked);
    this.#tell(
      member,
      kind,
      kind === "stopped"
        ? "Go on with it only if that is right."
        : shown + this.#lastWords(member.session),
    );
  }

  /** What the last turn of a session left: why it failed, or else what its agent wrote last. */
  #lastWords(session: string): string {
    for (const item of this.#newest(session)) {
      if (item.kind === "turn-end" && item.outcome === "failed") return item.error ?? "";
      if (item.kind === "agent") return item.text;
      if (item.kind === "user") return "";
    }
    return "";
  }

  /** The cards with finished work of the last turn, so that the coordinator can point at them. */
  #shown(session: string): string {
    const cards: string[] = [];
    for (const item of this.#newest(session)) {
      if (item.kind === "user") break;
      if (item.kind === "proof") cards.unshift(`It shows “${item.title}” (item ${item.id}).\n`);
    }
    return cards.slice(-maxShown).join("");
  }

  #tell(
    { session, mission }: { session: string | null; mission: string },
    kind: NewsKind,
    text: string,
  ): void {
    const hidden = this.#options.sessions.hideGiven(text);
    const clean = cutString(hidden, maxReportLength);
    if (kind === "told" && clean !== hidden)
      throw new ActionError(
        "invalid_input",
        `Send at most ${maxReportLength} characters to the coordinator.`,
      );
    this.#store.addNews(mission, { kind, session, text: clean, at: this.#options.clock.now() });
    this.#publishWaiting(mission);
    this.#arm(mission);
  }

  cancelReopening(session: string): void {
    const member = this.#members.get(session);
    if (member?.part === null) this.#store.cancelReopening(member.mission);
  }

  finishNews(session: string, done: boolean): void {
    this.moves.finish(session, done);
    const member = this.#members.get(session);
    if (member?.part !== null) return;
    this.#telling.finish(session, member.mission, done);
    this.moves.dropNews(member.mission);
    this.#untold.finish(member.mission, done);
    this.#left.finish(session, done);
    const taughtIn = this.#teaching.get(session);
    if (this.#teaching.delete(session) && done)
      this.#store.save({
        ...this.#store.get(member.mission),
        taught: instructionsVersion,
        taughtIn,
      });
    this.#pauses.briefed(member.mission, done);
    if (done) this.#newsTold.add(member.mission);
  }

  #rested({ session, mission }: Member, data: Session): void {
    if (data.state === "done") this.#failures.delete(mission);
    if (data.state === "error") this.#failures.set(mission, (this.#failures.get(mission) ?? 0) + 1);
    this.#remember(this.#members.get(session)!, data.state);
    this.#arm(mission);
  }

  /**
   * One that a pause cut off is told the news after it, so it acts again, and so does one that the
   * person restarts.
   */
  #canCoordinatorAct(mission: string): boolean {
    const session = this.#coordinator(mission)?.session;
    const data = session && this.#data(session);
    if (!data || isPaused(this.#store.find(mission))) return false;
    if (this.#restarts.runs(mission)) return data.archivedAt == null;
    if (data.state === "stopped") return data.archivedAt == null && this.#pauses.isCutOff(session);
    return canAct(data);
  }

  /** Whether the level of the mission lets the person hear of it. */
  #tellPerson(
    mission: string,
    session: string,
    moment: MissionMoment,
    notice: MissionNotice,
  ): boolean {
    if (!tells(this.#level(mission), moment)) return false;
    this.#options.notify(session, notice);
    return true;
  }

  /** No app shows a notice about a session that the person has read since. */
  #tellOfThread(session: string, moment: MissionMoment, notice: MissionNotice): boolean {
    const data = this.#data(session);
    if (!data?.unread || data.archivedAt != null) return false;
    return this.#tellPerson(this.#members.get(session)!.mission, session, moment, notice);
  }

  /** Tells of the one thing that matters most after a turn of the coordinator that ended well. */
  #noticeCoordinator(id: string, session: string, hasNews: boolean): void {
    const { reached, archivedAt } = this.#store.get(id);
    if (archivedAt !== null || this.#archiving.has(id)) return;
    const open = this.#store.openAsks(id);
    const untold = this.#plainAsks.untold(id);
    const asks = open.filter(
      (ask) => ask.blocks && !this.#noticed.has(ask.id) && !untold.has(ask.id),
    );
    for (const ask of asks) this.#noticed.add(ask.id);
    const isReached = this.#justReached.delete(id) && !!reached;
    const last = asks.at(-1);
    const finished = { cause: "finished", request: null } as const;
    if (last)
      this.#tellPerson(id, session, "ask-blocks", {
        cause: "needs-you",
        request: { id: last.id, kind: "question" },
      });
    else if (isReached) this.#tellPerson(id, session, "goal-reached", finished);
    else if (hasNews && !open.some((ask) => ask.id === this.#options.standing(session)))
      this.#tellPerson(id, session, "message", finished);
  }

  /**
   * A question that the coordinator knows of and left open is one for the person, and so is every
   * one while no coordinator can act. Gives whether the person was told of one.
   */
  #noticeQuestions(mission: string): boolean {
    const stored = this.#store.find(mission);
    if (this.#archiving.has(mission) || stored?.archivedAt !== null || isPaused(stored))
      return false;
    const untold = new Set(
      this.#canCoordinatorAct(mission)
        ? this.#store
            .news(mission)
            .flatMap(({ kind, session }) => (kind === "waits" ? session : []))
        : [],
    );
    let isTold = false;
    for (const { session, part } of this.#membersOf(mission)) {
      const request = this.#data(session)?.request;
      if (part === null || request?.kind !== "question" || untold.has(session)) continue;
      if (this.#noticed.has(request.id)) continue;
      this.#noticed.add(request.id);
      const { id, kind } = request;
      const notice = { cause: "needs-you", request: { id, kind } } as const;
      isTold = this.#tellOfThread(session, "thread-question", notice) || isTold;
    }
    return isTold;
  }

  #modeChanged(member: Member, { mode, archivedAt }: Session): void {
    if (member.part !== null || mode === undefined) return;
    const mission = this.#store.get(member.mission);
    if (mission.mode !== mode)
      this.#store.save({ ...mission, mode: mode as NonNullable<Definition["mode"]> });
    if (archivedAt == null && mission.archivedAt === null)
      this.#background(this.#lowerParts(member.mission));
  }

  /** Brings every session of a part down to the permission mode of the coordinator. */
  async #lowerParts(mission: string): Promise<void> {
    const { sessions } = this.#options;
    for (const { session, part } of this.#membersOf(mission)) {
      const data = this.#data(session);
      const ceiling = this.#ceiling(mission);
      if (part === null || !data || data.archivedAt != null || !ceiling) continue;
      const mode = data.mode as PermissionMode;
      if (!higher(mode, ceiling)) continue;
      try {
        const lower = startMode(this.#conversation, data.agent, ceiling, mode, "schedule");
        await sessions.setMode({ session, mode: lower });
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        this.#options.log(`Stopped the session ${session}: its mode could not be lowered`);
        await sessions.stop({ session });
      }
    }
  }

  #ceiling(mission: string): PermissionMode | undefined {
    const coordinator = this.#coordinator(mission);
    const mode = coordinator && this.#data(coordinator.session)?.mode;
    return (mode as PermissionMode | undefined) ?? this.#store.get(mission).mode;
  }

  removedPart(session: string): boolean {
    const member = this.#owner(session);
    return !!member && member.part !== null && !this.#store.hasPart(member.mission, member.part);
  }

  workerCeiling(session: string): PermissionMode | undefined {
    const member = this.#owner(session);
    if (!member) return undefined;
    if (this.#archiving.has(member.mission))
      throw new ActionError(errorCode.sessionBusy, "The project is being archived");
    this.#activeMission(member.mission);
    if (member.part === null) return undefined;
    if (!this.#store.hasPart(member.mission, member.part))
      throw new ActionError(errorCode.notAllowed, "This part was removed from the plan");
    return this.#ceiling(member.mission);
  }

  /** Refuses a permission mode that a person or an agent wants for a session of a part. */
  checkMode({ session, mode }: { session: string; mode: PermissionMode }): void {
    const member = this.#owner(session);
    const ceiling = member && member.part !== null && this.#ceiling(member.mission);
    if (ceiling && higher(mode, ceiling))
      throw new MethodError(
        errorCode.notAllowed,
        "A session of a project cannot have a higher permission mode than its coordinator. Change the mode of the coordinator first.",
      );
  }

  checkArchive({ session, archived }: { session: string; archived: boolean }): void {
    if (!archived || this.#members.get(session)?.part !== null) return;
    throw new MethodError(
      errorCode.notAllowed,
      "This is the coordinator of a project. Archive the project instead.",
    );
  }

  /**
   * Whether a message became news instead, as one from a session of a part to its coordinator
   * does. It throws when the message would start a session of a part over the limit.
   */
  toldInstead(params: ParsedParams<"sessions.send"> & Partial<SentBy>): boolean {
    const source = params[sender];
    if (!source || source.push) return false;
    const from = this.#owner(source.session);
    const to = this.#members.get(params.session);
    if (!from || !to || from.mission !== to.mission) return false;
    if (to.part === null && from.part !== null) {
      if (params.attachments?.length)
        throw new ActionError("invalid_input", "The coordinator takes no files. Name their paths");
      this.tell(source.session, params.text);
      source.delivery = { delivery: "queued", entry: newId() };
      return true;
    }
    if (to.part !== null && !source.isPersonsWish && !this.#holdsPlace(to)) {
      const { check } = source;
      const part = to.part;
      source.check = () => {
        check?.();
        if (!runs(this.#data(to.session)?.state)) {
          this.#checkPart(to.mission, part);
          this.#checkRoom(to.mission, from.part === null);
        }
      };
      source.check();
    }
    return false;
  }

  /**
   * Writes in the chat that the coordinator started a session for a part, or wrote to one. A
   * session that is not the coordinator, or not of a part in its plan, leaves no line.
   */
  noteThread(
    coordinator: string,
    session: string,
    act: "started" | "sent",
    wakeMe: boolean = false,
  ): void {
    this.#guard(() => {
      const from = this.#members.get(coordinator);
      const to = this.#members.get(session);
      if (from?.part !== null || to?.mission !== from.mission) return;
      if (wakeMe && to.part !== null) this.#telling.wake(to.mission, to.part);
      const part = to.part === null ? undefined : this.#store.part(to.mission, to.part);
      if (!part) return;
      this.#options.sessions.addThreads(coordinator, act, [
        this.#mention(coordinator, part, session),
      ]);
      const { project } = this.#options.sessions.scheduleTarget(session);
      const [home] = act === "started" ? this.folderAsks.ofThread(to.mission, part.id) : [];
      if (home?.isHome && home.id === project) this.#say([session], allowedNotice(home.path));
    });
  }

  /** The same line for a thread on another computer, which the chat finds by its id alone. */
  #noteAway(coordinator: string, id: string, key: string, act: "started" | "sent"): void {
    this.#guard(() => {
      const part = this.#store.parts(id).find((part) => part.id === key);
      if (part && this.#members.get(coordinator)?.mission === id)
        this.#options.sessions.addThreads(coordinator, act, [
          this.#mention(coordinator, part, null),
        ]);
    });
  }

  #mention(
    coordinator: string,
    { id, title }: Pick<StoredPart, "id" | "title">,
    session: string | null,
  ): ThreadMention {
    const shown = this.#options.sessions.scrubCheck(coordinator, title);
    return { id, session, title: cutString(shown, maxThreadTitleLength) };
  }

  /** Refuses what would start a session outside of the project's limit. */
  refuseStart(session: string): void {
    const owner = this.#owner(session);
    if (!owner) return;
    throw new ActionError(
      errorCode.notAllowed,
      owner.part === null
        ? "Start the sessions of your project with mission_start_session"
        : "A session of a project cannot start others. Tell the coordinator what is needed",
    );
  }

  #holdsPlace({ mission, session, part }: Member): boolean {
    return part !== null && this.#starting.get(mission)?.get(part)?.session === session;
  }

  #running(mission: string): number {
    const running = this.#membersOf(mission).filter(
      (member) =>
        member.part !== null &&
        runs(this.#data(member.session)?.state) &&
        !this.#holdsPlace(member),
    );
    return running.length + this.away.running(mission) + (this.#starting.get(mission)?.size ?? 0);
  }

  #freePlaces(mission: string): number {
    return this.#store.get(mission).maxSessions - this.#running(mission);
  }

  #openMission(id: string): StoredMission {
    const mission = this.#store.get(id);
    if (mission.archivedAt !== null || this.#archiving.has(id))
      throw new ActionError(errorCode.sessionArchived, "The project is archived");
    return mission;
  }

  #activeMission(id: string): StoredMission {
    const mission = this.#openMission(id);
    refusePaused(mission);
    return mission;
  }

  /** What a pause means for the sessions of a project. */
  readonly pauseHook: PauseHook = {
    of: (session) => {
      const owner = this.#owner(session);
      if (!owner) return undefined;
      if (isPaused(this.#store.find(owner.mission))) return "paused";
      return this.#pauses.isCutOff(session) ? "cut-off" : undefined;
    },
    refuse: (session) => {
      const owner = this.#owner(session);
      if (owner) refusePaused(this.#store.find(owner.mission));
    },
  };

  async pause(params: ParsedParams<"missions.pause">): Promise<Result<"missions.pause">> {
    const wasPaused = isPaused(this.#store.find(params.id));
    await this.#pauses.set(params);
    if (params.paused && wasPaused) this.away.halt(params.id, true);
    if (!params.paused) this.#tellThreads(params.id);
    return { mission: this.#read(params.id) };
  }

  #turned(id: string): void {
    if (isPaused(this.#store.find(id))) this.away.halt(id, true);
    else {
      this.away.resumed(id);
      this.#retryAt.delete(id);
      this.#resumed.add(id);
    }
    this.#publish(id);
    this.#refreshThreads(id, new Set(this.#store.parts(id).map((part) => part.id)));
    this.#arm(id);
  }

  async goOn(params: ParsedParams<"missions.goOn">): Promise<Result<"missions.goOn">> {
    await this.#pauses.goOn(params);
    return {};
  }

  async tellNews({ id }: ParsedParams<"missions.tellNews">): Promise<Result<"missions.tellNews">> {
    this.#activeMission(id);
    requireDurableWrite(this.#options.db);
    const telling =
      this.#tellingNow.get(id) ?? this.#tellNow(id).finally(() => this.#tellingNow.delete(id));
    this.#tellingNow.set(id, telling);
    await telling;
    return {};
  }

  async #tellNow(id: string, restartOver?: () => boolean): Promise<void> {
    await this.#busy.get(id);
    if (restartOver?.()) return;
    const waking = this.#wake(id, true, restartOver);
    this.#busy.set(
      id,
      waking.catch(() => {}),
    );
    this.#arm(id);
    try {
      await waking;
      this.#retryAt.delete(id);
    } finally {
      this.#busy.delete(id);
      if (!this.#closed) this.#arm(id);
    }
  }

  async restartCoordinator({
    id,
  }: ParsedParams<"missions.restartCoordinator">): Promise<Result<"missions.restartCoordinator">> {
    await this.#restarts.restart(id);
    return {};
  }

  /** What was left to the person while a restart ran is only theirs if the coordinator still rests. */
  #restarted(id: string): void {
    if (!this.#canCoordinatorAct(id)) {
      this.#refreshFailedThreads(id);
      this.#noticeQuestions(id);
    }
    this.#publishWaiting(id);
    this.#arm(id);
  }

  /** The settings that say what a session does when it reaches a usage limit. */
  limitSettings(session: string, settings: LimitSettings): LimitSettings {
    const member = this.#members.get(session);
    const mission = member && this.#store.find(member.mission);
    if (!mission) return settings;
    const continueAfterLimit = !isPaused(mission) && (mission.continueAfterLimit ?? true);
    return { ...settings, continueAfterLimit };
  }

  checkWorkerStart(session: string): void {
    const member = this.#members.get(session);
    if (!member || member.part === null || this.#holdsPlace(member)) return;
    this.#checkPart(member.mission, member.part, session);
  }

  /** The parts of the plan, or those with these ids, also when they left it. */
  #parts(id: string, ids?: Iterable<string>): StoredPart[] {
    const parts = ids ? this.#store.partsOf(id, ids) : this.#store.parts(id);
    return parts.map((part) => {
      const running = this.#members
        .ofPart(id, part.id)
        .findLast(({ session }) => runs(this.#data(session)?.state));
      return { ...part, session: running?.session ?? part.session };
    });
  }

  #part(id: string, part: string): StoredPart | undefined {
    return this.#parts(id, [part])[0];
  }

  #conversationGone(id: string, part: StoredPart): boolean {
    return lostConversation(part) && !this.#starting.get(id)?.has(part.id);
  }

  #listedParts(id: string, ids?: Iterable<string>): StoredPart[] {
    const parts = this.#parts(id, ids);
    const gone = parts.filter((part) => this.#conversationGone(id, part));
    if (!gone.length) return parts;
    const deleted = threadsDeletedWithFolder(
      this.#options.db,
      id,
      gone.map((part) => part.id),
    );
    for (const part of gone) if (deleted.has(part.id)) part.deletedWithFolder = true;
    return parts;
  }

  /** The parts that left the plan and work all the same, as after a message for which it was full. */
  #busyOutside(id: string): string[] {
    const { old } = this.#store;
    if (!old.count(id).all) return [];
    const busy = this.#conversation.active().flatMap(({ id: session, data }) => {
      const owner = runs(data.state) || data.queue?.count ? this.#owner(session) : undefined;
      return owner?.mission === id && owner.part !== null ? owner.part : [];
    });
    return [...new Set(busy)].filter((part) => old.has(id, part));
  }

  /** What was kept for a start by the coordinator. Refused like that start. */
  keptStart(coordinator: string, part: string, isAway: boolean) {
    const mission = this.coordinated(coordinator);
    this.#partToStart(mission, { part, task: "", isAway });
    return this.suggestions.kept(mission.id, part, isAway);
  }

  /** The parts, with what the person did to them beside the chat. */
  #markedParts(id: string, only?: ReadonlySet<string>): MarkedPart[] {
    const parts = this.#parts(id, only);
    const ids = new Set(parts.map((part) => part.id));
    const states = this.#threads.states(id, ids);
    const rows = this.#store.threads(id, ids);
    const dismissed = this.#store.dismissed(id, ids);
    const away = this.away.standing(id);
    return parts.map((part) => {
      const by = part.state === "done" ? resolver(rows.get(part.id)) : undefined;
      return {
        ...part,
        state: !dismissed.has(part.id) && this.#conversationGone(id, part) ? "done" : part.state,
        ...(away.has(part.id) && {
          on: { computer: away.get(part.id)!.on.name, session: away.get(part.id)!.id },
        }),
        thread: states.get(part.id),
        ...(rows.get(part.id)?.origin === "moved" && { isMovedIn: true }),
        ...((by === "person" || by === "quiet") && { resolvedBy: by }),
        ...(dismissed.has(part.id)
          ? { turnedDownAt: dismissed.get(part.id) }
          : states.get(part.id) === "suggested" &&
            isSuggested(rows.get(part.id)) && { isSuggestion: true }),
      };
    });
  }

  /** The threads that left the plan, the one at rest last first. */
  earlierParts(id: string): MarkedPart[] {
    const ids = this.#store.old.ids(id);
    const parts = new Map(this.#markedParts(id, new Set(ids)).map((part) => [part.id, part]));
    return ids.flatMap((part) => parts.get(part) ?? []);
  }

  hasPart(id: string, part: string): boolean {
    return this.#store.hasPart(id, part);
  }

  #checkPart(id: string, part: string, starting?: string): void {
    if (
      this.#starting.get(id)?.has(part) ||
      this.#members
        .ofPart(id, part)
        .some(({ session }) => session !== starting && runs(this.#data(session)?.state)) ||
      this.away.works(id, part)
    )
      throw new ActionError(
        errorCode.sessionBusy,
        "A session works on this part already. Write to it with mission_follow_up",
      );
  }

  #hasRoom(id: string): boolean {
    this.#activeMission(id);
    return this.#freePlaces(id) > this.suggestions.waiting(id);
  }

  #checkRoom(id: string, isForCoordinator: boolean): void {
    if (this.#hasRoom(id)) return;
    const { maxSessions } = this.#store.get(id);
    if (isForCoordinator) this.#telling.refuse(id);
    throw new SessionLimitError(
      errorCode.limitReached,
      this.#freePlaces(id) > 0
        ? "Other threads wait for room, and those come first. You are woken when one ends"
        : `${maxSessions} sessions of this project run already, the most that the person set. You are woken when one ends`,
    );
  }

  /** The mission that an agent coordinates. Its subagents do not count as the coordinator. */
  coordinated(session: string): StoredMission {
    const member = this.#members.get(session);
    if (member?.part !== null)
      throw new ActionError(
        errorCode.notAllowed,
        "Only the coordinator of a project can use this tool",
      );
    return this.#store.get(member.mission);
  }

  /** The session of a mission that an agent works in, or is a subagent of. */
  memberOf(session: string): Pick<Member, "mission" | "part" | "session"> {
    const owner = this.#owner(session);
    if (!owner)
      throw new ActionError(errorCode.notAllowed, "This session does not belong to a project");
    return owner;
  }

  /** Whether a session of one project looks at a session of another. */
  isElsewhere(caller: string, session: string): boolean {
    const own = this.#owner(caller)?.mission;
    const other = own === undefined ? undefined : this.#owner(session)?.mission;
    return other !== undefined && other !== own;
  }

  /** The mission that an agent works in. */
  around(session: string) {
    const owner = this.memberOf(session);
    const mission = this.#store.get(owner.mission);
    return {
      mission,
      coordinates: owner.part === null,
      running: this.#running(mission.id),
      folders: this.#folders(mission),
      parts: this.#markedParts(mission.id),
      earlier: this.#store.old.count(mission.id).all,
      asks: this.#store.openAsks(mission.id),
      decisions: this.#store.decisions(mission.id),
      files: this.#store.files(mission.id),
    };
  }

  file(mission: string, name: string) {
    const file = this.#store.file(mission, name);
    if (!file) throw new MethodError(errorCode.notFound, "The memory has no such file.");
    return file;
  }

  tell(session: string, text: string): void {
    const member = this.#owner(session);
    if (!member || member.part === null)
      throw new ActionError(
        errorCode.notAllowed,
        "Only a session of a part can write to the coordinator this way",
      );
    if (unreadMessages(this.#store.news(member.mission)) >= maxUnreadMessages)
      throw new SessionLimitError(
        errorCode.limitReached,
        `The coordinator has ${maxUnreadMessages} messages that it did not read yet`,
      );
    this.#tell(member, "told", text);
  }

  #newPart(mission: StoredMission, title: string): SavedPart {
    this.#room.check(mission.id, { adds: 1 });
    const updatedAt = this.#options.clock.now();
    return { id: newId(), title, detail: "", state: "next", note: "", updatedAt };
  }

  /** The part that a new session is for, which a title makes. Refused before anything is made. */
  #partToStart(mission: StoredMission, { part: id, title, isAway }: Wanted) {
    if (title !== undefined) return this.#newPart(mission, title);
    const part = id === undefined ? undefined : this.#store.part(mission.id, id);
    if (!part) throw new ActionError(errorCode.notFound, "The project has no part with that id");
    if (this.#store.dismissed(mission.id, [part.id]).has(part.id))
      throw new ActionError(
        errorCode.notAllowed,
        "The person turned this suggestion down. If they ask for it after all, bring it back with mission_resolve and resolved false",
      );
    const row = this.#store.thread(mission.id, part.id);
    if (row?.waitsSince != null)
      throw new ActionError(
        errorCode.notAllowed,
        "This thread is started already. It begins when there is room",
      );
    if (isAway && lostConversation(part))
      throw new ActionError(errorCode.notAllowed, `${deletedConversation}. Give a new title`);
    if (part.isAway || (isAway && part.session !== null))
      throw new ActionError(
        errorCode.notAllowed,
        "This part had a session already, and a thread stays on its computer. Go on in it with mission_follow_up, or give a new title",
      );
    this.#checkPart(mission.id, part.id);
    this.#room.check(mission.id, { back: [part.id] });
    const kept = isAway ? readStart(row?.start) : undefined;
    const preview = kept?.planned && !kept.fromCoordinator && kept.message?.text;
    if (preview && part.detail === cutString(preview, missionLimits.detail))
      return { ...part, detail: "" };
    return part;
  }

  /**
   * The folder with that id, or the one that the thread gets without a choice. A folder outside of
   * the project is found only for the thread that the person gave it to.
   */
  #folder(
    mission: StoredMission,
    folder: string | undefined,
    thread: string | undefined,
  ): Folder | undefined {
    if (folder !== undefined)
      return this.#foldersFor(mission, thread).find(({ id }) => id === folder);
    const folders = this.#folders(mission);
    const own = thread === undefined ? [] : this.folderAsks.ofThread(mission.id, thread);
    return (
      own.find(({ isHome }) => isHome) ??
      folders.find(({ withoutFolder }) => !withoutFolder) ??
      folders[0]
    );
  }

  /** The folders of the project, and those that the person gave only this thread. */
  #foldersFor(mission: StoredMission, thread: string | undefined): Folder[] {
    const folders = this.#folders(mission);
    const own = thread === undefined ? [] : this.folderAsks.ofThread(mission.id, thread);
    return [...folders, ...own.filter(({ id }) => !folders.some((one) => one.id === id))];
  }

  /** The id of the folder that an agent names in its own way, for the thread that it names. */
  folderNamed(id: string, given: string | undefined, thread?: string): string | undefined {
    return given === undefined
      ? undefined
      : folderNamed(this.#foldersFor(this.#store.get(id), thread), given);
  }

  /** The project's choice for threads, or what is wanted in its place. */
  #worker({ worker }: StoredMission, { agent, model, thinkingLevel }: StoredStart) {
    const kept =
      agent !== undefined
        ? { agent }
        : model !== undefined
          ? { agent: worker.agent }
          : chosen(worker);
    return {
      ...kept,
      ...(model !== undefined && { model }),
      ...(thinkingLevel !== undefined && { thinkingLevel }),
    };
  }

  /** Holds a place under the limit for a session of a part, until it runs or did not start. */
  reserve(session: string, wanted: Wanted) {
    const mission = this.coordinated(session);
    const { task, choices = {} } = wanted;
    const isNew = wanted.title !== undefined;
    const part = this.#partToStart(mission, wanted);
    const at = this.#folder(mission, choices.folder, wanted.part);
    if (!at) throw new ActionError(errorCode.notFound, "The project has no folder with that id");
    try {
      this.#checkRoom(mission.id, true);
    } catch (error) {
      if (!wanted.isAway || !(error instanceof SessionLimitError)) throw error;
      this.suggestions.plan(mission, part, task, choices, isNew);
      throw new SessionLimitError(
        errorCode.limitReached,
        `${error.message}. The task is kept in the plan as part ${part.id}. When you are woken, start it with this id as part and the same computer, and not with a title`,
      );
    }
    const worker = this.#worker(mission, choices);
    const place = this.#hold(mission.id, part.id, "coordinator", isNew ? part : undefined);
    if (!wanted.isAway) this.#showStart(mission.id, part.id);
    return { mission: mission.id, isNew, part, folder: at.id, worker, task, choices, ...place };
  }

  #startsOf(mission: string): Starts {
    return this.#starting.get(mission) ?? new Map<string, Start>();
  }

  /** Shows the apps that a thread is being started, or not any more. The start goes on without it. */
  #showStart(mission: string, part: string): void {
    for (const show of [
      () => void this.#refreshThreads(mission, new Set([part])),
      () => this.#touch(mission),
    ])
      try {
        show();
      } catch (error) {
        this.#options.log(`Could not show the start of the thread ${part}: ${osReason(error)}`);
      }
  }

  /** Whether a thread is in the line, also while its session is being made. */
  isInLine(session: string, part: string): boolean {
    const { id } = this.coordinated(session);
    return this.#store.hasPart(id, part) && this.#store.thread(id, part)?.waitsSince != null;
  }

  /** Whether a start has to wait in line. A part that had a session cannot, so it is refused. */
  mustWait(session: string, part: string | undefined): boolean {
    const { id } = this.coordinated(session);
    const known = part === undefined ? undefined : this.#part(id, part);
    const hadSession = known && (hasStarted(known) || partHasRun(known.state));
    return !hadSession && !this.#hasRoom(id);
  }

  /** Puts a thread at the end of the line and gives its id. Refuses what could never start. */
  async putInLine(session: string, wanted: Wanted, start: StoredStart, signal: AbortSignal) {
    const mission = this.coordinated(session);
    const find = () => this.#partToStart(this.#activeMission(mission.id), wanted);
    find();
    this.#conversation.checkMessage(session, { session });
    const checked = await this.suggestions.check(mission.id, session, start, wanted.part);
    const takes = takenKinds(this.#conversation.adapter(this.#worker(mission, checked).agent));
    const from: SentBy = { [sender]: { session, signal } };
    await withPassedFiles(this.#options, from, start.message?.files, takes, false, () => {});
    if (wanted.part !== undefined && this.isInLine(session, wanted.part)) return wanted.part;
    const part = find();
    const detail = part.detail || cutString(wanted.task, missionLimits.detail);
    const state = part.state === "done" ? "next" : part.state;
    const isNew = wanted.title !== undefined;
    this.suggestions.enter(mission.id, session, { ...part, detail, state }, checked, isNew);
    return part.id;
  }

  /**
   * Takes a place under the limit for a part. `added` is one that is not in the plan yet, and
   * `joined` runs in the transaction that makes its session.
   */
  #hold(
    mission: string,
    part: string,
    by: Start["by"],
    added?: SavedPart,
    joined?: () => void,
  ): Place {
    const places = this.#starting.get(mission) ?? new Map<string, Start>();
    const start: Start = { at: this.#options.clock.now(), by, added };
    this.#starting.set(mission, places.set(part, start));
    return {
      link: {
        created: (id: string) => {
          this.#room.make(mission, { adds: added ? 1 : 0, back: [part], named: [part] });
          if (added) {
            this.#savePart(mission, undefined, added, "coordinator");
            this.#store.keepThread(mission, added, start.at, originOf(start));
          }
          this.#join(id, mission, part);
          joined?.();
          start.session = id;
        },
      },
      release: (started: boolean) => {
        const { session } = start;
        places.delete(part);
        const isThere = !added || this.#store.hasPart(mission, part);
        if (session !== undefined && this.#members.has(session))
          this.suggestions.started(mission, part);
        if (started)
          this.changeParts(mission, (parts) => {
            const now = parts.get(part);
            if (now)
              parts.set(part, { ...now, state: "working", updatedAt: this.#options.clock.now() });
          });
        else if (isThere) this.#touch(mission);
        if (isThere) this.#refreshThreads(mission, new Set([part]), new Set([part]));
        else this.#showStart(mission, part);
        this.#arm(mission);
      },
    };
  }

  /** A part without a fresh task must still be able to receive the person's words or start. */
  checkMayStart(session: string, partWithoutTask?: string): void {
    const { id, opening } = this.coordinated(session);
    if (
      opening !== undefined &&
      this.#membersOf(id).every(({ part }) => part === null || this.moves.isMovedIn(id, part)) &&
      !this.#store.hasPersonWritten(session)
    )
      throw new ActionError(errorCode.notAllowed, beforeTheFirstMessage);
    const part = partWithoutTask === undefined ? undefined : this.#part(id, partWithoutTask);
    if (part && lostConversation(part))
      throw new ActionError(errorCode.notAllowed, deletedConversation);
  }

  /** The threads that a changed message had started, while the coordinator has to go on in them. */
  goOnFirst(session: string, asked: AskedStart): StoredPart[] {
    const { id } = this.coordinated(session);
    return this.#left.goOnFirst(session, asked, (ids) =>
      this.#store.partsOf(id, ids).filter((part) => !lostConversation(part)),
    );
  }

  /** The session that a thread shows, for a message of the coordinator. */
  threadSession(coordinator: string, thread: string): string {
    const mission = this.coordinated(coordinator);
    const part = this.#part(mission.id, thread);
    if (!part) throw new ActionError(errorCode.notFound, "The project has no thread with that id");
    if (!hasStarted(part)) {
      if (lostConversation(part)) throw new ActionError(errorCode.notAllowed, deletedConversation);
      const row = this.#store.thread(mission.id, part.id);
      throw new ActionError(
        errorCode.notAllowed,
        row?.waitsSince != null
          ? "This thread waits in line, and it begins when there is room. Write to it then"
          : isSuggested(row)
            ? "This is a suggestion that waits for the person. mission_suggest with its id changes it"
            : "This thread never started. Start it with mission_start_session and its id as part",
      );
    }
    return part.session!;
  }

  /**
   * What the person wrote to the coordinator last, or the last that begins with some words, and the
   * threads that it names and that were not dropped.
   */
  personMessage(coordinator: string, begins: string | undefined) {
    const { id } = this.coordinated(coordinator);
    const message = personMessage(this.#options.db, coordinator, begins);
    const named = new Set(message.names.map(({ id }) => id));
    return {
      ...message,
      threads: this.#store.partsOf(id, named).map(nameForMessage),
    };
  }

  /** What a thread is called in the project that a session belongs to. */
  threadTitle(session: string, thread: string): string | undefined {
    const owner = this.#owner(session);
    return owner && this.#store.parts(owner.mission).find(({ id }) => id === thread)?.title;
  }

  /** The threads that a message of the person names, when it is written in the chat of a project. */
  names(session: string, text: string): NamedThreads | undefined {
    const member = this.#members.get(session);
    if (member?.part !== null || !text.includes("@")) return undefined;
    return namesIn(text, this.#nameable(member.mission));
  }

  /** Everything that a name in the chat can mean. */
  #nameable(id: string) {
    const old = this.#store.old.titles(id).map((part) => ({ ...part, isOld: true }));
    return [...this.#store.parts(id), ...old];
  }

  /** What an agent has to know of the names in a message of the person before it reads it. */
  aside(session: string, message: SentWords): string | undefined {
    const member = this.#members.get(session);
    if (!member || !message.text.includes("@") || !this.#store.find(member.mission))
      return undefined;
    const { mission, part } = member;
    if ((part === null) === !!message.forwarded) return undefined;
    const paths = this.library.files(mission).map(({ path }) => path);
    const aside =
      part === null
        ? namedNote(message, this.#knownThreads(mission, message), paths)
        : filesNamed(message.text, paths);
    return aside && this.#options.sessions.hideGiven(aside);
  }

  /** The threads of the plan, and of the others those that a message can mean. */
  #knownThreads(id: string, { text, names = [] }: SentWords) {
    const inText = text.includes("@") ? threadsNamed(text, this.#nameable(id)) : [];
    const meant = [...names, ...inText.flatMap(({ threads }) => threads)];
    const plan = new Set(this.#store.planIds(id));
    const ids = new Set([...plan, ...meant.map((thread) => thread.id)]);
    const states = this.#threads.states(id, ids);
    return this.#parts(id, ids).map((part) => ({
      ...nameForMessage(part),
      state: states.get(part.id) ?? "",
      isOld: !plan.has(part.id),
    }));
  }

  /** Whether each thread is told as soon as it is done. It holds for ends that wait too. */
  setReports(id: string, each: boolean): void {
    const { reports: _, ...mission } = this.#activeMission(id);
    this.#durable(() => this.#store.save({ ...mission, ...(each && { reports: "each" }) }));
    this.#arm(id);
  }

  /** A thread says that nothing is left to do. With nothing to look at, this turn resolves it. */
  closeThread(session: string, changedFiles: boolean | undefined) {
    const member = this.#members.get(session);
    if (!member || member.part === null)
      throw new ActionError(errorCode.notAllowed, "Only the session of a thread can use this tool");
    this.#activeMission(member.mission);
    if (!this.#store.hasPart(member.mission, member.part))
      throw new ActionError(errorCode.notAllowed, "This thread was removed from the plan");
    if (this.#hasOpenPull(member))
      throw new ActionError(
        errorCode.notAllowed,
        "The thread has an open pull request, so it stays open until that is merged or closed",
      );
    if (this.#hasOpenAsk(member))
      throw new ActionError(
        errorCode.notAllowed,
        "Something in this thread still waits for the person, so it stays open until they have seen or answered it",
      );
    const leaves = changedFiles || this.#hasLeftToSee(session);
    if (changedFiles === undefined || leaves) {
      this.#closing.delete(session);
      return { resolves: false, note: leaves ? staysOpen : saysNothingOfFiles };
    }
    this.#closing.add(session);
    return { resolves: "when this turn ends" };
  }

  #hasLeftToSee(session: string): boolean {
    const { db, sessions, project } = this.#options;
    const record = sessions.scheduleTarget(session);
    const folder = record.worktree?.sessionFolder ?? project(record.project)?.path ?? "";
    return hasLeftToSee(db, session, folder);
  }

  #hasOpenPull({ mission, part }: Member): boolean {
    return (
      part !== null &&
      this.#store.partSessions(mission, [part]).some((one) => one.hasOpenPullRequest)
    );
  }

  #hasOpenAsk({ mission, part }: Member): boolean {
    return this.#store.openAsks(mission).some((ask) => this.#threadOf(ask) === part);
  }

  /** The thread that an ask is about. */
  #threadOf({ part, session }: MissionAsk): string | null {
    return part ?? (session === null ? null : (this.#members.get(session)?.part ?? null));
  }

  #resolveItself(member: Member, { background }: Session): void {
    const { mission, session } = member;
    const part = this.#part(mission, member.part!);
    if (!part || part.state === "done" || this.#store.get(mission).archivedAt !== null) return;
    if (background?.some(({ end }) => !end)) return;
    if (this.#hasOpenPull(member) || this.#hasOpenAsk(member)) return;
    if (this.#hasLeftToSee(session)) return;
    if (this.#threads.working(mission, part.id).length) return;
    this.#editThreads(mission, new Set([part.id]), ["resolved"], "thread");
    this.#say([session], resolvedItselfNotice);
  }

  #join(session: string, mission: string, part: string | null): void {
    this.#activeMission(mission);
    const member = { session, mission, part, state: "idle" };
    this.#store.addMember(member);
    if (part !== null) this.#store.restoreThread(mission, part, this.#options.clock.now());
    this.#members.set(session, member);
  }

  /**
   * The one way into and out of `done`. Runs in the caller's transaction, and what it returns is for
   * after its commit.
   */
  #savePart(
    id: string,
    before: StoredPart | undefined,
    part: SavedPart,
    by: Actor,
  ): (() => void) | undefined {
    this.#store.savePart(id, part);
    const wasDone = before?.state === "done";
    const isDone = part.state === "done";
    if (!wasDone && !isDone) return undefined;
    const now = this.#options.clock.now();
    this.#store.keepThread(id, before ?? part, now);
    if (wasDone && isDone) {
      if (this.#store.thread(id, part.id)?.resolvedAt === null)
        this.#store.resolveThread(
          id,
          part.id,
          hasStarted(before) ? "coordinator" : null,
          before.updatedAt,
          now,
        );
      return undefined;
    }
    if (isDone) this.#store.resolveThread(id, part.id, by, now, now);
    else this.#store.reopenThread(id, part.id, now);
    const settle = this.#noteEdit(id, part.id, isDone ? "resolved" : "reopened", by);
    return () => {
      settle();
      if (isDone) this.#endQuestions(id, part.id);
    };
  }

  #noteEdit(id: string, part: string, act: ThreadAct, by: Actor): () => void {
    return by === "coordinator" || by === "thread"
      ? this.#untold.forget(id, part)
      : this.#untold.add(id, part, { act, by, at: this.#options.clock.now() });
  }

  #editThread(id: string, part: StoredPart, act: EditAct, by: Actor): (() => void) | undefined {
    const now = this.#options.clock.now();
    switch (act) {
      case "resolved":
        return this.#savePart(id, part, { ...part, state: "done", updatedAt: now }, by);
      case "reopened": {
        const state = hasStarted(part) ? "working" : "next";
        return this.#savePart(id, part, { ...part, state, updatedAt: now }, by);
      }
      case "dismissed":
        this.#store.keepThread(id, part, now);
        this.#store.dismissThread(id, part.id, now);
        return this.#noteEdit(id, part.id, act, by);
      case "restored":
        this.#store.restoreThread(id, part.id, now);
        if (part.state === "working" || part.state === "checking")
          this.#store.savePart(id, { ...part, state: "next", updatedAt: now });
        return this.#noteEdit(id, part.id, act, by);
    }
  }

  /**
   * All of them change, or none. A turn that keeps a thread from being resolved only because it
   * waits for the answer to a question is stopped first.
   */
  async #changeThreads(
    id: string,
    threads: ReadonlySet<string>,
    acts: readonly EditAct[],
    by: "person" | "coordinator",
  ): Promise<void> {
    const earlier = [...threads].flatMap((key) => this.#resolving.get(key) ?? []);
    if (earlier.length && acts.includes("resolved")) await Promise.all(earlier);
    const asking = this.#edits(id, threads, acts).filter(({ asks }) => asks.length);
    if (!asking.length) return this.#editThreads(id, threads, acts, by);
    requireDurableWrite(this.#options.db);
    const sessions = asking.flatMap(({ asks }) => asks);
    let resolve = () => {};
    const done = new Promise<void>((settled) => (resolve = settled));
    for (const { part } of asking) this.#resolving.set(part.id, done);
    try {
      const stops = sessions.map((session) => this.#options.sessions.stop({ session }));
      await Promise.allSettled(stops);
      await Promise.all(stops);
      this.#editThreads(id, threads, acts, by);
    } catch (error) {
      for (const session of sessions) this.#guard(() => this.#tellStopped(session));
      throw error;
    } finally {
      for (const { part } of asking) this.#resolving.delete(part.id);
      resolve();
    }
  }

  /** Tells the coordinator of a stop after which the thread was not resolved. */
  #tellStopped(session: string): void {
    const member = this.#members.get(session);
    const data = this.#data(session);
    if (!member || data?.state !== "stopped" || data.archivedAt != null) return;
    if (!this.#archiving.has(member.mission)) this.#ended(member, data);
  }

  /** What is to change. What is already so is left out. */
  #edits(id: string, threads: ReadonlySet<string>, acts: readonly EditAct[]) {
    const parts = new Map(this.#parts(id, threads).map((part) => [part.id, part]));
    for (const key of threads)
      if (!parts.has(key))
        throw new ActionError(errorCode.notFound, `The project has no thread ${key}`);
    this.#openMission(id);
    const dismissed = this.#store.dismissed(id, threads);
    const applies = (part: StoredPart, act: EditAct) =>
      ({
        resolved: part.state !== "done" && !this.#conversationGone(id, part),
        reopened: part.state === "done",
        dismissed: !dismissed.has(part.id),
        restored: dismissed.has(part.id),
      })[act];
    return [...threads].flatMap((key) => {
      const part = parts.get(key)!;
      const act = acts.find((act) => applies(part, act));
      return act ? { part, act, asks: this.#checkEdit(id, part, act) } : [];
    });
  }

  #editThreads(
    id: string,
    threads: ReadonlySet<string>,
    acts: readonly EditAct[],
    by: "person" | "coordinator" | "thread" | "quiet",
  ): void {
    const mission = this.#store.get(id);
    const edits = this.#edits(id, threads, acts);
    for (const { part, asks } of edits) if (asks.length) throw stillWorks(part);
    if (!edits.length) return;
    const reopens = edits.some(({ act }) => act === "reopened" || act === "restored");
    const settled = this.#durable(() => {
      if (reopens) this.#room.make(id, { back: edits.map(({ part }) => part.id), named: threads });
      const settled = edits.map(({ part, act }) => this.#editThread(id, part, act, by));
      this.#markChanged(reopens ? atWork(mission) : mission);
      return settled;
    });
    for (const settle of settled) settle?.();
    if (by === "coordinator")
      this.#sayResolved(edits.flatMap(({ part, act }) => (act === "resolved" ? part.session : [])));
    this.#publish(id);
    this.#refreshThreads(id, new Set(edits.map(({ part }) => part.id)));
    this.#arm(id);
  }

  /** The sessions that only wait for the answer to a question, which a resolve has to end first. */
  #checkEdit(id: string, part: StoredPart, act: EditAct): string[] {
    const isStarting = this.#starting.get(id)?.has(part.id);
    if (act === "resolved") {
      if (isStarting)
        throw refusedEdit(
          part,
          errorCode.sessionBusy,
          "is being started. Wait until it ends its turn, or stop it",
        );
      if (!hasStarted(part))
        throw refusedEdit(
          part,
          errorCode.notAllowed,
          "has not started, so there is nothing to resolve. It can be turned down or dropped",
        );
      if (this.away.isBusy(id, part.id)) throw stillWorks(part);
      const working = this.#threads.working(id, part.id);
      if (!working.every(({ onlyAsks }) => onlyAsks)) throw stillWorks(part);
      return working.map(({ session }) => session);
    }
    if (act === "dismissed") {
      if (partHasRun(part.state) || hasStarted(part))
        throw refusedEdit(
          part,
          errorCode.notAllowed,
          "has started or is resolved, so it cannot be turned down",
        );
      if (isStarting)
        throw refusedEdit(
          part,
          errorCode.sessionBusy,
          "is being started, so it cannot be turned down",
        );
    }
    return [];
  }

  /** Nothing happened in these threads for a week. */
  #resolveQuiet(id: string, threads: ReadonlySet<string>): void {
    const sessions = this.#parts(id, threads).map(({ session }) => session);
    this.#editThreads(id, threads, ["resolved"], "quiet");
    this.#say(sessions, quietNotice);
  }

  /** Tells the threads that the coordinator resolved them. */
  #sayResolved(sessions: Iterable<string | null>): void {
    this.#say(sessions, resolvedNotice);
  }

  #say(sessions: Iterable<string | null>, notice: string): void {
    for (const session of sessions) {
      if (session === null) continue;
      try {
        this.#options.sessions.addNotice(session, notice);
      } catch (error) {
        this.#options.log(
          `Could not say in the session ${session} that it is resolved: ${osReason(error)}`,
        );
      }
    }
  }

  async changeThread({
    id,
    thread,
    resolved,
    dismissed,
  }: ParsedParams<"missions.changeThread">): Promise<Result<"missions.changeThread">> {
    const act =
      resolved === undefined
        ? dismissed
          ? "dismissed"
          : "restored"
        : resolved
          ? "resolved"
          : "reopened";
    await this.#changeThreads(id, new Set([thread]), [act], "person");
    return {};
  }

  startThreads(params: ParsedParams<"missions.startThreads">) {
    return this.suggestions.startThreads(params);
  }

  changeTask(params: ParsedParams<"missions.changeTask">) {
    return this.suggestions.changeTask(params);
  }

  /** For the coordinator. A suggestion that the person turned down comes back as a thread opens. */
  async resolveThreads(id: string, threads: ReadonlySet<string>, resolved: boolean) {
    await this.#changeThreads(
      id,
      threads,
      resolved ? ["resolved"] : ["reopened", "restored"],
      "coordinator",
    );
    return this.#threads.standing(id, threads);
  }

  /**
   * Opens the thread of a session that is asked for something new. Runs in the transaction that takes
   * the message, which it never makes fail: the thread stays resolved while the plan is full. What it
   * returns is for after the commit.
   */
  asked(session: string, by: Writer): (() => void) | undefined {
    const member = this.#members.get(session);
    if (!member || member.part === null) return undefined;
    const { mission: id, part: key } = member;
    const from = typeof by === "string" ? undefined : by.session;
    if (from !== undefined && this.#owner(from) === member) return undefined;
    const { db, log } = this.#options;
    try {
      const part = this.#part(id, key);
      const mission = this.#store.get(id);
      if (part?.state !== "done" || mission.archivedAt !== null) return undefined;
      const writer =
        from !== undefined && from === this.#coordinator(id)?.session ? "coordinator" : "message";
      const settle = inSavepoint(db, () => {
        this.#room.make(id, { back: [key] });
        const settle = this.#editThread(id, part, "reopened", by === "person" ? by : writer);
        this.#markChanged(atWork(mission));
        return settle;
      });
      return () =>
        this.#guard(() => {
          settle?.();
          this.#publish(id);
          this.#refreshThreads(id, new Set([key]));
        });
    } catch (error) {
      log(`Could not open the thread ${key} with its message: ${osReason(error)}`);
      return undefined;
    }
  }

  /**
   * Opens a resolved thread whose session on another computer works again. It stays resolved while
   * the plan is full.
   */
  #reopen(id: string, key: string, by: "coordinator" | "message"): void {
    const part = this.#part(id, key);
    if (part?.state !== "done" || this.#isPutAway(id)) return;
    let settle: (() => void) | undefined;
    try {
      settle = inTransaction(this.#options.db, () => {
        this.#room.make(id, { back: [key] });
        const settle = this.#editThread(id, part, "reopened", by);
        this.#markChanged(atWork(this.#store.get(id)));
        return settle;
      });
    } catch (error) {
      if (!(error instanceof TooManyThreads)) throw error;
      this.#options.log(`Could not open the thread ${key}: ${osReason(error)}`);
      return;
    }
    settle?.();
    this.#publish(id);
    this.#refreshThreads(id, new Set([key]));
  }

  /**
   * Gives a thread the name that the person gave to its session. Runs in the transaction that names
   * the session, and what it returns is for after the commit.
   */
  named(session: string, title: string): (() => void) | undefined {
    const member = this.#members.get(session);
    if (!member || member.part === null) return undefined;
    const { mission: id, part: key } = member;
    const part = this.#part(id, key);
    if (part?.session !== session || part.title === title) return undefined;
    this.#store.savePart(id, { ...part, title });
    this.#markChanged(this.#store.get(id));
    return () =>
      this.#guard(() => {
        this.#publish(id);
        this.#refreshThreads(id, new Set([key]));
      });
  }

  #checkDrop(id: string, part: StoredPart): void {
    if (part.session !== null && this.moves.isMovedIn(id, part.id))
      throw refusedEdit(
        part,
        errorCode.notAllowed,
        "is a session that the person moved in, so it cannot be dropped. Resolve it with mission_resolve, or ask the person to take it out",
      );
    this.#checkPart(id, part.id);
  }

  /** The change gets the parts of the plan, and those of `named` that left it. */
  changeParts<T>(
    id: string,
    change: (parts: Map<string, SavedPart>) => T,
    named: readonly string[] = [],
  ): T {
    const mission = this.#store.get(id);
    const before = new Map(
      [...this.#store.parts(id), ...this.#store.partsOf(id, named)].map((part) => [part.id, part]),
    );
    const parts = new Map<string, SavedPart>(before);
    const result = change(parts);
    const dropped = new Set([...before.keys()].filter((key) => !parts.has(key)));
    const changed = new Set([...parts.keys()].filter((key) => before.get(key) !== parts.get(key)));
    const added = new Set([...changed].filter((key) => !before.has(key)));
    const size = { adds: added.size, back: changed, drops: dropped, named: [...named, ...changed] };
    this.#room.check(id, size);
    for (const key of dropped) this.#checkDrop(id, before.get(key)!);
    if (dropped.size) {
      for (const { session } of [...dropped].flatMap((key) => this.#members.ofPart(id, key))) {
        if (this.#options.sessions.hasRunningChildren(session))
          throw new ActionError(
            errorCode.sessionBusy,
            "A child session is still working on this part",
          );
      }
    }
    const { db, sessions } = this.#options;
    const ended = dropped.size
      ? activeWatches(db).filter(({ session }) => {
          const member = this.#owner(session);
          return member?.mission === id && member.part !== null && dropped.has(member.part);
        })
      : [];
    const dismissed = this.#store.dismissed(id, changed);
    const isOpenPart = (part: SavedPart) => part.state !== "done" && !dismissed.has(part.id);
    const settled = this.#durable(() => {
      for (const { link } of ended) saveWatch(db, link);
      for (const key of dropped) {
        this.#store.removePart(id, key);
        this.#telling.forget(id, key);
        this.folderAsks.forget(id, key);
        this.away.forget(id, key);
      }
      this.#room.make(id, size);
      const saved = [...parts.values()].filter((part) => changed.has(part.id));
      for (const { id: key, detail } of saved)
        if (detail !== before.get(key)?.detail) this.suggestions.forgetMessage(id, key);
      const settled = saved.map((part) =>
        this.#savePart(id, before.get(part.id), part, "coordinator"),
      );
      this.#markChanged(saved.some(isOpenPart) ? atWork(mission) : mission);
      return settled;
    });
    for (const settle of settled) settle?.();
    for (const key of dropped) this.#endQuestions(id, key);
    const resolved = this.#parts(id, changed).filter(
      (part) => part.state === "done" && before.get(part.id)?.state !== "done",
    );
    this.#sayResolved(resolved.map(({ session }) => session));
    for (const { session, link } of ended) {
      sessions.onPullsSaved?.(session, [], [link]);
      sessions.publishLinks(session);
    }
    this.#publish(id);
    this.#refreshThreads(id, new Set([...changed, ...dropped]), added);
    this.#arm(id);
    return result;
  }

  decide(id: string, decision: Omit<Parameters<MissionStore["addDecision"]>[1], "id" | "at">) {
    const made = { ...decision, id: newId(), at: this.#options.clock.now() };
    this.#durable(() => this.#store.addDecision(id, made));
    this.#touch(id);
    return made.id;
  }

  /** `kept` runs in the transaction that keeps the ask. */
  ask(
    id: string,
    ask: Omit<MissionAsk, "id" | "at" | "folder">,
    kept: (ask: string) => void = () => {},
  ): string {
    if (this.#store.openAsks(id).length >= missionLimits.asks)
      throw new ActionError(
        errorCode.limitReached,
        `At most ${missionLimits.asks} things wait for the person. Close some first`,
      );
    if (ask.session !== null && this.#members.get(ask.session)?.mission !== id)
      throw new ActionError(errorCode.notFound, "The project has no session with that id");
    if (ask.item !== null && (!ask.session || !this.#options.items.itemKind(ask.session, ask.item)))
      throw new ActionError(errorCode.notFound, "The session has no item with that id");
    const made = { ...ask, id: newId(), at: this.#options.clock.now() };
    this.#durable(() => {
      this.#store.addAsk(id, made);
      kept(made.id);
    });
    this.#touch(id);
    return made.id;
  }

  #checkAnswer(ask: string) {
    if (this.#answering.has(ask))
      throw new ActionError(errorCode.conflict, "This question is being answered.");
  }

  closeAsk(id: string, ask: string): MissionAsk {
    this.#checkAnswer(ask);
    const closed = this.#durable(() => this.#store.removeAsk(id, ask));
    this.#touch(id);
    return closed;
  }

  #openAsk(id: string, ask: string): MissionAsk {
    const open = this.#store.openAsks(id).find((one) => one.id === ask);
    if (!open) throw new MethodError(errorCode.notFound, "This is no longer open.");
    return open;
  }

  /** Follows what waits for the person: a notice ends with its ask, and is not made again. */
  #followAsks(id: string, open: readonly MissionAsk[]): void {
    const before = this.#lastAsks.get(id) ?? [];
    this.#lastAsks.set(id, open);
    const without = (asks: readonly MissionAsk[], others: readonly MissionAsk[]) =>
      asks.filter((ask) => !others.some((other) => other.id === ask.id));
    const ended = without(before, open);
    const coordinator = this.#coordinator(id)?.session;
    for (const ask of ended) {
      this.#noticed.add(ask.id);
      if (coordinator !== undefined) this.#options.answered(coordinator, ask.id);
    }
    const changed = [...ended, ...without(open, before)].flatMap(
      (ask) => this.#threadOf(ask) ?? [],
    );
    this.#refreshThreads(id, new Set(changed));
  }

  reach(id: string, how: string, next: string[], checked?: readonly string[]): void {
    const mission = this.#store.get(id);
    const goal = givenGoal(mission);
    if (mission.endless || goal === undefined)
      throw new ActionError(
        errorCode.notAllowed,
        "This project has no end, so it is never reached",
      );
    const coordinator = this.#coordinator(id);
    if (!coordinator || this.#briefs.get(coordinator)?.goal !== goal)
      throw new ActionError(
        errorCode.notAllowed,
        "The goal changed. Check the new goal on your next turn.",
      );
    const parts = this.#markedParts(id).filter((part) => part.turnedDownAt === undefined);
    const open = parts.filter(({ state }) => state !== "done");
    const { old } = this.#store;
    const count = parts.length + old.count(id).done;
    if (!count || open.length)
      throw new ActionError(
        errorCode.notAllowed,
        count ? `${open.length} of ${count} parts are not done` : "The project has no parts yet",
      );
    const unchecked = parts.filter((part) => part.resolvedBy && !checked?.includes(part.id));
    const earlier = checked ? 0 : old.unchecked(id);
    if (unchecked.length || earlier)
      throw new ListingError(errorCode.notAllowed, uncheckedText(unchecked, earlier));
    const at = this.#options.clock.now();
    this.#durable(() =>
      this.#store.save({ ...mission, state: "reached", reached: { at, how, next } }),
    );
    this.#justReached.add(id);
    this.#touch(id);
  }

  #durable<T>(write: () => T): T {
    const { db } = this.#options;
    return inTransaction(db, () => {
      requireDurableWrite(db);
      return write();
    });
  }

  writeFile(id: string, name: string, text: string | null): void {
    const files = this.#store.files(id);
    if (text !== null && !files.some((file) => file.name === name)) {
      if (files.length >= missionLimits.files)
        throw new ActionError(
          errorCode.limitReached,
          `The memory has at most ${missionLimits.files} files`,
        );
    }
    if (name === missionIndexFile && Array.from(text ?? "").length > missionLimits.index)
      throw new ActionError(
        errorCode.limitReached,
        `The index has at most ${missionLimits.index} characters. Move something to another file`,
      );
    this.#durable(() => this.#store.writeFile(id, name, text, this.#options.clock.now()));
    this.#touch(id);
  }

  brief(session: string, isNew: boolean) {
    const member = this.#members.get(session);
    const mission = member && this.#store.find(member.mission);
    const left = this.moves.leftBrief(session, !!mission);
    const cutOff =
      mission && member.part === null ? this.#pauses.brief(mission.id, isNew) : undefined;
    const coming = mission && member.part === null ? this.#firstFiles.coming(mission.id) : 0;
    const texts = [
      ...(left === undefined ? [] : [left]),
      ...(mission ? this.#standingBrief(member, mission, isNew) : []),
      ...(cutOff === undefined ? [] : [cutOff]),
      ...(coming ? [filesComing(coming)] : []),
    ];
    return texts.length ? this.#options.sessions.hideGiven(texts.join("\n\n")) : undefined;
  }

  #standingBrief(member: Member, mission: StoredMission, isNew: boolean): string[] {
    const { session } = member;
    const previous = this.#briefs.get(member);
    const { rules, endless } = mission;
    const goal = givenGoal(mission);
    const coordinator = member.part === null;
    const folders =
      coordinator && mission.opening !== undefined ? foldersOf(this.#folders(mission)) : undefined;
    const isSame =
      previous?.rules === rules &&
      previous.goal === goal &&
      previous.folders === folders &&
      (!coordinator || previous.endless === endless);
    const news = coordinator ? this.#coordinatorNews(session, mission.id) : undefined;
    const isMovedIn = !coordinator && this.moves.wasMovedIn(mission.id, session);
    const left = coordinator ? this.#leftThreads(session, mission.id) : undefined;
    const isTaught = !coordinator || this.#isTaught(session, mission);
    const files = this.library.files(mission.id);
    const newFiles =
      coordinator && !isNew
        ? previous
          ? fileNews(previous.library, files)
          : fileList(files)
        : undefined;
    const texts =
      isNew || (isMovedIn && !previous)
        ? [this.#firstBrief(member, mission, news, fileList(files), isMovedIn)]
        : [
            ...(isTaught ? [] : [newInstructions(mission)]),
            ...(isSame
              ? []
              : [projectUpdate(goal, rules, coordinator ? endless : undefined, folders)]),
            ...(news === undefined ? [] : [news]),
            ...(newFiles === undefined ? [] : [newFiles]),
          ];
    if (left !== undefined) texts.push(left);
    if (coordinator && (isNew || !isTaught))
      this.#teaching.set(session, this.#latestMessage(session));
    const library = new Map(files.map(({ id, path, by }) => [path, { id, path, by }]));
    this.#briefs.set(member, { goal, rules, endless, folders, library });
    this.#handed.delete(member);
    return texts;
  }

  /** Whether the conversation has the instructions. The message that brought them may have left it. */
  #isTaught(session: string, { taught, taughtIn }: StoredMission): boolean {
    if (taught !== instructionsVersion) return false;
    return taughtIn === undefined || this.#options.items.itemKind(session, taughtIn) !== undefined;
  }

  #latestMessage(session: string): string | undefined {
    for (const { kind, id } of this.#newest(session)) if (kind === "user") return id;
    return undefined;
  }

  #leftThreads(session: string, id: string): string | undefined {
    const { left, started } = this.#left.carry(session, (part) => this.moves.isMovedIn(id, part));
    if (!left.length) return undefined;
    const ids = new Set(left.map(({ part }) => part));
    const states = this.#threads.states(id, ids);
    const threads = this.#store
      .partsOf(id, ids)
      .map(({ id, title }) => [id, { title, state: states.get(id) ?? "" }] as const);
    return leftThreads(left, new Map(threads), started);
  }

  /**
   * Before the person takes a part of the chat back, or brings it back. Runs in the transaction that
   * does it.
   */
  leaving(session: string, from: number, returns: boolean): void {
    const member = this.#members.get(session);
    if (member?.part !== null) return;
    if (returns) this.#left.returning(session, from);
    else {
      this.moves.forgetTold(member.mission, session, from);
      this.#left.leaving(session, from);
    }
    this.suggestions.leaving(member.mission, session);
  }

  /** What happened beside the chat and the coordinator was not told. */
  #coordinatorNews(session: string, id: string): string | undefined {
    const news = [this.#threadNews(id), this.moves.news(id, session)].filter(
      (text) => text !== undefined,
    );
    return news.length ? news.join("\n\n") : undefined;
  }

  /** What still holds of what happened to the threads and the coordinator was not told. */
  #threadNews(id: string): string | undefined {
    const untold = this.#untold.carry(id);
    if (!untold.length) return undefined;
    const ids = new Set(untold.map(({ part }) => part));
    const parts = new Map(this.#markedParts(id, ids).map((part) => [part.id, part]));
    const acts = untold.flatMap(({ part: key, act, by, changed }) => {
      const part = parts.get(key);
      if (!part) return [];
      const isDone = part.state === "done";
      const isTurnedDown = part.turnedDownAt !== undefined;
      const holds = {
        resolved: isDone,
        reopened: !isDone,
        dismissed: isTurnedDown,
        restored: !isDone && !isTurnedDown && !hasStarted(part),
        started: hasStarted(part) || part.thread === "queued",
        changed: !isDone && !isTurnedDown && !hasStarted(part),
      }[act];
      return holds ? { part, act, by, changed } : [];
    });
    return acts.length ? threadNews(acts) : undefined;
  }

  forgetBrief(session: string): void {
    const member = this.#members.get(session);
    if (!member) return;
    this.#briefs.delete(member);
    this.#handed.delete(member);
  }

  #firstBrief(
    { session, part }: Member,
    mission: StoredMission,
    news: string | undefined,
    library: string | undefined,
    isMovedIn: boolean,
  ) {
    const around = {
      mission,
      folders: this.#folders(mission),
      index: this.#store.file(mission.id, missionIndexFile)?.text ?? "",
      files: this.#store
        .files(mission.id)
        .map(({ name }) => name)
        .filter((name) => name !== missionIndexFile),
      library,
    };
    if (part !== null)
      return partBrief({
        ...around,
        part: this.#store.part(mission.id, part),
        isMovedIn,
        ownFolders: this.folderAsks.ofThread(mission.id, part),
      });
    return coordinatorBrief({
      ...around,
      parts: this.#markedParts(mission.id),
      earlier: this.#store.old.count(mission.id).all,
      asks: this.#store.openAsks(mission.id),
      items: this.#newest(session),
      news,
      ...(mission.opening !== undefined &&
        !this.#store.hasAgentWritten(session) && {
          beginning: beginning(
            mission.opening === "begins" && this.#store.hasPersonWritten(session),
          ),
        }),
    });
  }

  /** The agent of a thread took the changed goal and rules in the middle of its turn. */
  toldTurn(session: string): void {
    const member = this.#members.get(session);
    const handed = member && this.#handed.get(member);
    if (!member || !handed) return;
    const { folders, library = new Map() } = this.#briefs.get(member) ?? {};
    this.#briefs.set(member, { ...handed, folders, library });
  }

  /**
   * Tells the threads that work of a changed goal or rules, those of a paused project after the
   * pause. The others hear of it when they do.
   */
  #tellThreads(id: string): void {
    const { sessions, log } = this.#options;
    const coordinator = this.#coordinator(id)?.session;
    const mission = this.#store.get(id);
    const { rules, endless } = mission;
    const goal = givenGoal(mission);
    if (coordinator === undefined || isPaused(mission)) return;
    for (const member of this.#membersOf(id)) {
      const { session, part } = member;
      if (part === null || !runs(this.#data(session)?.state)) continue;
      const known = this.#handed.get(member) ?? this.#briefs.get(member);
      if (known?.rules === rules && known.goal === goal) continue;
      if (!known && this.moves.wasMovedIn(id, session)) continue;
      try {
        if (sessions.tellTurn(session, coordinator, changedRules(goal, rules)))
          this.#handed.set(member, { goal, rules, endless });
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        log(`Could not tell the session ${session} of the changed rules: ${error.code}`);
      }
    }
  }

  *#newest(session: string): Generator<TimelineItem> {
    let before: number | undefined;
    for (let i = 0; i < maxPages; i++) {
      const { bodies, older } = this.#options.items.page(session, before);
      for (const body of bodies.toReversed()) {
        const { success, data } = timelineItemSchema.safeParse(JSON.parse(body));
        if (!success) continue;
        yield data;
        before = data.seq;
      }
      if (!older) return;
    }
  }

  #folders({ id, folders }: Pick<StoredMission, "id" | "folders">) {
    const coordinator = this.#coordinator(id);
    const first = coordinator && this.#options.sessions.scheduleTarget(coordinator.session).project;
    const ordered = first ? new Set([first, ...folders]) : folders;
    return [...ordered]
      .flatMap((folder) => this.#options.project(folder) ?? [])
      .slice(0, missionLimits.folders);
  }

  beforePullChange(session: string) {
    const member = this.#members.get(session);
    if (member?.part == null) return undefined;
    const { part } = member;
    const { sessions } = this.#options;
    const before = sessions.links.pulls(session);
    return () => {
      const after = sessions.links.pulls(session);
      const isSame = isDeepStrictEqual(before.map(partPull), after.map(partPull));
      if (!isSame) this.#touch(member.mission);
      if (!isSame || !isDeepStrictEqual(before.map(isLanding), after.map(isLanding)))
        this.#refreshThreads(member.mission, new Set([part]));
      if (
        sessions.isArchived(session) ||
        this.#archiving.has(member.mission) ||
        this.#store.find(member.mission)?.archivedAt != null
      )
        return;
      const previous = new Map(before.map(({ id, pullRequest }) => [id, pullRequest]));
      for (const { id, pullRequest } of after) {
        const was = previous.get(id);
        if (was) this.#pullChanged(member, was, pullRequest);
      }
    };
  }

  #pullChanged(member: Member, was: LinkedPullRequest, pull: LinkedPullRequest) {
    const of = `It is #${pull.number}.`;
    if (pull.state === "merged" && was.state !== "merged") this.#tell(member, "merged", of);
    else if (pull.state === "closed" && was.state !== "closed") this.#tell(member, "closed", of);
    else if (
      isOpen(pull) &&
      pull.checks.counts.failed > (pull.checks.held ?? 0) &&
      was.checks.counts.failed <= (was.checks.held ?? 0)
    )
      this.#tell(member, "checks-failed", of);
    else if (
      isOpen(pull) &&
      pull.checks.summary === "passed" &&
      (was.checks.summary === "pending" || was.checks.summary === "failed")
    )
      this.#tell(member, "told", `Checks passed on pull request #${pull.number}.`);
  }

  #touch(id: string): void {
    const mission = this.#store.find(id);
    if (!mission) return;
    this.#markChanged(mission);
    this.#publish(id);
  }

  #markChanged(mission: StoredMission): void {
    const updatedAt = Math.max(this.#options.clock.now(), mission.updatedAt + 1);
    this.#store.save({ ...mission, updatedAt });
  }

  #publish(id: string): void {
    const mission = this.#store.find(id);
    if (!mission) return;
    const { title, icon, color, state, notify, seenAt, createdAt, updatedAt, archivedAt } = mission;
    const dismissed = this.#store.dismissed(id);
    const parts = this.#store.parts(id).filter((part) => !dismissed.has(part.id));
    const done = parts.filter((part) => part.state === "done" || this.#conversationGone(id, part));
    const earlier = this.#store.old.count(id).done;
    const decisions = this.#store.decisions(id);
    const asks = this.#store.openAsks(id);
    this.#options.directory.put({
      kind: "mission",
      id,
      data: {
        title,
        icon,
        ...(color && { color }),
        state,
        session: this.#coordinator(id)?.session ?? null,
        done: done.length + earlier,
        total: parts.length + earlier,
        ...(asks.length > 0 && { hasAsks: true as const }),
        newDecisions: decisions.filter(({ differs, at }) => differs && at > seenAt).length,
        notify: noticeLevel(notify),
        createdAt,
        updatedAt,
        archivedAt,
        library: this.library.state(id),
        pausedAt: mission.pausedAt ?? null,
        ...this.#waiting(mission),
      },
    });
    this.#followAsks(id, asks);
  }

  /** What stands still in a project until the person says or does something. */
  #waiting(mission: StoredMission) {
    const coordinator = this.#coordinator(mission.id)?.session;
    return {
      needsYou: this.#needsYou(mission),
      cutOff: this.#pauses.cutOff(mission.id),
      newsWaiting: this.#newsWaiting(mission),
      silentSince: coordinator === undefined ? null : this.silence.since(coordinator),
    };
  }

  /**
   * A failed thread counts unless something else that counts is about it. The apps count what asks
   * on another computer.
   */
  #needsYou({ id, archivedAt }: StoredMission): number {
    if (archivedAt !== null) return 0;
    const requests = this.#conversation.active().flatMap((session) => {
      const owner = session.data.request && this.#owner(session.id);
      return owner?.mission === id ? [owner.part] : [];
    });
    const asked = this.#store.openAsks(id).map((ask) => this.#threadOf(ask));
    const named = this.#store.partsOf(
      id,
      asked.filter((part) => part !== null),
    );
    const gone = new Set(
      named.filter((part) => this.#conversationGone(id, part)).map((part) => part.id),
    );
    const waiting = [...asked.filter((part) => part === null || !gone.has(part)), ...requests];
    const parts = this.#failedParts(id);
    const failed = parts.size ? this.#threads.failed(id, parts) : [];
    return waiting.length + failed.filter((part) => !waiting.includes(part)).length;
  }

  #newsWaiting(mission: StoredMission): number {
    const { id } = mission;
    const coordinator = this.#coordinator(id);
    const data = coordinator && this.#data(coordinator.session);
    if (mission.archivedAt !== null || !(isPaused(mission) || data?.state === "stopped")) return 0;
    if (!isPaused(mission) && this.#restarts.runs(id)) return 0;
    const news = this.#store.news(id);
    if (!isPaused(mission) && coordinator && data?.archivedAt == null)
      if (this.#wakesStopped(coordinator.session, news)) return 0;
    const carried =
      coordinator && runs(data?.state) ? this.#telling.carried(coordinator.session) : [];
    const waiting = news.filter(({ id }) => !carried.includes(id));
    return new Set(waiting.map(({ session }) => session)).size;
  }

  /** Whether news is told to a stopped coordinator without a word of the person. */
  #wakesStopped(session: string, news: readonly News[]): boolean {
    return this.#pauses.isCutOff(session) || news.some(({ kind }) => kind === "reopened");
  }

  /** Publishes what stands still when it changed. It is not in what `missions.get` gives. */
  #publishWaiting(id: string): void {
    const mission = this.#store.find(id);
    const shown = this.#options.directory.get("mission", id)?.data;
    if (!mission || !shown) return;
    const { needsYou, cutOff, newsWaiting, silentSince } = shown;
    const before = { needsYou, cutOff, newsWaiting, silentSince };
    if (!isDeepStrictEqual(before, this.#waiting(mission))) this.#publish(id);
  }

  /** Starts what waits for room, first the line. */
  #fill(id: string): void {
    this.suggestions.next(id);
    if (!this.#closed) this.onRoom?.();
  }

  #arm(id: string): void {
    const { clock } = this.#options;
    this.#fill(id);
    clock.clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    if (this.#closed || this.#busy.has(id) || this.#archiving.has(id)) return;
    const mission = this.#store.find(id);
    if (!mission || mission.archivedAt !== null || this.#restarts.runs(id)) return;
    this.#look(mission);
    const wait = this.#wait(mission);
    if (wait === undefined) return;
    this.#timers.set(
      id,
      clock.setTimeout(
        () => {
          this.#timers.delete(id);
          const waking = this.#tryWake(id).finally(() => {
            this.#busy.delete(id);
            if (!this.#closed) this.#arm(id);
          });
          this.#busy.set(id, waking);
          this.#background(waking);
        },
        Math.max(0, wait),
      ),
    );
  }

  /** Looks which news can be told now, and keeps since when. */
  #look(mission: StoredMission): News[] {
    const { id } = mission;
    const news = this.#store.news(id);
    if (!news.length) {
      this.#tellableSince.delete(id);
      return [];
    }
    const parts = this.#store.parts(id);
    const dismissed = this.#store.dismissed(id);
    const rows = this.#store.threads(id);
    const waits = (id: string) => {
      const { waitsSince = null, problem = null } = rows.get(id) ?? {};
      return isSuggested(rows.get(id)) || waitsSince !== null || problem !== null;
    };
    const free = tellable({
      news,
      works: [...this.#threads.goingOn(id)].some((part) => this.#store.hasPart(id, part)),
      reportsEach: mission.reports === "each",
      hasWorkToStart: parts.some(
        (part) =>
          part.state === "next" && !hasStarted(part) && !dismissed.has(part.id) && !waits(part.id),
      ),
      wasRefused: this.#telling.wasRefused(id),
      wakes: new Set(
        news.flatMap(({ session }) => {
          const part = session === null ? null : this.#partOf(session);
          return part && this.#telling.wakes(id, part) ? session! : [];
        }),
      ),
    });
    const since = this.#tellableSince.get(id);
    const now = this.#options.clock.now();
    this.#tellableSince.set(id, new Map(free.map(({ id }) => [id, since?.get(id) ?? now])));
    return free;
  }

  /** How long until the coordinator can be told the news, or undefined while it cannot. */
  #wait(mission: StoredMission): number | undefined {
    if (isPaused(mission)) return undefined;
    const now = this.#options.clock.now();
    const again = Math.max(0, (this.#retryAt.get(mission.id) ?? 0) - now);
    const coordinator = this.#coordinator(mission.id);
    if (!coordinator) return this.#folders(mission).length ? Math.max(quietMs, again) : undefined;
    const data = this.#data(coordinator.session);
    if (!data || data.archivedAt != null || runs(data.state)) return undefined;
    if (this.#isFirstTurnDue(mission)) {
      const due = Math.max(mission.createdAt + quietMs, this.#firstFiles.until(mission.id));
      return Math.max(due - now, again);
    }
    const since = this.#tellableSince.get(mission.id) ?? new Map<number, number>();
    const news = this.#store.news(mission.id).filter(({ id }) => since.has(id));
    if (data.state === "stopped") {
      if (!news.length || !this.#wakesStopped(coordinator.session, news)) return undefined;
    } else if (data.queue?.count) {
      const isHeld = data.state !== "error" && !this.#pauses.isCutOff(coordinator.session);
      if (isHeld || !news.length) return undefined;
    }
    if (!news.length)
      return this.#shouldStartAfresh(coordinator, data) ? Math.max(quietMs, again) : undefined;
    const times = [...since.values()];
    const latest = Math.max(...times) + newsQuietMs;
    const quiet = Math.min(latest, Math.min(...times) + longestNewsQuietMs) - now;
    if (data.state !== "error") return Math.max(quiet, again);
    if (data.limitWait?.action === "continue") return undefined;
    const failures = this.#failures.get(mission.id) ?? 1;
    const retry = this.#resumed.has(mission.id)
      ? 0
      : data.lastActivity + Math.min(longestRetryMs, retryMs * 2 ** (failures - 1));
    return Math.max(quiet, again, Math.max(retry, data.limitWait?.resetsAt ?? 0) - now);
  }

  /**
   * Whether the first project of this computer still waits for the turn that it gets by itself. A
   * session that took the place of its first coordinator gets none.
   */
  #isFirstTurnDue({ id, opening, createdAt, archivedAt }: StoredMission): boolean {
    if (opening !== "begins" || archivedAt !== null || this.#archiving.has(id)) return false;
    const coordinator = this.#coordinator(id);
    if (!coordinator) return false;
    const chat = this.#options.items.session(coordinator.session);
    return chat?.created === createdAt && this.moves.isUntouched(coordinator.session, chat.seq);
  }

  async #sendFirstTurn(id: string, session: string): Promise<void> {
    const isDue = () => this.#isFirstTurnDue(this.#store.get(id));
    const missed = this.#firstFiles.missed(id);
    const text = missed ? `${firstTurn}\n\n${filesMissed(missed)}` : firstTurn;
    try {
      await this.#send(session, text, noNews, () => {
        if (!isDue()) throw new MethodError(errorCode.conflict, "The person wrote first.");
      });
      this.#firstFiles.forget(id);
      this.#options.log(`Began the first turn of the coordinator ${session}`);
    } catch (error) {
      if (!(error instanceof MethodError) || isDue()) throw error;
    }
  }

  #shouldStartAfresh(coordinator: Member, { context }: Session): boolean {
    return coordinator.state !== "idle" && !!context && context.used >= context.limit * fullContext;
  }

  async #tryWake(id: string): Promise<void> {
    try {
      await this.#wake(id);
      this.#retryAt.delete(id);
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      if (error.code === errorCode.projectPaused) return;
      this.#resumed.delete(id);
      this.#options.log(`Could not wake the coordinator of the project ${id}: ${error.code}`);
      this.#retryAt.set(id, this.#options.clock.now() + retryMs);
    }
  }

  /** With `isAsked`, the person wants the news told now, whatever else it would wait for. */
  async #wake(id: string, isAsked = false, restartOver?: () => boolean): Promise<void> {
    const mission = this.#store.find(id);
    if (!mission || mission.archivedAt !== null || isPaused(mission)) return;
    if (isAsked && !this.#store.news(id).length) return;
    const { sessions, clock, log } = this.#options;
    let coordinator = this.#coordinator(id);
    if (!coordinator) {
      await this.#startCoordinator(mission);
      coordinator = this.#coordinator(id)!;
    }
    const { session } = coordinator;
    const data = this.#data(session);
    if (
      !restartOver &&
      data &&
      this.#shouldStartAfresh(coordinator, data) &&
      (await sessions.startAfresh(session))
    )
      log(`Gave the coordinator ${session} a fresh conversation`);
    if (!this.#closed && this.#isFirstTurnDue(this.#store.get(id))) {
      if (this.#firstFiles.until(id) > clock.now()) return;
      return this.#sendFirstTurn(id, session);
    }
    const found = await this.#newsFiles.find(
      this.#endedThreads(this.#store.news(id)).map(({ session: from }) => ({
        session: from,
        items: this.#newest(from),
        told: this.#telling.filesTold(from),
      })),
      (path) => sessions.scrubCheck(session, path) === path,
    );
    const current = this.#store.find(id);
    if (!current || current.archivedAt !== null || isPaused(current) || restartOver?.()) return;
    const free = this.#look(current);
    const isTold = isAsked && !runs(this.#data(session)?.state);
    const news = isTold ? this.#store.news(id) : free;
    const wait = news.length ? this.#wait(this.#store.get(id)) : undefined;
    if (this.#closed || !news.length || !(isTold || (wait !== undefined && wait <= 0))) return;
    const goingOn = this.#threads.goingOn(id);
    const told = news.flatMap(({ session }) => {
      const part = session === null ? null : this.#partOf(session);
      return part ?? [];
    });
    const ids = new Set([...goingOn, ...told]);
    const rows = this.#store.threads(id, ids);
    const parts = new Map(this.#store.partsOf(id, ids).map((part) => [part.id, part.title]));
    const links = new Map([...parts].map(([id, title]) => [id, threadLink({ id, title })]));
    const about = (about: string) => {
      const sender = this.#senderOf(id, about);
      if (sender) return { name: `The project “${sender.title}” (${sender.id})`, isProject: true };
      const part = this.#partOf(about);
      const link = part ? links.get(part) : undefined;
      return part && link !== undefined
        ? {
            name: `The thread ${link} (session ${about})`,
            resolvedItself: rows.get(part)?.resolvedBy === "thread",
          }
        : { name: `The session ${about}`, resolvedItself: false };
    };
    const { text, entries } = newsBatch(news, about, {
      working: [...goingOn].flatMap((part) => links.get(part) ?? []),
      each: this.#store.get(id).reports === "each",
    });
    const threads = new Map<string, ThreadMention>();
    for (const { session: from } of entries) {
      const part = from === null ? undefined : this.#partOf(from);
      const title = part ? parts.get(part) : undefined;
      if (from !== null && part && title !== undefined)
        threads.set(
          part,
          this.#mention(session, { id: part, title }, this.#members.has(from) ? from : null),
        );
    }
    const named = [...threads.values()].slice(0, maxThreadMentions);
    const ended = this.#endedThreads(entries).filter(({ thread }) =>
      named.some(({ id }) => id === thread),
    );
    const counts: MissionNews = {
      reported: new Set(
        entries.flatMap(({ session }) => (session && !this.#senderOf(id, session) ? session : [])),
      ).size,
      merged: entries.filter(({ kind }) => kind === "merged").length,
      decided: this.#store.decisions(id).filter(({ at }) => at > this.#store.get(id).toldAt).length,
      ...(named.length && { threads: named }),
      ...found?.of(ended, named),
    };
    await this.#send(session, text, counts, () => {
      if (restartOver?.()) throw new MethodError(errorCode.conflict, "The restart ended.");
      const partOf = (from: string) => this.#partOf(from);
      this.#telling.deliver(session, id, entries, partOf, clock.now(), found?.places(ended));
    });
    log(`Told the coordinator ${session} ${entries.length} news`);
  }

  /** The sessions of threads whose end is in the news and that rest, each once. */
  #endedThreads(news: readonly News[]): ToldSession[] {
    const ended = new Set(
      news.flatMap((one) => (isEnd(one) || one.kind === "failed" ? (one.session ?? []) : [])),
    );
    return [...ended].flatMap((session) => {
      const thread = this.#members.get(session)?.part;
      return thread == null || runs(this.#data(session)?.state) ? [] : { session, thread };
    });
  }

  /** The other project that a session writes for. */
  #senderOf(mission: string, session: string): StoredMission | undefined {
    const from = this.#members.get(session)?.mission;
    return from === undefined || from === mission ? undefined : this.#store.find(from);
  }

  async #send(session: string, text: string, news: MissionNews, accepted = () => {}) {
    await this.#options.send({
      session,
      text,
      [missionNews]: {
        news,
        begins: news === noNews,
        accepted: () => {
          requireDurableWrite(this.#options.db);
          accepted();
        },
      },
    });
  }

  /** Without any folder the session gets a private one, as it does for a person. */
  async #startCoordinator(
    mission: StoredMission,
    created: (session: string) => void = () => {},
  ): Promise<string> {
    const project = mission.folders.length ? this.#folders(mission)[0]?.id : noFolderFeature;
    if (!project) throw new MethodError(errorCode.notFound, "The project has no folder.");
    const { session } = await this.#options.start({
      project,
      ...chosen(mission.coordinator),
      ...(mission.mode && { mode: mission.mode }),
      [missionLink]: {
        created: (id: string) => {
          requireDurableWrite(this.#options.db);
          created(id);
          if (
            this.#folders(this.#store.get(mission.id))[0]?.id !==
            this.#options.sessions.scheduleTarget(id).project
          )
            throw new MethodError(
              errorCode.conflict,
              "The first folder changed while the coordinator was starting.",
            );
          this.#join(id, mission.id, null);
        },
      },
    });
    this.#options.sessions.rename({ session: session.id, title: mission.title });
    this.#touch(mission.id);
    return session.id;
  }

  #checkFolders(folders: readonly string[]): string[] {
    const unique = [...new Set(folders)];
    for (const id of unique)
      if (!this.#options.project(id))
        throw new MethodError(errorCode.notFound, "A folder of the project is no longer there.");
    return unique;
  }

  async #checkWorker(project: string, worker: Mission["worker"], ceiling: PermissionMode) {
    const mode = startMode(this.#conversation, worker.agent, ceiling);
    await this.#options.check({ project, ...chosen(worker), mode });
  }

  /**
   * Makes a project. The coordinator of one from an app without `mission-names` begins at once, as
   * the form of that app says.
   */
  async create(
    {
      mode,
      goal,
      folders: named = [],
      endless = goal === undefined,
      maxSessions = defaultMissionSessions,
      rules = defaultMissionRules,
      files,
      ...params
    }: ParsedParams<"missions.create">,
    hasGreeting = false,
  ) {
    if (this.#store.all().filter(({ archivedAt }) => archivedAt === null).length >= maxMissions)
      throw new MethodError(
        errorCode.limitReached,
        `This computer already has ${maxMissions} projects. Archive one first.`,
      );
    const beginsAtOnce =
      !hasGreeting && (files !== undefined || (goal !== undefined && named.length > 0));
    const folders = this.#checkFolders(named);
    const [project = noFolderFeature] = folders;
    const coordinator = this.#options.sessions.checkStart(
      { project, ...chosen(params.coordinator), ...(mode && { mode }) },
      !folders.length,
    );
    await this.#checkWorker(project, params.worker, coordinator.mode);
    const now = this.#options.clock.now();
    const mission: StoredMission = {
      ...params,
      ...(goal === undefined ? goalFrom(params.title) : { goal }),
      endless,
      maxSessions,
      rules,
      folders,
      mode,
      id: newId(),
      state: "working",
      reached: null,
      seenAt: now,
      toldAt: now,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    const session = await this.#startCoordinator(mission, (made) => {
      const { project, mode, created } = this.#options.sessions.scheduleTarget(made);
      const begins =
        this.#store.isEmpty() && (goal !== undefined || folders.length > 0 || files !== undefined);
      this.#store.save({
        ...mission,
        ...(!beginsAtOnce && { opening: begins ? "begins" : "waits" }),
        folders: folders.length ? folders : [project],
        mode,
        seenAt: created,
        toldAt: created,
        quietFrom: created,
        createdAt: created,
        updatedAt: created,
      });
      if (files !== undefined)
        this.#firstFiles.await(mission.id, files, created, begins && !beginsAtOnce);
    });
    if (beginsAtOnce) await this.#send(session, beginText, noNews);
    else this.#arm(mission.id);
    return { mission: this.#read(mission.id) };
  }

  #read(id: string): Mission {
    const stored = this.#store.get(id);
    const {
      mode: _,
      toldAt: __,
      standIn: ___,
      reports: ____,
      taught: _____,
      taughtIn: ______,
      quietFrom: _______,
      ...rest
    } = stored;
    const { pausedAt = null, continueAfterLimit = true } = stored;
    const projectMessages = takesMessages(stored);
    const mission = { ...rest, pausedAt, continueAfterLimit, projectMessages };
    const session = this.#coordinator(id)?.session ?? null;
    const [entity] = session ? this.#options.sessions.read({ sessions: [session] }).sessions : [];
    const data = entity?.data;
    const folders = this.#folders(mission);
    const standIn = [
      ...(givenGoal(stored) === undefined ? ["goal"] : []),
      ...(folders[0]?.withoutFolder ? ["folder"] : []),
    ];
    const goneFolders = stored.folders
      .flatMap((folder) => this.#options.goneProject(folder) ?? [])
      .slice(0, missionLimits.folders);
    return {
      ...mission,
      notify: noticeLevel(mission.notify),
      ...(standIn.length && { standIn }),
      folders: folders.map((folder) => folder.id),
      ...(goneFolders.length && { goneFolders }),
      session,
      ...(data && {
        coordinator: {
          agent: data.agent,
          model: data.model ?? null,
          thinkingLevel: data.thinkingLevel ?? null,
        },
      }),
    };
  }

  /** The private folder of a project goes with every list of folders, also when an app hides it. */
  #withPrivateFolder(mission: StoredMission, folders: string[]): string[] {
    const [first] = this.#folders(mission);
    if (!first?.withoutFolder || folders.includes(first.id)) return folders;
    if (folders.length >= missionLimits.folders)
      throw new MethodError(
        errorCode.limitReached,
        `A project has at most ${missionLimits.folders - 1} folders beside its own.`,
      );
    return [first.id, ...folders];
  }

  /** The folder is gone, no longer where it was, or no longer a private one. */
  folderChanged(folder: string): void {
    this.#guard(() => {
      for (const { id } of this.#store.naming(folder)) this.#touch(id);
    });
  }

  async update({ id, ifUnchanged, ...changes }: ParsedParams<"missions.update">) {
    const mission = this.#store.get(id);
    if (changes.folders)
      changes.folders = this.#withPrivateFolder(mission, this.#checkFolders(changes.folders));
    if (ifUnchanged?.folders)
      ifUnchanged = {
        ...ifUnchanged,
        folders: this.#withPrivateFolder(mission, ifUnchanged.folders),
      };
    const worker = changes.worker;
    const [folder] = this.#folders({ ...mission, ...changes });
    if (worker && folder) {
      if (mission.mode) await this.#checkWorker(folder.id, worker, mission.mode);
      else await this.#options.check({ project: folder.id, ...chosen(worker) });
    }
    const coordinator = this.#coordinator(id);
    const own = coordinator && this.#options.sessions.scheduleTarget(coordinator.session).project;
    if (changes.folders && own && this.#options.project(own) && changes.folders[0] !== own)
      throw new MethodError(errorCode.notAllowed, "Keep the coordinator’s folder first.");
    const current = this.#store.get(id);
    if (ifUnchanged) {
      const visible = {
        ...current,
        color: current.color ?? "",
        notify: noticeLevel(current.notify),
        continueAfterLimit: current.continueAfterLimit ?? true,
        projectMessages: takesMessages(current),
        folders: this.#folders(current).map((folder) => folder.id),
      };
      for (const key of Object.keys(ifUnchanged) as (keyof typeof ifUnchanged)[]) {
        if (!isDeepStrictEqual(visible[key], ifUnchanged[key]))
          throw new MethodError(
            errorCode.conflict,
            "This project changed elsewhere. Reopen it to see the latest values.",
          );
      }
    }
    if (
      changes.folders?.length === missionLimits.folders &&
      isDeepStrictEqual(
        changes.folders,
        this.#folders(current).map((folder) => folder.id),
      )
    )
      changes.folders = current.folders.filter((folder) => this.#options.project(folder));
    const next = changed(current, changes);
    if (next.endless && !current.endless) next.quietFrom = this.#options.clock.now();
    if (next.endless || givenGoal(next) !== givenGoal(current))
      Object.assign(next, { state: "working", reached: null });
    this.#durable(() => {
      this.#store.save(next);
      if (changes.continueAfterLimit === false) this.#store.cancelContinues(id);
      if (changes.projectMessages === false) this.messages.forget(id);
      if (current.state === "reached" && next.state === "working")
        this.#store.addNews(id, {
          kind: "reopened",
          session: null,
          text: "The person reopened the project.",
          at: this.#options.clock.now(),
        });
    });
    if (changes.continueAfterLimit === false) this.#options.sessions.cancelContinues();
    if (changes.title !== undefined && coordinator)
      this.#options.sessions.rename({ session: coordinator.session, title: changes.title });
    if (givenGoal(next) !== givenGoal(current) || next.rules !== current.rules) this.#announce(id);
    else this.#touch(id);
    if (changes.notify === "nothing") this.#options.quieted(id);
    this.#arm(id);
    return { mission: this.#read(id) };
  }

  /** After a change of the goal or the rules. */
  #announce(id: string): void {
    this.#touch(id);
    this.#tellThreads(id);
  }

  /** Changes the rules as the person's last message asks, and gives the new ones. */
  changeRules(session: string, asked: string, edits: readonly RuleEdit[]): string {
    const mission = this.#activeMission(this.coordinated(session).id);
    const rules = this.#rules.make(mission, session, asked, edits);
    const member = this.#members.get(session)!;
    const told = this.#briefs.get(member);
    if (told?.rules === mission.rules) this.#briefs.set(member, { ...told, rules });
    this.#announce(mission.id);
    return rules;
  }

  undoRules({ id, change }: ParsedParams<"missions.undoRules">): Result<"missions.undoRules"> {
    this.#store.get(id);
    this.#rules.check(id, change);
    if (this.#rules.undo(this.#openMission(id), change)) this.#announce(id);
    return { mission: this.#read(id) };
  }

  get({ id }: ParsedParams<"missions.get">): Result<"missions.get"> {
    const mission = this.#read(id);
    const starts = this.#startsOf(id);
    const dismissed = this.#store.dismissed(id);
    const places = this.away.places(id);
    return {
      mission,
      parts: withStarts(this.#listedParts(id), starts)
        .filter((part) => !dismissed.has(part.id))
        .slice(0, missionLimits.parts)
        .map((part) => asStarting(part, starts))
        .map(({ isAway: _, ...part }) => ({
          ...part,
          ...(places.has(part.id) && { on: places.get(part.id)! }),
          pullRequests: this.#members
            .ofPart(id, part.id)
            .flatMap(({ session }) => this.#options.sessions.links.pulls(session).map(partPull))
            .slice(-50),
        })),
      decisions: this.#store.decisions(id),
      asks: this.folderAsks.shown(id, this.#store.openAsks(id)),
      files: this.#store.files(id),
    };
  }

  threads(params: ParsedParams<"missions.threads">): Result<"missions.threads"> {
    return this.#threads.page(params);
  }

  async usage(
    { id, ...question }: ParsedParams<"missions.usage">,
    overrides?: PriceRow[],
  ): Promise<Result<"missions.usage">> {
    this.#store.get(id);
    const threads = this.#parts(id, this.#store.everyId(id)).map(({ id, title, session }) => ({
      id,
      title,
      session,
    }));
    if (question.thread !== undefined && !threads.some((one) => one.id === question.thread))
      throw new MethodError(errorCode.notFound, "There is no such thread in this project.");
    return missionUsageReport(
      this.#options.sessions.usage,
      { ...question, sessions: this.#store.sessionsWithSubagents(id), threads },
      overrides,
    );
  }

  async archive({ id, archived }: ParsedParams<"missions.archive">) {
    const mission = this.#store.get(id);
    const { sessions, clock } = this.#options;
    if (this.#archiving.has(id))
      throw new MethodError(errorCode.sessionBusy, "The project is being archived");
    if (
      (mission.archivedAt !== null) === archived &&
      (!archived || this.#membersOf(id).every(({ session }) => sessions.isArchived(session)))
    )
      return { mission: this.#read(id) };
    requireDurableWrite(this.#options.db);
    this.#archiving.add(id);
    this.#arm(id);
    try {
      if (archived) {
        await this.suggestions.stop(id);
        this.away.halt(id, false);
        for (const { session } of this.#membersOf(id)) {
          if (sessions.isArchived(session)) continue;
          await sessions.stop({ session });
          await sessions.archive({ session, archived: true }, () => {
            requireDurableWrite(this.#options.db);
            this.#store.setPutAway(session, true);
          });
        }
        if (this.#membersOf(id).some(({ session }) => !sessions.isArchived(session)))
          throw new MethodError(
            errorCode.sessionBusy,
            "The sessions of the project changed. Archive the project again.",
          );
      } else {
        for (const session of this.#store.putAway(id)) {
          if (sessions.isArchived(session))
            await sessions.archive({ session, archived: false }, () => {
              requireDurableWrite(this.#options.db);
              this.#store.setPutAway(session, false);
            });
          else this.#durable(() => this.#store.setPutAway(session, false));
        }
      }
      const archivedAt = archived ? (mission.archivedAt ?? clock.now()) : null;
      this.#durable(() => {
        const quietFrom = archived ? mission.quietFrom : clock.now();
        this.#store.save({ ...this.#store.get(id), archivedAt, quietFrom });
        if (archived) this.suggestions.leaveLine(id);
      });
    } finally {
      this.#archiving.delete(id);
      this.#touch(id);
      this.#follow([id]);
      this.#arm(id);
    }
    return { mission: this.#read(id) };
  }

  async answer({ id, ask, folder, ...given }: ParsedParams<"missions.answer">) {
    refusePaused(this.#store.find(id));
    this.#checkAnswer(ask);
    const coordinator = this.#coordinator(id);
    const open = this.#openAsk(id, ask);
    const said = this.folderAsks.read(id, open, { ...given, folder });
    const { allowed } = said;
    let { text } = said;
    if (
      text === undefined &&
      open.kind === "look" &&
      open.blocks &&
      (!open.choices.length ||
        (open.session &&
          open.item &&
          this.#options.items.itemKind(open.session, open.item) === "proof"))
    )
      text = "Looks good";
    if (allowed || text !== undefined) {
      if (!coordinator) throw noCoordinator();
      this.#answering.add(ask);
      try {
        if (allowed) await this.folderAsks.allow(id, open, allowed, coordinator.session);
        else
          await this.#options.send({
            session: coordinator.session,
            text: `“${open.text}”\n\n${text}`,
            delivery: "queue",
            [missionAnswer]: () => {
              requireDurableWrite(this.#options.db);
              this.#openAsk(id, ask);
              this.#store.removeAsk(id, ask);
            },
          });
      } finally {
        this.#answering.delete(ask);
      }
      this.#touch(id);
    } else this.closeAsk(id, ask);
    return {};
  }

  keepDecision({ id, decision }: ParsedParams<"missions.keepDecision">) {
    if (!this.#durable(() => this.#store.keepDecision(id, decision)))
      throw new MethodError(errorCode.notFound, "There is no such decision.");
    this.#touch(id);
    return {};
  }

  seen({ id, at }: ParsedParams<"missions.seen">) {
    const mission = this.#store.get(id);
    if (at <= mission.seenAt) return {};
    this.#store.save({ ...mission, seenAt: Math.min(at, this.#options.clock.now()) });
    this.#touch(id);
    return {};
  }

  readFile({ id, name }: ParsedParams<"missions.readFile">) {
    this.#store.get(id);
    return this.file(id, name);
  }

  changeFile({ id, name, text, ifUpdatedAt }: ParsedParams<"missions.writeFile">) {
    this.#store.get(id);
    const current = this.#store.file(id, name)?.updatedAt ?? null;
    if (ifUpdatedAt !== undefined && ifUpdatedAt !== current)
      throw new MethodError(errorCode.conflict, "The coordinator changed this in the meantime.");
    this.writeFile(id, name, text);
    return {};
  }
}

const atWork = (mission: StoredMission): StoredMission =>
  mission.state === "reached" ? { ...mission, state: "working", reached: null } : mission;

/** Takes back a part of an open transaction when it fails, and leaves the rest of it open. */
function inSavepoint<T>(db: DatabaseSync, change: () => T): T {
  db.exec("SAVEPOINT thread");
  try {
    const result = change();
    db.exec("RELEASE thread");
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO thread");
    db.exec("RELEASE thread");
    throw error;
  }
}

const isLanding = ({ details }: { details: PullDetails }) => details.landing === true;

function partPull({ pullRequest: { number, state } }: { pullRequest: LinkedPullRequest }) {
  return { number, state };
}
