import type { Session } from "./model";
import { ownerOf } from "./owner";
import { agentRunning } from "./running";
import { listFamilies, type Families } from "./subagents";

/**
  The session of a run of an automation that this one is, or is a subagent of. Undefined for one of
  the person's sessions, and those are also the runs the person keeps in the list.
*/
export function runOf(session: Session, tree: Families): Session | undefined {
  const owner = ownerOf(session, tree);
  return owner?.kind === "automation" ? owner.session : undefined;
}

export type RunState = "needs-you" | "working";

/** Whether a session, or one below it, waits for the person or else works. */
export function runState(session: Session, tree: Families): RunState | undefined {
  const members = [session, ...(tree.descendants.get(session.id) ?? [])];
  if (members.some((row) => row.state === "needs-you")) return "needs-you";
  return members.some((row) => agentRunning(row) || row.hold) ? "working" : undefined;
}

/** The runs that wait or work, those that wait first. The ones kept in the list are left out. */
export function openRuns(rows: readonly Session[] = []) {
  const tree = listFamilies(rows);
  return rows
    .flatMap((session) => {
      const state = runOf(session, tree) === session ? runState(session, tree) : undefined;
      return state ? [{ session, state }] : [];
    })
    .sort((a, b) => Number(b.state === "needs-you") - Number(a.state === "needs-you"));
}
