import { createHash } from "node:crypto";
import { readId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { currentMode } from "./acp-modes.ts";
import { advertised, type OpeningRefusal } from "./acp-opening.ts";
import { isObject } from "./acp-updates.ts";

export const grok: AcpHooks = {
  id: "grok",
  name: "Grok Build",
  program: { file: "grok" },
  minimumVersion: "grok",
  args: ["agent", "--no-leader", "stdio"],
  modes: { ask: "default" },
  hiddenCommands: ["always-approve", "yolo", "auto", "permissions", "permission-mode"],
  untrusted: "refuse",
  modeAllowed: (mode, _options, confirmed) => mode === "ask" && confirmed === true,
  opening: {
    metadata: (id) => ({
      yoloMode: false,
      autoMode: false,
      "x.ai/hooks": { SessionStart: [{ hookCallbackIds: [id] }] },
    }),
    evidence(id, refused) {
      const reject = (reason: OpeningRefusal) => {
        refused?.(reason);
        return "refused" as const;
      };
      let policy: string | undefined;
      let started: string | undefined;
      let fingerprint: string | undefined;
      let opened: string | undefined;
      return (input) => {
        if (input.type === "initialize") {
          const result = input.result;
          if (
            !isObject(result) ||
            !isObject(result._meta) ||
            result._meta.defaultAuthMethodId !== "cached_token" ||
            !advertised(result, "cached_token")
          )
            return "signed-out";
          const caps = result.agentCapabilities;
          return isObject(caps) && isObject(caps._meta) && isObject(caps._meta["x.ai/hooks"])
            ? "waiting"
            : reject("missing");
        }
        if (input.type === "reply") {
          const mode = currentMode(input.result);
          if (mode !== undefined && mode !== "default") return reject("mode-other");
          if (
            !isObject(input.result) ||
            ("sessionId" in input.result && input.result.sessionId !== input.sessionId)
          )
            return reject("mismatch");
          opened = input.sessionId;
        } else {
          if (
            input.method === "session/update" &&
            opened &&
            isObject(input.params) &&
            input.params.sessionId === opened
          ) {
            const update = input.params.update;
            if (
              isObject(update) &&
              update.sessionUpdate === "current_mode_update" &&
              update.currentModeId !== "default"
            )
              return reject("mode-other");
          }
          if (input.method !== "_x.ai/hooks/event") return "ignored";
          const event = input.params;
          if (
            !isObject(event) ||
            !readId(event.hookCallbackId) ||
            !readId(event.sessionId) ||
            !readId(event.permissionMode)
          )
            return reject("malformed");
          if (event.hookEventName !== "session_start" || event.hookCallbackId !== id)
            return reject("mismatch");
          if (started && started !== event.sessionId) return reject("differing");
          policy = readId(event.permissionMode);
          const { sessionId, ...details } = event;
          const digest = createHash("sha256").update(JSON.stringify(details)).digest("hex");
          if (fingerprint && digest !== fingerprint) return reject("differing");
          fingerprint = digest;
          started = readId(sessionId);
          if (policy !== "default" && policy !== "auto") return reject("mode-other");
          if (policy === "auto" && !opened) return "wait-without-writing";
        }
        if (!opened || !started) return "waiting";
        if (started !== opened) return reject("mismatch");
        return policy === "auto" ? reject("mode-auto") : "accepted";
      };
    },
  },
};
