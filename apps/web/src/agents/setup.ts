import {
  agentSetupSchema,
  maxActiveSetups,
  maxSetupTextBytes,
  setupCommandSchema,
  setupLineSchema,
  type EventData,
  type SetupRun,
} from "@whaleshark/protocol";
import type { Agent, AgentState } from "../sessions";

export const states: Record<AgentState, string> = {
  ready: "Ready",
  missing: "Not installed",
  outdated: "Needs an update",
  "signed-out": "Signed out",
  unknown: "Unknown",
};

export function stateWords(agent: Pick<Agent, "state" | "signInUnknown">): string {
  return agent.state === "ready" && agent.signInUnknown ? "Installed" : states[agent.state];
}

export type Action = SetupRun["action"];
export type Output = EventData<"agents.setupOutput">;

export function optionalUpdate(agent: Agent) {
  return (agent.state === "ready" || agent.state === "signed-out") && agent.release?.newer === true;
}

export function updating(agent: Agent) {
  return agent.state === "outdated" || optionalUpdate(agent);
}

export function versionPair(agent: Agent) {
  return agent.release?.latestVersion && agent.version
    ? `Installed ${agent.version} · Latest ${agent.release.latestVersion}`
    : agent.version;
}

export function offers(agent: Agent) {
  const parsed = agentSetupSchema.safeParse(agent.setup);
  const setup = parsed.success ? parsed.data : null;
  return {
    install:
      agent.state === "missing" || updating(agent) || agent.state === "unknown"
        ? setup?.install
        : null,
    signIn: agent.state !== "missing" && agent.state !== "outdated" ? setup?.signIn : null,
  };
}

/** What the agent says of its state, or null where the state and its Sign in button say it all. */
export function explanation(agent: Agent) {
  return agent.state === "signed-out" && offers(agent).signIn ? null : agent.message;
}

export function unattended(agent: Agent) {
  return agent.setup?.install?.unattended === true;
}

export function titleFor(agent: Agent, action: Action) {
  if (action === "signIn") return `Sign in to ${agent.name}`;
  return `${updating(agent) ? "Update" : "Install"} ${agent.name}`;
}

export function preview(agent: Agent, action: Action, provider: string) {
  const offer = offers(agent)[action];
  if (!offer?.command) return null;
  const required = "provider" in offer && offer.provider;
  const command =
    required && provider ? offer.command.replace("<provider>", () => provider) : offer.command;
  const valid =
    (!required || /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(provider)) &&
    setupCommandSchema.safeParse(command).success;
  return {
    command,
    docs: offer.docs,
    required,
    params: valid ? { agent: agent.id, action, ...(required && { provider }) } : null,
  };
}

export function validLine(text: string) {
  return setupLineSchema.safeParse(text).success;
}

/** `queues` is whether the server makes an install wait for the one before it. */
export function blocked(runs: readonly SetupRun[], agent: string, action: Action, queues: boolean) {
  if (runs.some((run) => run.agent === agent)) return "This agent already has a setup running.";
  if (action === "install" && runs.some((run) => run.action === "install"))
    return queues ? null : "Wait for the other installation to finish.";
  if (runs.filter((run) => !run.waiting).length >= maxActiveSetups)
    return "Four setups are running. Wait for one to finish.";
  return null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function append(previous: string, output: Pick<Output, "replace" | "text">) {
  const text =
    (output.replace ? previous.slice(0, previous.lastIndexOf("\n") + 1) : previous) + output.text;
  if (text.length * 3 <= maxSetupTextBytes) return text;
  const bytes = encoder.encode(text);
  if (bytes.length <= maxSetupTextBytes) return text;
  let start = bytes.length - maxSetupTextBytes;
  while ((bytes[start]! & 0xc0) === 0x80) start++;
  return decoder.decode(bytes.subarray(start));
}
