import {
  currentView,
  getHistory,
  sameView,
  showView,
  showViewIn,
  viewVisit,
  type View,
} from "../history/history";
import { getLayout, sessionCovered } from "../layout";
import { noteSession } from "../palette/recent";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { ownerOf } from "./owner";
import { families, type Families } from "./subagents";

export { subscribeHistory, viewVisit } from "../history/history";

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
 * Shows the view of a session. Back from one of an automation or of a project leads to that, and
 * the coordinator of a project shows as the project itself.
 */
export function showSession(source: SessionSource, id: string, onShown?: () => void) {
  const view = { kind: "session", id } as const;
  const tree = families(source.getState()?.sessions);
  const session = tree.directory.get(id);
  const owner = session && ownerOf(session, tree);
  if (!owner) return showView(view, onShown);
  const place = placeOf(session, tree)!;
  if (owner.kind === "mission" && owner.session.id === id && !session.mission?.part)
    return showView(place, onShown);
  const before = currentView(getHistory());
  const shown = before.kind === "session" ? tree.directory.get(before.id) : undefined;
  if (shown && ownerOf(shown, tree)?.session === owner.session) return showView(view, onShown);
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

const deferredReads = new Map<string, { visit: number; session: Session }>();

function takeOpeningRead(id: string) {
  const opening = deferredReads.get(id);
  deferredReads.delete(id);
  return opening?.visit === viewVisit() ? opening : undefined;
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

export function visitSession(source: SessionSource, id: string, onShown: () => void) {
  showSession(source, id, () => {
    noteSession(id);
    onShown();
  });
}

/** Shows the session view for a session, and marks it read through the source. */
export function openSession(source: SessionSource, session: Session, onShown?: () => void) {
  const view = { kind: "session", id: session.id } as const;
  const alreadyShown = sameView(currentView(getHistory()), view);
  const behindSidebar = alreadyShown && getLayout().state.sidebarOver;
  visitSession(source, session.id, () => {
    onShown?.();
    if (!session.unread || !sameView(currentView(getHistory()), view)) return;
    const covered = behindSidebar || sessionCovered();
    if (alreadyShown && !covered && !latestVisible.get(session.id)?.()) return;
    deferredReads.set(session.id, { visit: viewVisit(), session });
    if (!covered) markVisible(source, session.id);
  });
}
