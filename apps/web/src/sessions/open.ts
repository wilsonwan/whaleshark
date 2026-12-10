import { showView } from "../history/history";
import type { SessionSource } from "./data";
import type { Session } from "./model";

/** Shows the session view for a session, and marks it read through the source. */
export function openSession(source: SessionSource, session: Session) {
  showView({ kind: "session", id: session.id });
  if (session.unread) void source.markRead(session.id);
}
