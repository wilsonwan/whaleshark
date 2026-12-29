import type { ItemContent, SessionState } from "@whaleshark/protocol";

type FailureCode =
  | "agent_exited"
  | "agent_failed"
  | "agent_not_started"
  | "conversation_gone"
  | "signed_out"
  | "untrusted_project"
  | "usage_limit";

/** What stopped a turn when the person did not: the pause of its project, or a new start of its agent. */
export type StoppedBy = "pause" | "restart";

export type TurnOutcome =
  | { kind: "done" }
  /** It failed, as the adapter reported, or the agent could not start or ended during it. */
  | {
      kind: "failed";
      error: string;
      limit?: { resetsAt: number | null };
      signedOut?: { words: string | null };
      untrusted?: true;
      why?: string;
      /** What failed, for the record. */
      code?: FailureCode;
    }
  /** The user stopped it, unless `by` says what did. */
  | { kind: "stopped"; by?: StoppedBy }
  /** The agent ended it after an interrupt the user did not ask for. */
  | { kind: "interrupted" };

export function settlement(outcome: TurnOutcome): { turnEnd?: ItemContent; state: SessionState } {
  switch (outcome.kind) {
    case "done":
      return { state: "done" };
    case "failed":
      return {
        turnEnd: {
          kind: "turn-end",
          outcome: "failed",
          error: outcome.error,
          ...(outcome.limit && { limit: outcome.limit }),
          ...(outcome.signedOut && { signedOut: outcome.signedOut }),
          ...(outcome.untrusted && { untrusted: outcome.untrusted }),
          ...(outcome.why && { why: outcome.why }),
        },
        state: "error",
      };
    case "stopped":
      return {
        turnEnd: {
          kind: "turn-end",
          outcome: "stopped",
          ...(outcome.by && { stoppedBy: outcome.by }),
        },
        state: "stopped",
      };
    case "interrupted":
      return { turnEnd: { kind: "turn-end", outcome: "interrupted" }, state: "stopped" };
  }
}

export function failureCode(outcome: Extract<TurnOutcome, { kind: "failed" }>): FailureCode {
  if (outcome.limit) return "usage_limit";
  if (outcome.signedOut) return "signed_out";
  return outcome.code ?? "agent_failed";
}
