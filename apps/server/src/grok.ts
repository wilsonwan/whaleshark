import { grokPlan } from "./usage/cli-plans.ts";
import { catalog } from "./acp-catalog.ts";
import { createHash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { chooseMode, readId } from "./acp-answers.ts";
import type { AcpHooks, AcpSignIn } from "./acp-hooks.ts";
import { currentMode } from "./acp-modes.ts";
import { advertised, type OpeningRefusal } from "./acp-opening.ts";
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

function grokArgs(mode: string, model?: string) {
  return [
    "agent",
    ...(mode === "full-access" ? ["--always-approve"] : []),
    "--no-leader",
    ...(model ? ["--model", model] : []),
    "stdio",
  ];
}

/** The way in that Grok uses by itself: a stored sign-in or an API key. */
function wayIn(reply: unknown): "cached_token" | "xai.api_key" | undefined {
  if (!isObject(reply) || !isObject(reply._meta)) return;
  const method = reply._meta.defaultAuthMethodId;
  if (method !== "cached_token" && method !== "xai.api_key") return;
  return advertised(reply, method) ? method : undefined;
}

function signedIn(reply: unknown): AcpSignIn {
  const way = wayIn(reply);
  return {
    known: way !== undefined,
    ...(way === "xai.api_key" && { note: "Uses an API key." }),
  };
}

export const grok: AcpHooks = {
  id: "grok",
  tools: true,
  uniqueServerName: true,
  listToolsOnce: true,
  initializeSignedIn: signedIn,
  readLimits: grokPlan,
  models: true,
  sessionModelDefaults: true,
  initializeModels(reply, clean) {
    if (!wayIn(reply) || !isObject(reply) || !isObject(reply._meta)) return [];
    const state = reply._meta.modelState;
    if (!isObject(state)) return [];
    return catalog(state.availableModels, state.currentModelId, clean, (row) => ({
      id: row.modelId,
      labelled: true,
      levels:
        isObject(row._meta) && row._meta.supportsReasoningEffort === true
          ? row._meta.reasoningEfforts
          : undefined,
    }));
  },
  name: "Grok Build",
  setup: {
    install: {
      command: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
      docs: "https://docs.x.ai/build/overview",
      update: ["update"],
      windows: { command: "irm https://x.ai/cli/unified/install.ps1 | iex" },
    },
    signIn: { args: ["login", "--device-auth"] },
  },
  program: { file: "grok" },
  minimumVersion: "grok",
  args: grokArgs("auto"),
  modes: { auto: "default", "full-access": "default" },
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
  modeAllowed: (mode, _options, confirmed) =>
    (mode === "auto" || mode === "full-access") && confirmed === true,
  opening: {
    args: (mode) => grokArgs(mode, process.env.WHALESHARK_GROK_CHECK_MODEL),
    metadata: (id, mode) => ({
      ...(mode === "auto" && { yoloMode: false, autoMode: false }),
      "x.ai/hooks": { SessionStart: [{ hookCallbackIds: [id] }] },
    }),
    evidence(id, requested, reported, refused) {
      const reject = (reason: OpeningRefusal) => {
        refused?.(reason);
        return "refused" as const;
      };
      let started: string | undefined;
      let fingerprint: string | undefined;
      let opened: string | undefined;
      let newSession = false;
      let requiresLoad = false;
      return (input) => {
        if (input.type === "initialize") {
          const result = input.result;
          if (!wayIn(result) || !isObject(result)) return "signed-out";
          const caps = result.agentCapabilities;
          return isObject(caps) && isObject(caps._meta) && isObject(caps._meta["x.ai/hooks"])
            ? "waiting"
            : reject("missing");
        }
        if (input.type === "reply") {
          const mode = currentMode(input.result);
          if (
            mode !== "default" &&
            !(
              (mode === "plan" || mode === "ask") &&
              isObject(input.result) &&
              chooseMode({ modes: input.result.modes }, "default") !== undefined
            )
          )
            return reject("mode-other");
          if (
            !isObject(input.result) ||
            ("sessionId" in input.result && input.result.sessionId !== input.sessionId)
          )
            return reject("mismatch");
          opened = input.sessionId;
          newSession = "sessionId" in input.result;
        } else {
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
          const policy = event.permissionMode;
          reported(
            policy === "auto" || policy === "default" || policy === "bypassPermissions"
              ? policy
              : "an unknown policy",
          );
          const { sessionId, ...details } = event;
          const digest = createHash("sha256").update(JSON.stringify(details)).digest("hex");
          if (fingerprint && digest !== fingerprint) return reject("differing");
          fingerprint = digest;
          started = readId(sessionId);
          if (requested === "full-access") {
            requiresLoad = policy === "default" && event.source === "load";
            if (!requiresLoad && policy !== "bypassPermissions") return reject("mode-other");
          } else if (requested !== "auto" || (policy !== "default" && policy !== "auto"))
            return reject("mode-other");
        }
        if (requiresLoad && newSession) return reject("mode-other");
        if (!opened || !started) return "waiting";
        if (started !== opened) return reject("mismatch");
        return "accepted";
      };
    },
  },
};
