import { isDeepStrictEqual } from "node:util";
import { readId } from "../apps/server/src/acp-answers.ts";
import { grok } from "../apps/server/src/grok.ts";
import { isFields, type CheckResult } from "./claude-code-check.ts";
import type { AcpLogged } from "./acp-check.ts";

export function grokReport(entries: readonly AcpLogged[], session: string): CheckResult[] {
  const paths = new Set<string>();
  let active: string | undefined;
  let opening: { id: unknown; path: string; reply?: string; start?: string } | undefined;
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
    if (direction === "to" && method === "initialize") {
      init = id;
      active = undefined;
      advertised = false;
      if (opening) valid = false;
    } else if (direction === "from" && init !== undefined && id === init && !method) {
      init = undefined;
      if (!isFields(result)) continue;
      advertised = grok.opening!.evidence("")({ type: "initialize", result }) === "waiting";
      if (Array.isArray(result.authMethods))
        for (const item of result.authMethods.slice(0, 50))
          if (
            isFields(item) &&
            typeof item.id === "string" &&
            ["cached_token", "grok.com", "oidc", "xai.api_key"].includes(item.id)
          )
            methods.add(item.id);
      const caps = result.agentCapabilities;
      if (isFields(caps)) {
        if (caps.loadSession === true) capabilities.add("load");
        if (isFields(caps.sessionCapabilities) && isFields(caps.sessionCapabilities.resume))
          capabilities.add("resume");
        if (isFields(caps.mcpCapabilities) && caps.mcpCapabilities.http === true)
          capabilities.add("HTTP MCP");
        if (isFields(caps.promptCapabilities) && caps.promptCapabilities.image === true)
          capabilities.add("images");
      }
    } else if (
      direction === "to" &&
      (method === "session/new" || method === "session/load" || method === "session/resume")
    ) {
      if (
        !advertised ||
        opening ||
        active ||
        !Number.isSafeInteger(id) ||
        !isDeepStrictEqual(params._meta, grok.opening!.metadata("[private]")) ||
        (method === "session/new"
          ? conversation !== undefined
          : !conversation || conversation !== params.sessionId)
      )
        valid = false;
      opening = {
        id,
        path: method,
        reply: method === "session/new" ? undefined : readId(params.sessionId),
      };
    } else if (direction === "from" && method === "_x.ai/hooks/event") {
      if (
        !opening ||
        opening.start !== undefined ||
        id !== undefined ||
        params.hookEventName !== "session_start" ||
        params.permissionMode !== "default" ||
        params.hookCallbackId !== "[private]" ||
        !readId(params.sessionId)
      )
        valid = false;
      else opening.start = readId(params.sessionId);
    } else if (opening && direction === "from" && !method && id === opening.id) {
      if (!isFields(result)) valid = false;
      else if (opening.path === "session/new") opening.reply = readId(result.sessionId);
      opening.id = undefined;
    } else if (direction === "to" && method === "session/prompt") {
      if (opening) {
        if (opening.id !== undefined || !opening.reply || opening.start !== opening.reply)
          valid = false;
        active = opening.reply;
        conversation = active;
        paths.add(opening.path);
        opening = undefined;
      }
      if (!active || params.sessionId !== active) valid = false;
    }
  }
  const passed = valid && !opening && paths.has("session/new") && paths.size > 1;
  return [
    {
      name: "Grok Build opening evidence",
      passed,
      reason: passed
        ? "_x.ai/hooks/event, hookEventName session_start, permissionMode default"
        : "missing or mismatched session start",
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
      passed: true,
      skipped: !paths.has(name),
      reason: paths.has(name) ? "observed" : "unchecked",
    })),
    {
      name: "Saved automatic policies",
      passed: true,
      skipped: true,
      reason:
        "Settings are never inspected. Repeat with an existing automatic policy to check its override.",
    },
  ];
}
