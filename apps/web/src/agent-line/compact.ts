import { agentRunning } from "../sessions/current";
import type { AgentCapabilities } from "../sessions/data";
import type { Session } from "../sessions/model";

/** A session can compact when its agent offers it, no turn runs and the session is not idle. */
export const canCompact = (session: Session, capabilities: AgentCapabilities) =>
  capabilities.compact && !agentRunning(session) && session.state !== "idle";
