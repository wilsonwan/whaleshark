import { isDeepStrictEqual } from "node:util";
import {
  refusalReasons,
  type OpeningHooks,
  type OpeningRefusal,
} from "../apps/server/src/acp-opening.ts";
import { readInitialize, readId } from "../apps/server/src/acp-answers.ts";
import { grok } from "../apps/server/src/grok.ts";
import { isFields } from "./claude-code-check.ts";
import type { Verdict } from "./acp-conversation-check.ts";
import type { AcpLogged } from "./acp-check.ts";

export function refusedOpening(entries: readonly AcpLogged[], session: string) {
  return entries.some(
    (entry) =>
      entry.session === session &&
      entry.direction === "from" &&
      entry.message.reopen === false &&
      refusalReasons.some((reason) => reason === entry.message.refusal),
  );
}

export function grokReport(
  entries: readonly AcpLogged[],
  session: string,
  requireContinuation = true,
): Verdict[] {
  const paths = new Map<string, string>();
  const failed = new Map<string, OpeningRefusal>();
  let reopening = false;
  let reopened: string | undefined;
  let failure: OpeningRefusal | undefined;
  let active: string | undefined;
  let opening: { id: unknown; path: string; reply?: string } | undefined;
  let judge: ReturnType<OpeningHooks["evidence"]> | undefined;
  let confirmed = false;
  let initialized: ReturnType<typeof readInitialize>;
  let conversation: string | undefined;
  let init: unknown;
  let advertised = false;
  let valid = true;
  const methods = new Set<string>();
  const capabilities = new Set<string>();
  for (const entry of entries) {
    if (entry.session !== session) continue;
    const { message, direction } = entry;
    const { method, id, result } = message;
    const params = isFields(message.params) ? message.params : {};
    const refusal = refusalReasons.find((reason) => reason === message.refusal);
    if (direction === "from" && refusal) {
      if (
        message.reopen === true &&
        refusal === "mode-auto" &&
        opening?.path === "session/new" &&
        opening.reply &&
        opening.id === undefined &&
        !confirmed &&
        !reopening
      ) {
        conversation = opening.reply;
        reopening = true;
        advertised = false;
        paths.set(opening.path, "request answered (mode-auto, reopening)");
      } else {
        failure = refusal;
        if (opening) failed.set(opening.path, refusal);
        valid = false;
      }
      opening = undefined;
      judge = undefined;
    } else if (direction === "to" && method === "initialize") {
      init = id;
      active = undefined;
      advertised = false;
      initialized = undefined;
      confirmed = false;
      judge = undefined;
      if (opening) valid = false;
    } else if (direction === "from" && init !== undefined && id === init && !method) {
      init = undefined;
      if (!isFields(result)) continue;
      initialized = readInitialize(result);
      advertised =
        initialized?.protocolVersion === 1 &&
        grok.opening!.evidence("")({ type: "initialize", result }) === "waiting";
      if (Array.isArray(result.authMethods))
        for (const item of result.authMethods.slice(0, 50))
          if (
            isFields(item) &&
            typeof item.id === "string" &&
            ["cached_token", "grok.com", "oidc", "xai.api_key"].includes(item.id)
          )
            methods.add(item.id);
      const caps = initialized?.facts;
      if (caps) {
        if (caps.load) capabilities.add("load");
        if (caps.resume) capabilities.add("resume");
        if (caps.mcp.http) capabilities.add("HTTP MCP");
        if (caps.prompt.image) capabilities.add("images");
      }
    } else if (
      direction === "to" &&
      (method === "session/new" || method === "session/load" || method === "session/resume")
    ) {
      if (
        !advertised ||
        (method === "session/resume" && !initialized?.facts.resume) ||
        (method === "session/load" && !initialized?.facts.load) ||
        opening ||
        active ||
        !Number.isSafeInteger(id) ||
        !isDeepStrictEqual(params._meta, grok.opening!.metadata("[private]")) ||
        (method === "session/new"
          ? conversation !== undefined
          : !conversation || conversation !== params.sessionId)
      )
        valid = false;
      paths.set(method, "failed (missing)");
      judge = grok.opening!.evidence("[private]", (reason) => {
        failure = reason;
      });
      opening = {
        id,
        path: method,
        reply: method === "session/new" ? undefined : readId(params.sessionId),
      };
    } else if (direction === "to" && method === "session/set_mode") {
      valid = false;
    } else if (
      direction === "from" &&
      (method === "_x.ai/hooks/event" || method === "session/update")
    ) {
      const verdict = judge?.({ type: "notification", method, params, early: false });
      if (verdict === "refused" || (method === "_x.ai/hooks/event" && (!judge || id !== undefined)))
        valid = false;
      if (verdict === "accepted") {
        confirmed = true;
        if (opening) paths.set(opening.path, "policy confirmed");
      }
    } else if (
      opening &&
      direction === "from" &&
      !method &&
      id !== undefined &&
      id === opening.id
    ) {
      if (opening.path === "session/new" && isFields(result))
        opening.reply = readId(result.sessionId);
      const verdict = opening.reply && judge?.({ type: "reply", result, sessionId: opening.reply });
      if (!verdict || verdict === "refused") valid = false;
      confirmed = verdict === "accepted";
      opening.id = undefined;
      paths.set(opening.path, confirmed ? "policy confirmed" : "request answered");
    } else if (direction === "to" && method === "session/prompt") {
      if (opening) {
        if (
          opening.id !== undefined ||
          !opening.reply ||
          !confirmed ||
          opening.reply !== params.sessionId
        ) {
          valid = false;
          continue;
        }
        active = opening.reply;
        conversation = active;
        if (reopening) reopened = opening.path;
        paths.set(opening.path, reopened === opening.path ? "prompted (reopen)" : "prompted");
        reopening = false;
        opening = undefined;
      }
      if (!active || params.sessionId !== active) valid = false;
    }
  }
  if (opening && failure) failed.set(opening.path, failure);
  for (const [path, reason] of failed) paths.set(path, "failed (" + reason + ")");
  const passed =
    valid &&
    !opening &&
    !reopening &&
    paths.has("session/new") &&
    (!requireContinuation || paths.size > 1);
  return [
    {
      name: "Grok Build opening evidence",
      passed,
      reason: passed
        ? "_x.ai/hooks/event, hookEventName session_start, permissionMode default"
        : (failure ?? "missing or mismatched session start"),
    },
    {
      name: "Advertised methods and capabilities",
      passed: advertised,
      reason:
        [...methods, ...(advertised ? ["x.ai/hooks"] : []), ...capabilities].join(", ") ||
        "unchecked",
    },
    ...["session/new", "session/resume", "session/load"].map((name) => ({
      name,
      passed:
        paths.get(name)?.startsWith("prompted") === true || (passed && name === "session/new"),
      skipped: !paths.has(name),
      reason: paths.get(name) ?? "not tried",
    })),
    {
      name: "Saved automatic policies",
      passed: false,
      skipped: true,
      reason:
        "Settings are never inspected. Repeat with an existing automatic policy to check its override.",
    },
  ];
}
