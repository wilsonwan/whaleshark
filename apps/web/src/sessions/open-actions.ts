import { showSidebar } from "../layout/layout";
import { families } from "./subagents";
import { openedSession } from "./current";
import { applicable } from "./selection";

export type OpenSessionAction = "archive" | "snooze";

interface Handler {
  /** Archives or snoozes the session as its row menu does: asking first and offering Undo. */
  act: (id: string, action: OpenSessionAction, until?: number) => void;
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
  return applicable(action, [opened.session], tree, Date.now()).length > 0;
}

/** Archives or snoozes the open session, showing the sidebar so its Undo can be reached. */
export function actOnOpenSession(action: OpenSessionAction, until?: number) {
  const opened = openedSession();
  if (!handler || !opened || !canActOnOpenSession(action)) return;
  showSidebar();
  handler.act(opened.session.id, action, until);
}
