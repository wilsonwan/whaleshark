import { plainText } from "../git";
import {
  openSession,
  sessionOn,
  sessionTitle,
  stateText,
  type Session,
  type SessionSource,
} from "../sessions";
import type { SubagentItem } from "../timeline";
import { activeSubagent } from "./list";
import { showTask } from "./shown-task";

export type SubagentState = "asks" | "running" | "done" | "failed" | "stopped";

export interface SubagentEntry {
  key: string;
  name: string;
  state: SubagentState;
  /** The state in words. */
  says: string;
  open: () => void;
}

const places: Record<SubagentState, number> = {
  asks: 0,
  running: 1,
  done: 2,
  failed: 2,
  stopped: 2,
};

function sessionState(session: Session): SubagentState {
  if (session.state === "needs-you") return "asks";
  if (activeSubagent(session)) return "running";
  if (session.state === "error") return "failed";
  return session.state === "stopped" ? "stopped" : "done";
}

const taskWords: Record<SubagentItem["status"], string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

/** What a subagent on another computer is called is its title, and its description is the agent. */
export const taskName = ({ on, name, description, task, model }: SubagentItem) =>
  plainText((on || model === description ? name : description) || name || task || "Subagent");

/** Shows a subagent where all that it did can be read: its session, or its line. */
export function openTask(source: SessionSource, item: SubagentItem, showLine = showTask) {
  const { session } = sessionOn(source.getState(), item.on);
  if (session) openSession(source, session);
  else showLine(item.id);
}

/**
 * The subagents of a session: those that wait for the person, those that run, then the rest.
 * `showLine` shows one that has no session of its own.
 */
export function subagentEntries(
  { children, tasks }: { children: readonly Session[]; tasks: readonly SubagentItem[] },
  source: SessionSource,
  showLine = showTask,
): SubagentEntry[] {
  return [
    ...children.map((session) => ({
      key: session.id,
      name: sessionTitle(session),
      state: sessionState(session),
      says: stateText(session),
      open: () => openSession(source, session),
    })),
    ...tasks.map((item) => ({
      key: item.id,
      name: taskName(item),
      state: item.status,
      says: taskWords[item.status],
      open: () => openTask(source, item, showLine),
    })),
  ].sort((a, b) => places[a.state] - places[b.state]);
}
