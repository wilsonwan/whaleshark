import { runningBackground } from "@whaleshark/protocol";
import type { Missions } from "./mission-store";
import { moving, type Session } from "./model";
import { families, runningBelow } from "./subagents";

export function restartBlock(
  session: Session,
  sessions: readonly Session[] | undefined,
  missions?: Missions,
  runningAway = false,
) {
  if (session.archivedAt !== null) return "Unarchive this session first.";
  const tree = families(sessions);
  const mission = session.mission ?? tree.paths.get(session.id)?.parents.at(-1)?.mission;
  const project = mission && missions?.missions().rows.get(mission.id)?.data;
  if (project?.archivedAt != null) return "Unarchive this project first.";
  if (project?.pausedAt != null) return "Resume this project first.";
  if (moving(session)) return "Wait for the move to finish.";
  if (session.state === "needs-you") return "Answer the open request first.";
  if (session.state === "working" || session.hold) return "Wait for the agent to finish.";
  if (session.unconfirmedCommands || runningBackground(session).length)
    return "Wait for background work to finish.";
  if (
    session.hasRunningSubagents ||
    runningAway ||
    runningBelow(tree, session.id).length ||
    tree.descendants.get(session.id)?.some((child) => child.hasRunningSubagents)
  )
    return "Wait for subagents to finish.";
}
