import {
  currentView,
  getHistory,
  sameView,
  showView,
  showViewIn,
  type View,
} from "../history/history";
import { noteSession } from "../palette/recent";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { ownerOf } from "./owner";
import { families, type Families } from "./subagents";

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
export function showSession(source: SessionSource, id: string) {
  const view = { kind: "session", id } as const;
  const tree = families(source.getState()?.sessions);
  const session = tree.directory.get(id);
  const owner = session && ownerOf(session, tree);
  if (!owner) return showView(view);
  const place = placeOf(session, tree)!;
  if (owner.kind === "mission" && owner.session.id === id && !session.mission?.part)
    return showView(place);
  const before = currentView(getHistory());
  const shown = before.kind === "session" ? tree.directory.get(before.id) : undefined;
  if (shown && ownerOf(shown, tree)?.session === owner.session) return showView(view);
  showViewIn(place, view);
}

/** Shows the session view for a session, and marks it read through the source. */
export function openSession(source: SessionSource, session: Session) {
  const view = { kind: "session", id: session.id } as const;
  showSession(source, session.id);
  noteSession(session.id);
  if (session.unread && sameView(currentView(getHistory()), view)) void source.markRead(session.id);
}
