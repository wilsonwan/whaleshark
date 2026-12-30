import { showSidebar } from "../layout/layout";
import { families } from "./subagents";
import { openedSession } from "./current";
import { ownerOf } from "./owner";
import { applicable } from "./selection";
import type { Outcome } from "./project-actions";
import { chooseTime, type SnoozeUntil } from "./snooze-times";

export type OpenSessionAction = "archive" | "snooze" | "pin";

interface Handler {
  /**
    Acts as the row menu of the session does: asking first and offering Undo. `pin` also unpins.
    A dialog it opens gives the focus back to `invoker`.
  */
  act: (
    id: string,
    action: OpenSessionAction | "suggest" | "wake" | "unarchive",
    until?: SnoozeUntil,
    invoker?: HTMLElement | null,
  ) => void;
}

let handler: Handler | null = null;

/** Lets the session lists act for the open session. The returned function withdraws the handler. */
export function provideOpenSessionActions(next: Handler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

export function canActOnOpenSession(action: OpenSessionAction): boolean {
  const opened = openedSession();
  if (!handler || !opened) return false;
  const tree = families(opened.source.getState()?.sessions);
  if (action !== "archive" && ownerOf(opened.session, tree)) return false;
  return applicable(action, [opened.session], tree, Date.now()).length > 0;
}

export function actOnOpenSession(
  action: OpenSessionAction,
  until?: SnoozeUntil,
  invoker?: HTMLElement | null,
) {
  const opened = openedSession();
  if (!handler || !opened || !canActOnOpenSession(action)) return;
  actAsRow(opened.session.id, action, until, invoker);
}

/** Acts on a session as its row menu does, showing the sidebar so its Undo can be reached. */
export function actAsRow(
  id: string,
  action: OpenSessionAction | "suggest" | "wake" | "unarchive",
  until?: SnoozeUntil,
  invoker?: HTMLElement | null,
) {
  if (until !== chooseTime) showSidebar();
  handler?.act(id, action, until, invoker);
}

/** Shows the sidebar, which holds the notice of a failed action, when the action fails. */
export function showingFailure(call: () => Promise<Outcome<void>>) {
  return async () => {
    const outcome = await call();
    if (!outcome.ok) showSidebar();
    return outcome;
  };
}
