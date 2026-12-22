import { agentRunning } from "../sessions/current";
import type { AgentCapabilities, Session } from "../sessions";

export const canCompact = (session: Session, capabilities: AgentCapabilities) =>
  capabilities.compact && !agentRunning(session) && session.state !== "idle";
