import { createHash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { readId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { currentMode } from "./acp-modes.ts";
import { advertised } from "./acp-opening.ts";
import { isObject } from "./acp-updates.ts";

const count = z.number().int().nonnegative();
const singleCall = z.object({
  numTurns: z.literal(1),
  modelCalls: z.literal(1),
  cacheCreationTokens: z.literal(0),
  cachedReadTokens: count,
  inputTokens: count,
  outputTokens: count,
  reasoningTokens: count,
  totalTokens: count,
});

export const grok: AcpHooks = {
  id: "grok",
  name: "Grok Build",
  program: { file: "grok" },
  minimumVersion: "grok",
  args: ["agent", "--no-leader", "stdio"],
  modes: { ask: "default" },
  promptTokens(result, sessionId) {
    if (!isObject(result) || result.stopReason !== "end_turn" || !isObject(result._meta)) return;
    const meta = result._meta;
    if ("sessionId" in meta && meta.sessionId !== sessionId) return;
    const parsed = singleCall.safeParse(meta.usage);
    if (!parsed.success) return;
    const { inputTokens, outputTokens, cachedReadTokens, reasoningTokens, totalTokens } =
      parsed.data;
    if (
      inputTokens + outputTokens !== totalTokens ||
      cachedReadTokens > inputTokens ||
      reasoningTokens > outputTokens
    )
      return;
    return {
      model: modelIdSchema.safeParse(meta.modelId).data ?? null,
      input: inputTokens - cachedReadTokens,
      cacheRead: cachedReadTokens,
      cacheWrite: 0,
      output: outputTokens,
      reasoning: reasoningTokens,
    };
  },
  hiddenCommands: ["always-approve", "yolo", "auto", "permissions", "permission-mode"],
  untrusted: "refuse",
  modeAllowed: (mode, _options, confirmed) => mode === "ask" && confirmed === true,
  opening: {
    metadata: (id) => ({
      yoloMode: false,
      autoMode: false,
      "x.ai/hooks": { SessionStart: [{ hookCallbackIds: [id] }] },
    }),
    evidence(id) {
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
            : "refused";
        }
        if (input.type === "reply") {
          const mode = currentMode(input.result);
          if (mode !== undefined && mode !== "default") return "refused";
          if (
            !isObject(input.result) ||
            ("sessionId" in input.result && input.result.sessionId !== input.sessionId)
          )
            return "refused";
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
              return "refused";
          }
          if (input.method !== "_x.ai/hooks/event") return "ignored";
          const event = input.params;
          if (
            !isObject(event) ||
            event.hookEventName !== "session_start" ||
            event.hookCallbackId !== id ||
            readId(event.permissionMode) !== "default" ||
            !readId(event.sessionId) ||
            (started && started !== event.sessionId)
          )
            return "refused";
          const { sessionId, ...details } = event;
          const digest = createHash("sha256").update(JSON.stringify(details)).digest("hex");
          if (fingerprint && digest !== fingerprint) return "refused";
          fingerprint = digest;
          started = readId(sessionId);
        }
        if (!opened || !started) return "waiting";
        return started === opened ? "accepted" : "refused";
      };
    },
  },
};
