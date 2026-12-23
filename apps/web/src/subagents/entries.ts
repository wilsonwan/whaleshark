import { plainText } from "../git/paths";
import {
  openSession,
  sessionTitle,
  stateText,
  type Session,
  type SessionSource,
} from "../sessions";
import type { SubagentItem } from "../timeline/model";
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

/** The subagents of a session: those that wait for the person, those that run, then the rest. */
export function subagentEntries(
  { children, tasks }: { children: readonly Session[]; tasks: readonly SubagentItem[] },
  source: SessionSource,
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
      name: plainText(item.description || (item.name ?? "Subagent")),
      state: item.status,
      says: taskWords[item.status],
      open: () => showTask(item.id),
    })),
  ].sort((a, b) => places[a.state] - places[b.state]);
}
