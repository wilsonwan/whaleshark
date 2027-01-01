import { createHash } from "node:crypto";
import {
  maxQuestions,
  maxOptions,
  requestDetailsSchema,
  type Answer,
  type ApprovalSubject,
  type RequestDetails,
} from "@whaleshark/protocol";
import type { TextCleaner } from "./clean-text.ts";
import { fitsContent } from "./item-size.ts";
import type { RequestContext } from "./request-words.ts";
import { sessionChoice, unchanged } from "./session-approval.ts";
import {
  commandApproval,
  editApproval,
  elicitation,
  permissionsApproval,
  userInput,
  isFields,
  type Fields,
} from "./codex-rpc.ts";

export type Edit = Extract<ApprovalSubject, { kind: "edit" }>;
type Reply =
  | { questions: { id: string; labels: [string, string][] }[] }
  | { choices: string[]; deny?: "cancel"; grant?: Fields; elicited?: true; sessionKey?: string };

export const elicitationAccepted = { action: "accept", content: null, _meta: null };
export const elicitationCancelled = { action: "cancel", content: null, _meta: null };

/** The call of an MCP tool that an elicitation asks to allow. Undefined for any other elicitation. */
export function mcpToolCall({ serverName, _meta }: Fields) {
  if (
    typeof serverName !== "string" ||
    !isFields(_meta) ||
    _meta.codex_approval_kind !== "mcp_tool_call" ||
    typeof _meta.tool_name !== "string"
  )
    return;
  return { server: serverName, tool: _meta.tool_name, input: _meta.tool_params };
}

function asksForNothingElse({ mode, requestedSchema }: Fields) {
  return (
    mode === "form" &&
    isFields(requestedSchema) &&
    isFields(requestedSchema.properties) &&
    Object.keys(requestedSchema.properties).length === 0
  );
}

function toolRule(
  { server, tool, input }: NonNullable<ReturnType<typeof mcpToolCall>>,
  { _meta, cwd, environmentId }: Fields,
  clean: TextCleaner,
) {
  if (server === "whaleshark" || !isFields(_meta)) return;
  const { persist, ...about } = _meta;
  const offered = Array.isArray(persist) ? persist : [persist];
  const session = offered.includes("session");
  const always =
    offered.includes("always") &&
    offered.every((value) => typeof value === "string") &&
    (cwd == null || validPath(cwd)) &&
    (environmentId == null || validId(environmentId));
  if (!session && !always) return;
  if (![server, tool].every((name) => /^[\p{L}\p{N}_.:/+-]+$/u.test(name))) return;
  const words = `${tool} from ${server} with these exact inputs`;
  const choice = sessionChoice(`Allow ${words} for this session`, words, clean);
  if (!choice || !unchanged(JSON.stringify(input), clean)) return;
  let visible = true;
  const identity = JSON.stringify(
    [server, tool, input, cwd, environmentId, about],
    (key, value: unknown) => {
      if (!unchanged(key, clean) || (typeof value === "string" && !unchanged(value, clean)))
        visible = false;
      return isFields(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((name) => [name, value[name]]),
          )
        : value;
    },
  );
  if (!visible) return;
  const key = createHash("sha256").update(identity).digest("hex");
  return {
    key,
    choice: session ? choice : undefined,
    folder: always
      ? {
          key,
          words,
          rule: { kind: "tool" as const, server, tool, input: visibleJson(input, clean) },
        }
      : undefined,
  };
}

export function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 256;
}

const choices = [
  { id: "allow-once", label: "Allow once", allows: true, reach: "once", decision: "accept" },
  {
    id: "allow-session",
    label: "Allow for this session",
    allows: true,
    reach: "session",
    decision: "acceptForSession",
  },
  { id: "deny", label: "Deny", allows: false, reach: undefined, decision: "decline" },
] as const;

const denyAndStop = "Deny and stop";

function text(value: unknown): string {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}]/u.test(value.replace(/\r\n|[\t\n]/gu, "")))
    throw new Error("Invalid text");
  return value;
}

function escapeUnits(value: string) {
  return value
    .split("")
    .map((c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("");
}

function visibleJson(value: unknown, clean: TextCleaner) {
  return clean
    .whole(JSON.stringify(value))
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2028\u2029]| (?=[ "])/gu, escapeUnits);
}

function scopeText(value: unknown, clean: TextCleaner) {
  const raw = clean.whole(text(value));
  return /^[\s"]|\s$|[\\\p{Default_Ignorable_Code_Point}\p{Cf}\t\r\n\u2028\u2029]/u.test(raw)
    ? visibleJson(raw, clean)
    : raw;
}

function only(value: Fields, ...keys: string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}

function validPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validEntry(value: unknown) {
  if (
    !isFields(value) ||
    !only(value, "access", "path") ||
    typeof value.access !== "string" ||
    !["read", "write", "deny"].includes(value.access) ||
    !isFields(value.path)
  )
    return false;
  const path = value.path;
  if (path.type === "path") return only(path, "type", "path") && validPath(path.path);
  if (path.type === "glob_pattern") return only(path, "type", "pattern") && validPath(path.pattern);
  if (path.type !== "special" || !only(path, "type", "value") || !isFields(path.value))
    return false;
  const special = path.value;
  if (special.subpath != null && typeof special.subpath !== "string") return false;
  switch (special.kind) {
    case "root":
    case "minimal":
    case "tmpdir":
    case "slash_tmp":
      return only(special, "kind");
    case "project_roots":
      return only(special, "kind", "subpath");
    case "unknown":
      return only(special, "kind", "path", "subpath") && validPath(special.path);
    default:
      return false;
  }
}

function withoutNulls(fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
}

function grantOf(value: unknown): Fields {
  if (!isFields(value) || !only(value, "fileSystem", "network"))
    throw new Error("Invalid permissions");
  const { network, fileSystem } = value;
  const grant: Record<string, Fields> = {};
  if (network != null) {
    if (
      !isFields(network) ||
      !only(network, "enabled") ||
      (network.enabled != null && typeof network.enabled !== "boolean")
    )
      throw new Error("Invalid network permission");
    if (network.enabled != null) grant.network = { enabled: network.enabled };
  }
  if (fileSystem != null) {
    if (!isFields(fileSystem) || !only(fileSystem, "read", "write", "entries", "globScanMaxDepth"))
      throw new Error("Invalid filesystem permission");
    for (const paths of [fileSystem.read, fileSystem.write]) {
      if (paths != null && (!Array.isArray(paths) || !paths.every(validPath)))
        throw new Error("Invalid paths");
    }
    const { entries, globScanMaxDepth: depth } = fileSystem;
    if (entries != null && (!Array.isArray(entries) || !entries.every(validEntry)))
      throw new Error("Invalid filesystem entries");
    if (depth != null && (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 1))
      throw new Error("Invalid depth");
    const requested = withoutNulls(fileSystem);
    if (Object.keys(requested).length) grant.fileSystem = requested;
  }
  if (!Object.keys(grant).length) throw new Error("Empty grant");
  return grant;
}

function questions(params: Fields, prefix: string, clean: TextCleaner) {
  const list = params.questions;
  if (!Array.isArray(list) || list.length > maxQuestions) return;
  const ids: string[] = [];
  const questions = list.map((q, i) => {
    if (
      !isFields(q) ||
      !validId(q.id) ||
      ids.includes(q.id) ||
      (q.isSecret !== undefined && q.isSecret !== false) ||
      (q.isOther !== undefined && typeof q.isOther !== "boolean")
    )
      throw new Error("Invalid question");
    ids.push(q.id);
    const options = q.options ?? [];
    if (!Array.isArray(options) || options.length > maxOptions) throw new Error("Invalid options");
    return {
      header: text(q.header) || null,
      text: (i === 0 ? prefix : "") + text(q.question),
      multiple: false,
      written: options.length === 0 || q.isOther === true,
      options: options.map((option) => {
        if (!isFields(option)) throw new Error("Invalid option");
        return { label: text(option.label), description: text(option.description) || null };
      }),
    };
  });
  const details = requestDetailsSchema.parse({ kind: "question", questions });
  if (details.kind !== "question") return;
  const replies = details.questions.map(({ options }, i) => {
    const labels = new Map<string, string>();
    for (const option of options) {
      const shown = clean.optionLabel(option.label, labels);
      labels.set(shown, option.label);
      option.label = shown;
    }
    return { id: ids[i]!, labels: [...labels] };
  });
  return checked(details, { questions: replies });
}

function checked(details: RequestDetails, reply: Reply) {
  const parsed = requestDetailsSchema.safeParse(details);
  if (!parsed.success) return;
  const item = {
    kind: "request",
    request: "r".repeat(64),
    outcome: "open",
    details: parsed.data,
  } as const;
  return fitsContent(item) ? { details: parsed.data, reply } : undefined;
}

const capitalized = (words: string) => words[0]!.toUpperCase() + words.slice(1);

export function codexPrompt(
  method: string,
  params: Fields,
  child: boolean,
  clean: TextCleaner,
  edit?: Edit | null,
  mayRemember = true,
) {
  try {
    const prefix = child ? "From a subagent. " : "";
    if (method === userInput) {
      const asked = questions(params, prefix, clean);
      return asked && { ...asked, context: {}, folderRule: undefined };
    }
    const reasons: string[] = [];
    if (params.reason != null) reasons.push(scopeText(params.reason, clean));
    if (params.cwd != null) reasons.push(`Working folder: ${scopeText(params.cwd, clean)}`);
    if (params.environmentId != null)
      reasons.push(`Environment: ${scopeText(params.environmentId, clean)}`);
    let title: string;
    let subject: ApprovalSubject;
    let decisions = ["accept", "decline"];
    let deny: "cancel" | undefined;
    let grant: Fields | undefined;
    let elicited: true | undefined;
    let rule: ReturnType<typeof toolRule>;
    const more: string[] = [];
    if (params.environmentId != null) more.push("runs in another environment");
    if (method === commandApproval) {
      const kind = params.kind === undefined ? "command" : text(params.kind);
      if (!["command", "humanCommand", "writeStdin"].includes(kind)) return;
      title = kind === "writeStdin" ? "Send input to a terminal" : "Run a command";
      subject =
        kind !== "writeStdin" && params.command != null
          ? { kind: "command", command: text(params.command) }
          : { kind: "tool", name: kind, input: visibleJson(params, clean) };
      if (subject.kind === "command" && !subject.command.trim()) return;
      const network = params.networkApprovalContext;
      if (network != null) {
        if (
          !isFields(network) ||
          !text(network.host) ||
          !["http", "https", "socks5Tcp", "socks5Udp"].includes(text(network.protocol))
        )
          return;
        more.push("uses the network");
        reasons.push(`Network: ${text(network.protocol)} ${scopeText(network.host, clean)}`);
      }
      if (params.additionalPermissions != null) {
        grantOf(params.additionalPermissions);
        more.push("gets more permissions");
        reasons.push(`Additional permissions: ${visibleJson(params.additionalPermissions, clean)}`);
      }
      if (params.availableDecisions != null) {
        if (!Array.isArray(params.availableDecisions)) return;
        decisions = params.availableDecisions.filter(
          (d): d is string =>
            typeof d === "string" && (kind === "command" || d !== "acceptForSession"),
        );
        if (!decisions.includes("decline") && decisions.includes("cancel")) deny = "cancel";
      }
    } else if (method === editApproval) {
      title = "Edit files";
      if (
        edit === null ||
        edit?.changesOmitted ||
        edit?.changes.some(
          (change) =>
            !text(change.path).trim() ||
            change.linesOmitted ||
            (change.change === "renamed" && !text(change.oldPath).trim()),
        )
      )
        return;
      if (params.grantRoot != null) {
        const root = scopeText(params.grantRoot, clean);
        if (!root) return;
        return {
          unsupported: `${prefix}Codex requests write access for the rest of this session under ${root}. Whaleshark cannot confirm the scope of this grant.`,
        };
      }
      if (edit && params.reason == null) decisions.push("acceptForSession");
      subject = edit ?? { kind: "tool", name: "apply_patch", input: visibleJson(params, clean) };
    } else if (method === permissionsApproval) {
      title = "Grant more permissions";
      if (!validPath(params.cwd)) return;
      grant = grantOf(params.permissions);
      decisions.push("acceptForSession");
      subject = {
        kind: "tool",
        name: "permissions",
        input: visibleJson(params.permissions, clean),
      };
    } else if (method === elicitation) {
      const call = mcpToolCall(params);
      if (!call?.server.trim() || !call.tool.trim()) return;
      if (!isFields(call.input) || !asksForNothingElse(params)) return;
      if (mayRemember && !child) rule = toolRule(call, params, clean);
      const server = scopeText(call.server, clean);
      const tool = scopeText(call.tool, clean);
      title = `Use ${tool} from ${server}?`;
      subject = { kind: "tool", name: `${server}.${tool}`, input: visibleJson(call.input, clean) };
      elicited = true;
    } else return;
    const offered: Extract<RequestDetails, { kind: "approval" }>["choices"] = choices
      .filter((c) => decisions.includes(c.id === "deny" && deny ? deny : c.decision))
      .map(({ id, label, allows, reach }) => {
        const turn = grant !== undefined && id === "allow-once";
        return {
          id,
          label: turn ? "Allow for this turn" : id === "deny" && deny ? denyAndStop : label,
          allows,
          ...(reach && { reach: turn ? ("turn" as const) : reach }),
          ...(grant && reach === "session" && { words: "Only the permissions shown" }),
        };
      });
    if (rule?.choice) offered.splice(1, 0, rule.choice);
    const prompt = checked(
      {
        kind: "approval",
        title,
        reason: (reasons.length ? prefix + reasons.join("\n") : prefix.trim()) || null,
        subject,
        choices: offered,
      },
      {
        choices: offered.map((c) => c.id),
        ...(deny && { deny }),
        ...(grant && { grant }),
        ...(elicited && { elicited }),
        ...(rule?.choice && { sessionKey: rule.key }),
      },
    );
    if (!prompt) return;
    const folder = typeof params.cwd === "string" ? params.cwd : undefined;
    const context: RequestContext = {
      ...(deny && { denyStops: true }),
      ...(folder && { folder }),
      ...(more.length > 0 && { more: capitalized(more.join(", ")) }),
    };
    return { ...prompt, context, folderRule: rule?.folder };
  } catch {
    return undefined;
  }
}

export function codexResult(reply: Reply, answer: Answer): Fields | undefined {
  if ("questions" in reply) {
    if (answer.kind !== "question") return;
    if (answer.answers === null) return { answers: {} };
    if (answer.answers.length !== reply.questions.length) return;
    const answers = answer.answers.map(({ chosen, written }, i) => {
      const { id, labels } = reply.questions[i]!;
      const originals = new Map(labels);
      const values = chosen.map((label) => originals.get(label)!);
      if (written !== null) values.push(written);
      return [id, { answers: values }];
    });
    return { answers: Object.fromEntries(answers) };
  }
  if (answer.kind !== "approval" || !reply.choices.includes(answer.choice)) return;
  if (reply.elicited) return answer.choice === "deny" ? elicitationCancelled : elicitationAccepted;
  if (reply.grant)
    return {
      permissions: answer.choice === "deny" ? {} : reply.grant,
      scope: answer.choice === "allow-session" ? "session" : "turn",
    };
  if (answer.choice === "deny" && reply.deny) return { decision: reply.deny };
  return { decision: choices.find((c) => c.id === answer.choice)?.decision };
}
