import type { MissionNoticeLevel } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { projectLink } from "../markdown";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import {
  families,
  MissionError,
  readMark,
  type MissionRow,
  type Missions,
  type Outcome,
  type Session,
  type SessionSource,
} from "../sessions";

/** A project and what its menu acts on. */
export interface Project {
  /** Names it among those of every computer. */
  key: string;
  machine: string;
  id: string;
  store: Missions;
  /** The source that lists its coordinator. */
  source: SessionSource;
  data: MissionRow["data"];
  /** The session of the coordinator, whose pin and unread mark are those of the project. */
  coordinator: Session | undefined;
  /** When it was pinned. Null for one that is not, or that is archived. */
  pinnedAt: number | null;
  unread: boolean;
  isAway: boolean;
  /** Whether a project action other than a restart still runs. */
  isBusy: boolean;
  isRestarting: boolean;
}

/** What shows before the server has said it. */
type Early = Partial<Pick<Project, "pinnedAt" | "unread" | "isRestarting">>;

const running = new WeakMap<Missions, Map<string, Early>>();
const restarting = new WeakMap<Missions, Map<string, Early>>();
const listeners = new Set<() => void>();
let version = 0;

function announce() {
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Draws again when an action on a project begins or ends. */
export const useProjectActions = () => useSyncExternalStore(subscribe, () => version);

/** The session of the coordinator, among those that the source lists. */
export function coordinatorOf(
  source: SessionSource,
  machine: string,
  session: string | null | undefined,
): Session | undefined {
  if (!session) return undefined;
  const id = source.forMachine ? `${machine}/${session}` : session;
  return families(source.getState()?.sessions).directory.get(id);
}

export function projectOf({
  source,
  store,
  machine,
  row: { id, data },
}: {
  source: SessionSource;
  store: Missions;
  machine: string;
  row: MissionRow;
}): Project {
  const coordinator = coordinatorOf(source, machine, data.session);
  const early = running.get(store)?.get(id);
  const live = data.archivedAt === null && coordinator?.archivedAt === null ? coordinator : null;
  return {
    key: `${machine}/${id}`,
    machine,
    id,
    store,
    source,
    data,
    coordinator,
    pinnedAt: live?.pinnedAt ?? null,
    unread: live?.unread ?? false,
    isRestarting: restarting.get(store)?.has(id) ?? false,
    ...early,
    isAway: store.snapshot().connection === undefined,
    isBusy: early !== undefined,
  };
}

/** The longest that a source takes to list what its server has answered already. */
const listedMs = 1000;

/** Waits until it is listed, but no longer than a source should take. */
export function whenListed(source: SessionSource, isListed: () => boolean, projects?: Missions) {
  return new Promise<void>((resolve) => {
    if (isListed()) return resolve();
    const end = () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    };
    const look = () => {
      if (isListed()) end();
    };
    const stops = [source.subscribe(look), ...(projects ? [projects.subscribe(look)] : [])];
    const timer = setTimeout(end, listedMs);
  });
}

/** Puts the link to a project on the clipboard. Gives what went wrong, or nothing. */
export async function copyLink({ id }: Project): Promise<string> {
  try {
    await navigator.clipboard.writeText(projectLink(id));
    return "";
  } catch {
    return "Could not copy the link.";
  }
}

const words = (problem: unknown) =>
  problem instanceof Error ? problem.message : "That did not work.";

async function act({ store, id }: Project, early: Early, work: () => Promise<string | void>) {
  const actions = early.isRestarting ? restarting : running;
  const own = actions.get(store) ?? new Map<string, Early>();
  actions.set(store, own);
  if (own.has(id)) return "";
  own.set(id, early);
  announce();
  try {
    return (await work()) ?? "";
  } catch (problem) {
    return words(problem);
  } finally {
    own.delete(id);
    announce();
  }
}

/** Changes the coordinator, and waits until its new state is listed. */
async function changeSession(
  { source, coordinator }: Project,
  call: (session: Session) => Promise<Outcome<void>>,
  isDone: (session: Session) => boolean,
) {
  if (!coordinator) return;
  const outcome = await call(coordinator);
  if (!outcome.ok) return outcome.failure.message;
  await whenListed(source, () => {
    const now = families(source.getState()?.sessions).directory.get(coordinator.id);
    return !now || isDone(now);
  });
}

const orderName = "sidebar.projectOrder";
/** The most ids that the setting takes. */
const orderLimit = 1024;

export function keepOrder(ids: readonly string[]) {
  const before = readSavedSetting(orderName);
  if (ids.length === before.length && ids.every((id, index) => id === before[index])) return;
  writeSavedSetting(orderName, ids.slice(0, orderLimit));
}

const takeOut = (id: string) =>
  keepOrder(readSavedSetting(orderName).filter((other) => other !== id));

/** Pins a project, on top or at its place in `order`, or takes its pin away. */
export async function pin(project: Project, isPinned: boolean, order?: readonly string[]) {
  const { id, source } = project;
  if (project.isBusy) return "";
  if (isPinned && order) keepOrder(order);
  else if (isPinned) takeOut(id);
  const failure = await act(project, { pinnedAt: isPinned ? Date.now() : null }, () =>
    changeSession(
      project,
      (session) => (isPinned ? source.pin(session.id) : source.unpin(session.id)),
      (session) => (session.pinnedAt !== null) === isPinned,
    ),
  );
  if (isPinned === (failure !== "")) takeOut(id);
  return failure;
}

export const markUnread = (project: Project, unread: boolean) =>
  act(project, { unread }, () =>
    changeSession(
      project,
      (session) =>
        unread ? project.source.markUnread(session.id) : readMark(project.source, session),
      (session) => session.unread === unread,
    ),
  );

export const archive = (project: Project, archived: boolean) =>
  act(project, {}, async () => {
    await project.store.call("missions.archive", { id: project.id, archived });
  });

/** Stops all sessions of a project and keeps anything new from starting, or lets it go on. */
export const pause = (project: Project, paused: boolean) =>
  act(project, {}, async () => {
    await project.store.call("missions.pause", { id: project.id, paused });
  });

const restarted = new Set<(project: Project) => void>();

export function onRestarted(listener: (project: Project) => void) {
  restarted.add(listener);
  return () => {
    restarted.delete(listener);
  };
}

/** Starts the agent of the coordinator again, which goes on with what that cuts off. */
export const restart = (project: Project) =>
  act(project, { isRestarting: true }, async () => {
    const { store, id, source } = project;
    await store.call("missions.restartCoordinator", { id });
    await whenListed(source, () => !store.snapshot().rows.get(id)?.data.silentSince, store);
    for (const listener of restarted) listener(project);
  });

export async function chooseNotices({ store, id }: Project, notify: MissionNoticeLevel) {
  try {
    await store.call("missions.update", { id, notify });
    return "";
  } catch (problem) {
    return words(problem);
  }
}

/** Gives a project a name. An empty one, or the same, changes nothing. */
export async function rename({ store, id, data }: Project, text: string, expected: string) {
  const title = text.trim();
  if (!title || title === expected || title === data.title) return { failure: "" };
  try {
    await store.call("missions.update", { id, title, ifUnchanged: { title: expected } });
    return { failure: "" };
  } catch (problem) {
    const isStale = problem instanceof MissionError && problem.code === "conflict";
    return { failure: words(problem), isStale };
  }
}
