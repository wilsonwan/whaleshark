import { errorCode } from "@whaleshark/protocol";
import { isPermissionMode, permissionModes, startingMode } from "../permissions";
import type { Agent } from "./data";
import { moving, type Session } from "./model";

export function switchBlock(session: Session, startAnew = false) {
  if (moving(session))
    return { code: errorCode.sessionBusy, message: "Wait for the move to finish." };
  if (session.state === "needs-you")
    return { code: errorCode.sessionBusy, message: "Answer the open request before switching" };
  if (session.hold)
    return {
      code: errorCode.sessionBusy,
      message: "An agent holds this session working. Stop it before switching",
    };
  if (session.state === "working")
    return {
      code: errorCode.sessionBusy,
      message: "Wait for the agent to finish, or stop it, before switching",
    };
  if (!startAnew && session.queue.count > 0)
    return {
      code: errorCode.sessionBusy,
      message: "Send or remove the queued messages before switching",
    };
  if (session.worktree?.state === "missing")
    return {
      code: errorCode.worktreeMissing,
      message:
        "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.",
    };
  if (session.worktree?.state === "removed")
    return { code: errorCode.worktreeRemoved, message: "The worktree was removed." };
}

/** Undefined if the server must decide, null if there is no safe mode. */
export function switchMode(
  session: Session,
  agent: Agent,
  find: (id: string) => Session | undefined,
) {
  if (!session.mode || !isPermissionMode(session.mode) || !agent.modes) return;
  const offered = agent.modes.map(({ mode }) => mode);
  if (!offered.every(isPermissionMode)) return;
  let ceiling = permissionModes.indexOf(session.mode);
  let id = session.parent;
  // The server checks up to eight ancestors, the maximum subagentDepth.
  for (let depth = 0; id && depth < 8; depth++) {
    const parent = find(id);
    if (!parent?.mode || !isPermissionMode(parent.mode)) return;
    ceiling = Math.min(ceiling, permissionModes.indexOf(parent.mode));
    id = parent.parent;
  }
  return startingMode(
    offered.filter((mode) => permissionModes.indexOf(mode) <= ceiling),
    session.mode,
  );
}

export const noSwitchMode =
  " offers no mode with this session's permissions or fewer. Change the session's mode first.";
