import { currentView, getHistory, sameView, showView } from "../history/history";
import { noteSession } from "../palette/recent";
import type { SessionSource } from "./data";
import type { Session } from "./model";

/** Shows the session view for a session, and marks it read through the source. */
export function openSession(source: SessionSource, session: Session) {
  const view = { kind: "session", id: session.id } as const;
  showView(view);
  noteSession(session.id);
  if (session.unread && sameView(currentView(getHistory()), view)) void source.markRead(session.id);
}
