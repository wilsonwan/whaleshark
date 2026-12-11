import { agentRunning } from "../sessions/current";
import type { AgentCapabilities } from "../sessions/data";
import type { Session } from "../sessions/model";

export const canCompact = (session: Session, capabilities: AgentCapabilities) =>
  capabilities.compact && !agentRunning(session) && session.state !== "idle";
