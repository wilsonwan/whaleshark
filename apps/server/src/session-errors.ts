import { errorCode, type PermissionMode } from "@whaleshark/protocol";
import { handoverOpening } from "./handover.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SwitchKind } from "./live-session.ts";

export function changeInProgress() {
  return new MethodError(errorCode.sessionBusy, "Another change to this session is in progress.");
}

export function busySubagents() {
  return new MethodError(
    errorCode.sessionBusy,
    "Wait for subagents to finish, or stop them, before switching.",
  );
}

export class SwitchFailed extends MethodError {
  constructor() {
    super(errorCode.agentUnavailable, "Whaleshark could not switch the agent. Try again.");
  }
}

export const trustChangedReason = "the trust of its project changed";

/** The error of a turn cut by a mode switch that finished after the server gave up on it. */
export const lateSwitchText =
  "The agent switched its mode after the server gave up waiting for it, so the agent was closed. Send the message again.";

/** The error of a turn cut by a model switch that finished after the server gave up on it. */
export const lateModelSwitchText =
  "The agent switched its model after the server gave up waiting for it, so the agent was closed. Send the message again.";

export const lateSwitch: Record<SwitchKind, { reason: string; text: string }> = {
  mode: { reason: "its mode switch finished after the server gave up on it", text: lateSwitchText },
  model: {
    reason: "its model switch finished after the server gave up on it",
    text: lateModelSwitchText,
  },
};

export function modelTarget(model: string | null, thinkingLevel: string | null): string {
  if (model === null) return "the agent's default model";
  return thinkingLevel === null
    ? `the model ${model}`
    : `the model ${model} at the thinking level ${thinkingLevel}`;
}

export function modeNotOffered(agent: string, mode: PermissionMode): string {
  return `The agent ${quote(agent, 64)} does not offer the mode ${mode}`;
}

export function unavailablePullRequestText() {
  return new MethodError(
    errorCode.unsupported,
    "This agent cannot write a pull request title and description.",
  );
}

export function errorKind(error: unknown): string {
  for (const kind of [
    TypeError,
    RangeError,
    ReferenceError,
    SyntaxError,
    URIError,
    EvalError,
    Error,
  ])
    if (error instanceof kind) return kind.name;
  return typeof error;
}

export function diagnostic(text: string): string {
  return text.includes(handoverOpening) ? "The agent could not complete the request." : text;
}

export function describe(error: unknown): string {
  return diagnostic(error instanceof Error ? error.message : String(error));
}
