import { errorCode } from "@whaleshark/protocol";
import { ToolPushError, type ToolPush } from "../forge-write.ts";
import { previewJson } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import { maxResultBytes, type ToolSessions } from "./catalogue.ts";
import type { Conversation } from "./session-tools.ts";

export function pushApproval(
  session: string,
  sessions: ToolSessions,
  conversation: Conversation,
  signal: AbortSignal,
  scrub: (value: string) => string,
): ToolPush & { signal: AbortSignal } {
  const turn = conversation.browserTurn(session);
  if (!turn) throw new ToolPushError(errorCode.notAllowed, "A push requires a running turn.");
  const active = AbortSignal.any([signal, turn.signal]);
  const mode = conversation.checkMode(session, session);
  const check = () => {
    if (
      active.aborted ||
      !sessions.turnRunning(session) ||
      conversation.checkMode(session, session) !== mode
    )
      throw new ToolPushError(
        errorCode.notAllowed,
        "The turn or permission mode changed. Try again.",
      );
  };
  return {
    signal: active,
    check,
    async approve(branch, remote, hooks) {
      check();
      if (mode === "full-access" || hooks?.length === 0) return;
      if (hooks === null)
        throw new ToolPushError(
          errorCode.notAllowed,
          "Cannot show a configured pre-push command as a script path. Nothing was pushed.",
        );
      const input = previewJson({ branch, remote, hooks });
      if (
        Buffer.byteLength(input) > maxResultBytes ||
        [branch, remote, ...hooks].some(
          (value) => !value || /[\p{Cc}\p{Cs}\u2028\u2029]|:\/\/|@[^/\s]+:/u.test(value),
        ) ||
        [branch, remote, ...hooks, input].some(
          (value) => scrub(value) !== value || turn.containsSecret(value),
        )
      )
        throw new ToolPushError(
          errorCode.notAllowed,
          "Cannot safely show the full push hook preview.",
        );
      try {
        const answer = await sessions.askForApproval(
          session,
          {
            kind: "approval",
            title: "Run repository scripts before pushing?",
            reason:
              "These scripts run on the computer hosting this session. Approval applies to this push only.",
            subject: { kind: "tool", name: "pull_request_create", input },
            choices: [
              { id: "allow", label: "Allow once", allows: true, reach: "once" },
              { id: "deny", label: "Do not push", allows: false },
            ],
          },
          active,
        );
        check();
        if (!answer.allows || answer.choice !== "allow")
          throw new ToolPushError(errorCode.notAllowed, "The person declined this push.");
      } catch (error) {
        if (error instanceof ToolPushError) throw error;
        throw new ToolPushError(
          error instanceof MethodError ? error.code : errorCode.notAllowed,
          "Could not get approval to run repository scripts. Nothing was pushed.",
        );
      }
    },
  };
}
