import { currentView, getHistory, placeVisit, sameView, type View } from "../history";
import { getLayout } from "../layout";
import type { SessionSource } from "./data";
import type { Session } from "./model";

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
  const opened = deferredReads.get(id);
  deferredReads.delete(id);
  return opened?.visit === placeVisit() ? opened : undefined;
}

export function clearOpeningRead(id: string) {
  deferredReads.delete(id);
}

function markVisible(source: SessionSource, id: string) {
  if (!document.hasFocus()) return;
  const opened = takeOpeningRead(id);
  if (opened) {
    const current = source.getState()?.sessions.find((row) => row.id === id);
    if (current?.unread && sameUnreadMark(opened.session, current))
      void readMark(source, opened.session);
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

/**
  Marks a session that the person opens as read, at once or when they can see it. Call it before
  the view of the session shows, and call what it returns once that shows. One that was open already
  is marked only while its end is on the screen. `isCovered` says whether a view hides the session.
*/
export function opening(
  source: SessionSource,
  session: Session,
  isCovered: (view: View) => boolean,
) {
  const before = currentView(getHistory());
  const wasBehind = before.kind === "mission" ? isCovered(before) : getLayout().state.sidebarOver;
  return () => {
    if (!session.unread) return;
    const view = currentView(getHistory());
    const alreadyShown = sameView(before, view);
    const covered = (alreadyShown && wasBehind) || isCovered(view);
    if (alreadyShown && !covered && !latestVisible.get(session.id)?.()) return;
    openedUnread = { id: session.id, visit: placeVisit() };
    deferredReads.set(session.id, { visit: placeVisit(), session });
    if (!covered) markVisible(source, session.id);
  };
}
