import {
  currentView,
  getHistory,
  placeVisit,
  samePage,
  sameView,
  showView,
  showViewIn,
  type View,
} from "../history/history";
import { areThreadsShown, getLayout, pageCovered, sessionCovered, uncoverChat } from "../layout";
import { noteSession } from "../palette/recent";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { ownerOf } from "./owner";
import { openMission, openThread } from "./open-thread";
import { families, type Families } from "./subagents";
import { projectKey, threadOf, threadSession } from "./thread-session";

export { placeVisit, subscribeHistory, viewVisit } from "../history/history";

/** Where a session that is not in the person's list is shown. */
export function placeOf(session: Session, tree: Families): View | undefined {
  const owner = ownerOf(session, tree);
  if (!owner) return undefined;
  const { id } = owner;
  const { machine } = owner.session;
  return owner.kind === "automation"
    ? { kind: "schedules", machine, id }
    : { kind: "mission", machine, id };
}

/**
 * Shows a session where it belongs. The coordinator of a project shows as the project itself, and
 * the session of a thread beside the chat of its project, unless its own page is open now.
 */
export function showSession(source: SessionSource, id: string, onShown?: () => void) {
  const tree = families(source.getState()?.sessions);
  const session = tree.directory.get(id);
  const owner = session && ownerOf(session, tree);
  if (!session || owner?.kind !== "mission") return showSessionPage(source, id, onShown);
  if (owner.session === session && !session.mission?.part)
    return openMission(session.machine, owner.id, () => {
      uncoverChat();
      onShown?.();
    });
  const thread = isPageOf(id) ? undefined : threadOf(source, session);
  if (thread?.thread === undefined) return showSessionPage(source, id, onShown);
  openThread(thread.machine, thread.id, thread.thread, onShown);
}

/** What the open view shows a session as, or undefined when it shows others. */
export function shownAs(source: SessionSource, id: string): "page" | "chat" | "thread" | undefined {
  const view = currentView(getHistory());
  if (view.kind === "session") return view.id === id ? "page" : undefined;
  if (view.kind !== "mission") return undefined;
  if (threadSession(source, view) === id) return "thread";
  const session = source.getState()?.sessions.find((row) => row.id === id);
  const isChat =
    session?.machine === view.machine &&
    session.mission?.id === view.id &&
    session.mission.part === undefined &&
    session.parent == null;
  return isChat ? "chat" : undefined;
}

const isPageOf = (id: string) => sameView(currentView(getHistory()), { kind: "session", id });

/**
 * Shows the page of a session, with its tools pane, also of one that shows beside the chat of its
 * project otherwise. Back from one of an automation or of a project leads to that.
 */
export function showSessionPage(source: SessionSource, id: string, onShown?: () => void) {
  const view = { kind: "session", id } as const;
  const tree = families(source.getState()?.sessions);
  const session = tree.directory.get(id);
  const place = session && (threadOf(source, session) ?? placeOf(session, tree));
  if (!place) return showView(view, onShown);
  const before = currentView(getHistory());
  const shown = before.kind === "session" ? tree.directory.get(before.id) : undefined;
  const isBeside =
    (before.kind === "mission" && samePage(before, place)) ||
    (shown && ownerOf(shown, tree)?.session === ownerOf(session, tree)?.session);
  if (isBeside) return showView(view, onShown);
  showViewIn(place, view, onShown);
}

export function sameUnreadMark(before: Session, now: Session) {
  if (before.unreadRevision !== undefined || now.unreadRevision !== undefined)
    return before.unreadRevision === now.unreadRevision;
  return before.lastActivity === now.lastActivity && before.state === now.state;
}

export function readMark(
  source: SessionSource,
  { id, unreadRevision }: Pick<Session, "id" | "unreadRevision">,
) {
  return unreadRevision === undefined ? source.markRead(id) : source.markRead(id, unreadRevision);
}

let openedUnread: { id: string; visit: number } | null = null;

/** Whether a session was unread when the person opened the view that shows it now. */
export const wasOpenedUnread = (id: string) =>
  openedUnread?.id === id && openedUnread.visit === placeVisit();

const deferredReads = new Map<string, { visit: number; session: Session }>();

function takeOpeningRead(id: string) {
  const opening = deferredReads.get(id);
  deferredReads.delete(id);
  return opening?.visit === placeVisit() ? opening : undefined;
}

export function clearOpeningRead(id: string) {
  deferredReads.delete(id);
}

function markVisible(source: SessionSource, id: string) {
  if (!document.hasFocus()) return;
  const opening = takeOpeningRead(id);
  if (opening) {
    const current = source.getState()?.sessions.find((row) => row.id === id);
    if (current?.unread && sameUnreadMark(opening.session, current))
      void readMark(source, opening.session);
  } else {
    void source.markSeen(id);
  }
}

const latestVisible = new Map<string, () => boolean>();

export function watchVisible(source: SessionSource, id: string, atLatest: () => boolean) {
  latestVisible.set(id, atLatest);
  const see = () => {
    if (atLatest()) markVisible(source, id);
  };
  see();
  window.addEventListener("focus", see);
  return () => {
    if (latestVisible.get(id) === atLatest) latestVisible.delete(id);
    window.removeEventListener("focus", see);
  };
}

export function visitSession(
  source: SessionSource,
  id: string,
  onShown: () => void,
  show = showSession,
) {
  show(source, id, () => {
    noteSession(id);
    onShown();
  });
}

/** Whether something hides the view of a session. The tools pane is not beside a thread. */
const isCovered = (view: View) =>
  view.kind === "mission" ? pageCovered() || !areThreadsShown(projectKey(view)) : sessionCovered();

/** Shows a session where it belongs, and marks it read through the source. */
export function openSession(
  source: SessionSource,
  session: Session,
  onShown?: () => void,
  show = showSession,
) {
  const before = currentView(getHistory());
  const wasBehind = before.kind === "mission" ? isCovered(before) : getLayout().state.sidebarOver;
  const shown = () => {
    onShown?.();
    const view = currentView(getHistory());
    const isThread =
      view.kind === "mission" && view.thread !== undefined && view.thread === session.mission?.part;
    if (!session.unread || !(isThread || isPageOf(session.id))) return;
    const alreadyShown = sameView(before, view);
    const covered = (alreadyShown && wasBehind) || isCovered(view);
    if (alreadyShown && !covered && !latestVisible.get(session.id)?.()) return;
    openedUnread = { id: session.id, visit: placeVisit() };
    deferredReads.set(session.id, { visit: placeVisit(), session });
    if (!covered) markVisible(source, session.id);
  };
  visitSession(source, session.id, shown, show);
}

/** Opens the page of a session as `openSession` opens a session. */
export const openSessionPage = (source: SessionSource, session: Session, onShown?: () => void) =>
  openSession(source, session, onShown, showSessionPage);
