import { isDeepStrictEqual } from "node:util";
import type { OpeningHooks } from "../apps/server/src/acp-opening.ts";
import { readInitialize, readId } from "../apps/server/src/acp-answers.ts";
import { grok } from "../apps/server/src/grok.ts";
import { isFields, type CheckResult } from "./claude-code-check.ts";
import type { AcpLogged } from "./acp-check.ts";

export function grokReport(entries: readonly AcpLogged[], session: string): CheckResult[] {
  const paths = new Set<string>();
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
    if (direction === "to" && method === "initialize") {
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
      judge = grok.opening!.evidence("[private]");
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
      if (verdict === "accepted") confirmed = true;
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
    } else if (direction === "to" && method === "session/prompt") {
      if (opening) {
        if (opening.id !== undefined || !opening.reply || !confirmed) valid = false;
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
