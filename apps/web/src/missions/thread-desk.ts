import { useMemo, useSyncExternalStore } from "react";
import { getHistory, type MissionPlace, subscribeHistory, workingView } from "../history";
import {
  families,
  missionsOf,
  projectKey,
  type Missions,
  type Session,
  type SessionSource,
  threadOf,
  useFromSource,
  useSource,
} from "../sessions";
import { threadBoard, type ThreadBoard } from "./thread-board";
import { listOfThreads } from "./thread-groups";
import { readThreadView, threadFolds } from "./thread-view";
import { liveSessions, type Thread } from "./threads";

export type NamedOne = Pick<Thread, "id" | "title">;

/** What was done last and can be undone. */
export type ThreadNotice = { key: number } & (
  | { kind: "resolved"; threads: readonly NamedOne[]; closedQuestion: boolean }
  | { kind: "named"; thread: string; name: string; before: string }
  /** `session` is the whole id of the session that was the thread. */
  | { kind: "left"; thread: string; title: string; session: string }
);

/** What went wrong with a thread. `isLeft` says that it could not be resolved with others. */
export interface Trouble {
  title: string;
  text: string;
  isLeft?: true;
}

interface DeskState {
  /** The words in the search. */
  query: string;
  keepSearch: boolean;
  ticked: ReadonlySet<string>;
  /** The threads that something is done with now. */
  busy: ReadonlySet<string>;
  /** Whether the ticked ones are being resolved. */
  isResolving: boolean;
  /** The thread whose name is a field, in its row or in the bar of the open thread. */
  renaming: { thread: string; at: "row" | "bar" } | undefined;
  notice: ThreadNotice | undefined;
  /** Whether the pointer or the focus is in the notice. */
  isHeld: boolean;
  troubles: readonly Trouble[];
  /** Whether the pane of the project is on the screen, where notices stand. */
  hasPane: boolean;
  /** Whether that pane shows the files. */
  hasFiles: boolean;
}

const nobody: ReadonlySet<string> = new Set();
/** What ends when the person leaves the project. */
const fresh = {
  query: "",
  keepSearch: false,
  ticked: nobody,
  renaming: undefined,
  notice: undefined,
  isHeld: false,
} satisfies Partial<DeskState>;

/** What the person does with the threads of one project, for everything on the page that shows it. */
export interface ThreadDesk {
  /** The key of the project in this window. */
  project: string;
  machine: string;
  mission: string;
  /** The source of the computer of the project. */
  source: SessionSource;
  store: Missions;
  board: ThreadBoard;
  read: () => DeskState;
  change: (next: Partial<DeskState>) => void;
  subscribe: (listener: () => void) => () => void;
  /** The rows that may get the focus of one that goes away because it is resolved. */
  leaving: Map<string, readonly string[]>;
}

/** The desks that something was changed on since the person came to their projects. */
const inUse = new Set<ThreadDesk>();

export const isAtProject = ({ project }: Pick<ThreadDesk, "project">) => {
  const view = workingView(getHistory());
  return view.kind === "mission" && projectKey(view) === project;
};

subscribeHistory(() => {
  for (const desk of inUse) {
    if (isAtProject(desk)) continue;
    desk.change(fresh);
    inUse.delete(desk);
  }
});

export const isResolved = ({ store, mission }: ThreadDesk, id: string) =>
  store.known(mission)?.parts.find((part) => part.id === id)?.state === "done";

export const canUndoResolution = (desk: ThreadDesk, id: string) =>
  isResolved(desk, id) && !!desk.board.thread(id)?.session;

/** Whether a session, by its whole id, is not in the project any more. */
export const hasLeft = ({ source, mission }: ThreadDesk, session: string) =>
  source.getState()?.sessions.find(({ id }) => id === session)?.mission?.id !== mission;

function isTrue(desk: ThreadDesk, notice: ThreadNotice) {
  if (notice.kind === "left") return hasLeft(desk, notice.session);
  if (notice.kind === "resolved")
    return notice.threads.some(({ id }) => canUndoResolution(desk, id));
  const thread = desk.board.thread(notice.thread);
  return !!thread?.session && thread.title === notice.name;
}

function createDesk(
  source: SessionSource,
  store: Missions,
  { machine, id }: Pick<MissionPlace, "machine" | "id">,
): ThreadDesk {
  const listeners = new Set<() => void>();
  const board = threadBoard(source, machine, id);
  let state: DeskState = {
    ...fresh,
    busy: nobody,
    isResolving: false,
    troubles: [],
    hasPane: false,
    hasFiles: false,
  };
  let stops: (() => void)[] = [];

  function watchNotice() {
    for (const stop of stops) stop();
    stops = [];
    if (!state.notice) return;
    const look = () => {
      if (state.notice && !isTrue(desk, state.notice)) change({ notice: undefined });
    };
    stops = [board.subscribe(look), store.subscribe(look)];
  }

  function change(next: Partial<DeskState>) {
    const before = state.notice;
    state = { ...state, ...next };
    inUse.add(desk);
    if (state.notice !== before) watchNotice();
    for (const listener of listeners) listener();
  }

  const desk: ThreadDesk = {
    project: projectKey({ machine, id }),
    machine,
    mission: id,
    source,
    store,
    board,
    read: () => state,
    change,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    leaving: new Map(),
  };
  return desk;
}

const desks = new WeakMap<SessionSource, Map<string, ThreadDesk>>();

/** The desk of a project, the same for everyone who asks. Undefined on a computer without projects. */
export function threadDesk(
  root: SessionSource,
  place: Pick<MissionPlace, "machine" | "id">,
): ThreadDesk | undefined {
  const source = root.forMachine?.(place.machine) ?? root;
  const store = missionsOf(source, place.machine);
  if (!store) return undefined;
  let ofSource = desks.get(source);
  if (!ofSource) desks.set(source, (ofSource = new Map<string, ThreadDesk>()));
  const key = projectKey(place);
  let desk = ofSource.get(key);
  if (!desk) ofSource.set(key, (desk = createDesk(source, store, place)));
  return desk;
}

export function useThreadDesk(machine: string, id: string | undefined): ThreadDesk | undefined {
  const source = useSource();
  return useMemo(
    () => (id === undefined ? undefined : threadDesk(source, { machine, id })),
    [source, machine, id],
  );
}

const nothing = () => () => {};

/** One value of a desk. It has to stay the same object for as long as it did not change. */
export function useOnDesk<Value>(
  desk: ThreadDesk | undefined,
  pick: (state: DeskState) => Value,
): Value | undefined {
  const read = () => desk && pick(desk.read());
  return useSyncExternalStore(desk?.subscribe ?? nothing, read, read);
}

/** A thread and the session it shows, drawn again only when one of the two changes. */
export function useThreadOf(desk: ThreadDesk | undefined, id: string | undefined) {
  const read = () => (id === undefined ? undefined : desk?.board.thread(id));
  const thread = useSyncExternalStore(desk?.board.subscribe ?? nothing, read, read);
  const find = () => desk && id !== undefined && sessionOf(desk, id);
  return { thread, session: useFromSource(find) || undefined };
}

/** One value of what the computer of a project says, such as whether it is away. */
export function useOnStore<Value>(
  desk: ThreadDesk | undefined,
  pick: (desk: ThreadDesk) => Value,
): Value | undefined {
  const read = () => desk && pick(desk);
  return useSyncExternalStore(desk?.store.subscribe ?? nothing, read, read);
}

/** The thread that a session shows, with the desk of its project. */
export function threadShownBy(root: SessionSource, session: Session) {
  const place = threadOf(root, session);
  const desk = place && threadDesk(root, place);
  return desk && place.thread !== undefined ? { desk, id: place.thread } : undefined;
}

/** The rows of the list as the person left it, in their order. */
export const rowsOf = ({ project, board, read }: ThreadDesk, now = Date.now()) =>
  listOfThreads(
    board.threads(),
    { query: read().query, view: readThreadView(), ...threadFolds(project) },
    now,
  ).rows;

export const wholeId = ({ source, machine }: ThreadDesk, id: string) =>
  source.forMachine ? `${machine}/${id}` : id;

export function sessionOf(desk: ThreadDesk, id: string): Session | undefined {
  const session = desk.board.thread(id)?.session;
  if (!session) return undefined;
  return families(desk.source.getState()?.sessions).directory.get(wholeId(desk, session));
}

/** The sessions of a thread at work or at rest, with the one it shows. */
export function membersOf(desk: ThreadDesk, id: string): readonly Session[] {
  const { source, machine, mission } = desk;
  const live = liveSessions(source.getState()?.sessions, machine, mission, id);
  const own = sessionOf(desk, id);
  return own && own.archivedAt === null && !live.includes(own) ? [own, ...live] : live;
}

export const isAway = ({ store }: ThreadDesk) => store.snapshot().connection === undefined;

export const isArchivedProject = ({ store, mission }: ThreadDesk) =>
  typeof store.snapshot().rows.get(mission)?.data.archivedAt === "number";

/** Whether it is paused. One that is archived too counts only as archived. */
export function isPausedProject({ store, mission }: ThreadDesk) {
  const data = store.snapshot().rows.get(mission)?.data;
  return !!data?.pausedAt && data.archivedAt === null;
}

/** Whether the server gives a thread the name that its session gets. */
export const canName = ({ store }: ThreadDesk) => store.snapshot().namesThreads;

export const canEditThreads = (desk: ThreadDesk) =>
  desk.store.snapshot().editsThreads && !isArchivedProject(desk);

/** Whether a thread can be resolved or opened again, now or once it is at rest. */
export function canEdit(desk: ThreadDesk, thread: Thread | null | undefined): thread is Thread {
  if (!thread || thread.session === null) return false;
  if (thread.state === "archived" || thread.state === "suggested") return false;
  return canEditThreads(desk);
}

/** Whether a thread can be ticked, to resolve it with others. */
export const canTick = (desk: ThreadDesk, thread: Thread) =>
  thread.state !== "resolved" && canEdit(desk, thread);
