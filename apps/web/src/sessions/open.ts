import { currentView, getHistory, sameView, showView, showViewIn } from "../history/history";
import { noteSession } from "../palette/recent";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { runOf } from "./runs";
import { families } from "./subagents";

/** Shows the view of a session. Back from one of an automation leads to that automation. */
export function showSession(source: SessionSource, id: string) {
  const view = { kind: "session", id } as const;
  const tree = families(source.getState()?.sessions);
  const runAt = (at: string) => {
    const session = tree.directory.get(at);
    return session && runOf(session, tree);
  };
  const run = runAt(id);
  const before = currentView(getHistory());
  if (!run || (before.kind === "session" && runAt(before.id) === run)) return showView(view);
  showViewIn({ kind: "schedules", machine: run.machine, id: run.automation }, view);
}

/** Shows the session view for a session, and marks it read through the source. */
export function openSession(source: SessionSource, session: Session) {
  const view = { kind: "session", id: session.id } as const;
  showSession(source, session.id);
  noteSession(session.id);
  if (session.unread && sameView(currentView(getHistory()), view)) void source.markRead(session.id);
}
