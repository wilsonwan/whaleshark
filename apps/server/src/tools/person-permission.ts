import { errorCode } from "@whaleshark/protocol";
import { previewJson } from "../given-secrets.ts";
import { characters, type ToolCall } from "./catalogue.ts";

export const maxPermissionPreview = 16_384;

export class ActionRefused extends Error {
  readonly code: typeof errorCode.notAllowed | typeof errorCode.tooLarge;

  constructor(code: ActionRefused["code"] = errorCode.notAllowed) {
    super("This action is not allowed");
    this.code = code;
  }
}

export interface PersonPermission {
  /** Fires when the call or the turn ends. */
  signal: AbortSignal;
  /** Throws once the turn is over, the mode changed, or the input holds a secret. */
  check: () => void;
  /**
   * Asks the person in the modes `ask` and `accept-edits`, and tells whether it asked. Throws when
   * they refuse.
   */
  approve: (signal?: AbortSignal) => Promise<boolean>;
  scrub: (text: string) => string;
}

/**
 * The rules for a tool that acts where the person can see it, in the turn that runs now. `shown` is
 * what the person reads when they are asked. Undefined without a running turn.
 */
export function personPermission(
  { session, sessions, conversation, signal, scrubGrant }: ToolCall<unknown>,
  {
    tool,
    title,
    reason = null,
    shown,
    command,
  }: {
    tool: string;
    title: string;
    reason?: string | null;
    shown: Record<string, unknown>;
    command?: string;
  },
): PersonPermission | undefined {
  const turn = conversation?.browserTurn(session);
  if (!conversation || !turn) return undefined;
  const active = AbortSignal.any([signal, turn.signal]);
  const preview = previewJson(shown);
  const {
    mode,
    data: { agent },
  } = conversation.session(session);
  const check = () => {
    active.throwIfAborted();
    conversation.checkMode(session, session);
    const current = conversation.session(session);
    const offer = conversation.modes.offered(agent).find((item) => item.mode === mode);
    if (
      !sessions.turnRunning(session) ||
      current.mode !== mode ||
      current.data.agent !== agent ||
      !offer ||
      (offer.enforcedBy !== "agent" && (offer.enforcedBy !== "app" || mode === "auto")) ||
      [preview, command, ...Object.values(shown)].some(
        (value) =>
          typeof value === "string" &&
          (turn.containsSecret(value) || (scrubGrant && scrubGrant(value) !== value)),
      )
    )
      throw new ActionRefused();
  };
  return {
    signal: active,
    check,
    async approve(waiting = active) {
      check();
      if (mode !== "ask" && mode !== "accept-edits") return false;
      if (characters(preview) > maxPermissionPreview) throw new ActionRefused(errorCode.tooLarge);
      const answer = await sessions.askForApproval(
        session,
        {
          kind: "approval",
          title,
          reason,
          subject:
            command === undefined
              ? { kind: "tool", name: tool, input: preview }
              : { kind: "command", command },
          choices: [
            { id: "allow", label: "Allow once", allows: true, reach: "once" },
            { id: "deny", label: "Deny", allows: false },
          ],
        },
        waiting,
      );
      if (!answer.allows) throw new ActionRefused();
      return true;
    },
    scrub: (text) => conversation.scrub(session, scrubGrant?.(text) ?? text),
  };
}
