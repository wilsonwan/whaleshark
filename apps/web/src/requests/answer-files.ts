import { answerAttachmentsFeature } from "@whaleshark/protocol";
import { useCapabilities } from "../new-session";
import { type AgentCapabilities, useConnection, useSource } from "../sessions";

/** What the agent takes with an answer. Undefined when the computer takes no files with one. */
export function useAnswerCapabilities(agent: string): AgentCapabilities | undefined {
  const status = useConnection();
  const capabilities = useCapabilities(useSource(), agent);
  return status.source === "server" &&
    status.state.state === "connected" &&
    status.state.features.includes(answerAttachmentsFeature)
    ? capabilities
    : undefined;
}
