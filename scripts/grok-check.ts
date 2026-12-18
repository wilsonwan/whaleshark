import { isDeepStrictEqual } from "node:util";
import {
  refusalReasons,
  type OpeningHooks,
  type OpeningRefusal,
} from "../apps/server/src/acp-opening.ts";
import { readInitialize, readId } from "../apps/server/src/acp-answers.ts";
import { grok } from "../apps/server/src/grok.ts";
import { isFields, type CheckView } from "./claude-code-check.ts";
import type { Verdict } from "./acp-conversation-check.ts";
import type { AcpLogged } from "./acp-check.ts";

export function refusedOpening(entries: readonly AcpLogged[], session: string) {
  return entries.some(
    (entry) =>
      entry.session === session &&
      entry.direction === "from" &&
      refusalReasons.some((reason) => reason === entry.message.refusal),
  );
}

export const refusedBeforePrompt = "Whaleshark refused the session before prompting.";

export function grokReport(
  entries: readonly AcpLogged[],
  session: string,
  requireContinuation = true,
  mode: "auto" | "full-access" = "auto",
  switchAfterFirst = false,
): Verdict[] {
  const initialMode = mode;
  const paths = new Map<string, string>();
  const failed = new Map<string, OpeningRefusal>();
  let policy = "no policy";
  const launches: Verdict[] = [];
  let firstPolicy: string | undefined;
  let conversationMode: unknown;
  let selection: unknown;
  let failure: OpeningRefusal | undefined;
  let active: string | undefined;
  let opening: { id: unknown; path: string; reply?: string; source?: "load" } | undefined;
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
      failure = refusal;
      if (
        message.policy === "auto" ||
        message.policy === "default" ||
        message.policy === "bypassPermissions" ||
        message.policy === "an unknown policy"
      )
        policy = message.policy;
      if (opening) failed.set(opening.path, refusal);
      valid = false;
      opening = undefined;
      judge = undefined;
    } else if (direction === "to" && method === "initialize") {
      if (switchAfterFirst && conversation) mode = "full-access";
      init = id;
      active = undefined;
      conversationMode = undefined;
      selection = undefined;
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
        grok.opening!.evidence("", mode, () => {})({ type: "initialize", result }) === "waiting";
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
        !isDeepStrictEqual(params._meta, grok.opening!.metadata("[private]", mode)) ||
        (method === "session/new"
          ? conversation !== undefined
          : !conversation || conversation !== params.sessionId)
      )
        valid = false;
      paths.set(method, "failed (missing)");
      judge = grok.opening!.evidence(
        "[private]",
        mode,
        (reported) => {
          policy = reported;
        },
        (reason) => {
          failure = reason;
        },
      );
      opening = {
        id,
        path: method,
        reply: method === "session/new" ? undefined : readId(params.sessionId),
      };
    } else if (direction === "to" && method === "session/set_mode") {
      if (
        !confirmed ||
        params.sessionId !== (opening?.reply ?? active) ||
        params.modeId !== "default" ||
        !Number.isSafeInteger(id)
      )
        valid = false;
      selection = id;
      conversationMode = undefined;
    } else if (direction === "from" && !method && id !== undefined && id === selection) {
      selection = undefined;
      if (message.error) valid = false;
      if (isFields(result) && isFields(result.modes)) conversationMode = result.modes.currentModeId;
    } else if (
      direction === "from" &&
      (method === "_x.ai/hooks/event" || method === "session/update")
    ) {
      if (
        method === "session/update" &&
        params.sessionId === (opening?.reply ?? active) &&
        isFields(params.update) &&
        params.update.sessionUpdate === "current_mode_update"
      )
        conversationMode = params.update.currentModeId;
      if (opening && method === "_x.ai/hooks/event" && params.source === "load")
        opening.source = params.source;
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
      conversationMode =
        isFields(result) && isFields(result.modes) ? result.modes.currentModeId : undefined;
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
        firstPolicy ??= policy;
        if (opening.path !== "session/new" && opening.source)
          launches.push({
            name: "Launch",
            passed: true,
            reason: `arguments ${mode}, permissionMode ${policy}, source ${opening.source}, admitted`,
          });
        active = opening.reply;
        conversation = active;
        paths.set(opening.path, "prompted");
        opening = undefined;
      }
      if (
        !active ||
        params.sessionId !== active ||
        conversationMode !== "default" ||
        selection !== undefined
      )
        valid = false;
    }
  }
  if (opening && failure) failed.set(opening.path, failure);
  for (const [path, reason] of failed) paths.set(path, "failed (" + reason + ")");
  const passed =
    valid &&
    !opening &&
    paths.has("session/new") &&
    (!requireContinuation || paths.size > 1) &&
    (!switchAfterFirst || mode === "full-access");
  return [
    {
      name: "Grok Build opening evidence",
      passed,
      reason: passed
        ? `arguments ${initialMode}, permissionMode ${firstPolicy}, admitted`
        : (failure ??
          (valid && opening && confirmed
            ? refusedBeforePrompt
            : "missing or mismatched session start")),
    },
    ...launches,
    ...(!passed
      ? [
          {
            name: "Launch",
            passed: false,
            reason: `arguments ${mode}, permissionMode ${policy}, refused`,
          },
        ]
      : []),
    {
      name: "Advertised methods and capabilities",
      passed: advertised,
      reason:
        [...methods, ...(advertised ? ["x.ai/hooks"] : []), ...capabilities].join(", ") ||
        "unchecked",
    },
    ...["session/new", "session/resume", "session/load"].map((name) => ({
      name,
      passed: paths.get(name) === "prompted" || !paths.has(name),
      skipped: !paths.has(name),
      reason: paths.get(name) ?? "not tried",
    })),
    {
      name: "Saved automatic policies",
      passed: true,
      status: "note",
      reason: "settings are never inspected",
    },
  ];
}

export function grokFailure(view: CheckView) {
  if (view.state !== "error") return;
  const end = view.itemsAfter(0).findLast((item) => item.kind === "turn-end");
  if (end?.kind !== "turn-end" || end.outcome !== "failed") return;
  return end.error?.includes("not included in your weekly usage")
    ? "This model is not included in your weekly usage."
    : "Grok Build failed the prompt.";
}

export function grokDependents(
  reason: string,
  approvals: boolean,
  completed: readonly Verdict[],
): Verdict[] {
  const steps = approvals
    ? [
        "approval",
        "denial",
        "approve command",
        "deny command",
        "stop the second session",
        "continue the first session",
        "resume after restart",
      ]
    : [
        "turn 1: a reply",
        "turn 2: a command",
        "turn 3: stop",
        "turn 4: an edit",
        "attachments and a mention",
        "resume after restart",
      ];
  const unsupported = approvals
    ? []
    : [
        "model listing and cleanup",
        "title refinement",
        "model switch",
        "commands",
        "compaction",
        "context",
        "images",
        "files",
        "steering",
        "HTTP MCP tools",
        "relayed MCP servers",
      ];
  const remaining = (name: string) => !completed.some((step) => step.name === name);
  return [
    ...steps
      .filter(remaining)
      .map((name): Verdict => ({ name, passed: false, status: "unverified", reason })),
    ...unsupported.filter(remaining).map((name): Verdict => ({
      name,
      passed: true,
      status: "unsupported",
      reason: "unsupported",
    })),
  ];
}
