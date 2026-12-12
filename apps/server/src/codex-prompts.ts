import { isDeepStrictEqual } from "node:util";
import {
  maxQuestions,
  maxOptions,
  requestDetailsSchema,
  type Answer,
  type ApprovalSubject,
  type RequestDetails,
} from "@whaleshark/protocol";
import { fitContent } from "./item-size.ts";
import {
  commandApproval,
  editApproval,
  permissionsApproval,
  userInput,
  isFields,
  type Fields,
} from "./codex-rpc.ts";

export type Edit = Extract<ApprovalSubject, { kind: "edit" }>;
type Reply = { questions: string[] } | { choices: string[]; grant?: Fields };

export function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 256;
}

const choices = [
  { id: "allow-once", label: "Allow once", allows: true, decision: "accept" },
  {
    id: "allow-session",
    label: "Allow for this session",
    allows: true,
    decision: "acceptForSession",
  },
  { id: "deny", label: "Deny", allows: false, decision: "decline" },
];

function text(value: unknown): string {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}]/u.test(value)) throw new Error("Invalid text");
  return value;
}

function withoutNulls(fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
}

function grantOf(value: unknown): Fields {
  if (!isFields(value) || Object.keys(value).some((k) => k !== "fileSystem" && k !== "network"))
    throw new Error("Invalid permissions");
  const { network, fileSystem } = value;
  const grant: Record<string, Fields> = {};
  if (network != null) {
    if (
      !isFields(network) ||
      Object.keys(network).some((k) => k !== "enabled") ||
      (network.enabled != null && typeof network.enabled !== "boolean")
    )
      throw new Error("Invalid network permission");
    if (network.enabled != null) grant.network = { enabled: network.enabled };
  }
  if (fileSystem != null) {
    if (
      !isFields(fileSystem) ||
      Object.keys(fileSystem).some(
        (k) => !["read", "write", "entries", "globScanMaxDepth"].includes(k),
      )
    )
      throw new Error("Invalid filesystem permission");
    for (const paths of [fileSystem.read, fileSystem.write]) {
      if (
        paths != null &&
        (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && p !== ""))
      )
        throw new Error("Invalid paths");
    }
    const { entries, globScanMaxDepth: depth } = fileSystem;
    if (
      entries != null &&
      (!Array.isArray(entries) ||
        !entries.every(
          (entry) =>
            isFields(entry) &&
            typeof entry.access === "string" &&
            ["read", "write", "deny"].includes(entry.access) &&
            isFields(entry.path) &&
            ((entry.path.type === "path" && typeof entry.path.path === "string") ||
              (entry.path.type === "glob_pattern" && typeof entry.path.pattern === "string") ||
              (entry.path.type === "special" &&
                isFields(entry.path.value) &&
                typeof entry.path.value.kind === "string")),
        ))
    )
      throw new Error("Invalid filesystem entries");
    if (depth != null && (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 1))
      throw new Error("Invalid depth");
    const requested = withoutNulls(fileSystem);
    if (Object.keys(requested).length) grant.fileSystem = requested;
  }
  if (!Object.keys(grant).length) throw new Error("Empty grant");
  return grant;
}

function questions(params: Fields, prefix: string) {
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
  return checked({ kind: "question", questions }, { questions: ids });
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
  const { content } = fitContent(item);
  if (content.kind !== "request" || !isDeepStrictEqual(content.details, details)) return;
  return { details: content.details, reply };
}

export function codexPrompt(method: string, params: Fields, child: boolean, edit?: Edit | null) {
  try {
    const prefix = child ? "From a subagent. " : "";
    if (method === userInput) return questions(params, prefix);
    const reasons: string[] = [];
    if (params.reason != null) reasons.push(text(params.reason));
    if (params.cwd != null) reasons.push(`Working folder: ${text(params.cwd)}`);
    if (params.environmentId != null) reasons.push(`Environment: ${text(params.environmentId)}`);
    let title: string;
    let subject: ApprovalSubject;
    let decisions = ["accept", "decline"];
    let grant: Fields | undefined;
    if (method === commandApproval) {
      const kind = params.kind === undefined ? "command" : text(params.kind);
      if (!["command", "humanCommand", "writeStdin"].includes(kind)) return;
      title = kind === "writeStdin" ? "Send input to a terminal" : "Run a command";
      subject =
        kind !== "writeStdin" && params.command != null
          ? { kind: "command", command: text(params.command) }
          : { kind: "tool", name: kind, input: JSON.stringify(params) };
      if (subject.kind === "command" && !subject.command.trim()) return;
      const network = params.networkApprovalContext;
      if (network != null) {
        if (!isFields(network) || !text(network.host) || !text(network.protocol)) return;
        reasons.push(`Network: ${text(network.protocol)} ${text(network.host)}`);
      }
      if (params.additionalPermissions != null)
        reasons.push(`Additional permissions: ${JSON.stringify(params.additionalPermissions)}`);
      if (params.availableDecisions != null) {
        if (!Array.isArray(params.availableDecisions)) return;
        decisions = params.availableDecisions.filter(
          (d): d is string =>
            typeof d === "string" && (kind === "command" || d !== "acceptForSession"),
        );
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
        const root = text(params.grantRoot);
        if (!root) return;
        return {
          unsupported: `${prefix}Codex requests write access for the rest of this session under ${root}. Whaleshark cannot confirm the scope of this grant.`,
        };
      }
      if (edit && params.reason == null) decisions.push("acceptForSession");
      subject = edit ?? { kind: "tool", name: "apply_patch", input: JSON.stringify(params) };
    } else if (method === permissionsApproval) {
      title = "Grant more permissions";
      grant = grantOf(params.permissions);
      decisions.push("acceptForSession");
      subject = { kind: "tool", name: "permissions", input: JSON.stringify(params.permissions) };
    } else return;
    const offered = choices
      .filter((c) => decisions.includes(c.decision))
      .map(({ id, label, allows }) => ({
        id,
        label: grant && id === "allow-once" ? "Allow for this turn" : label,
        allows,
      }));
    return checked(
      {
        kind: "approval",
        title,
        reason: (prefix + reasons.join("\n")).trim() || null,
        subject,
        choices: offered,
      },
      { choices: offered.map((c) => c.id), ...(grant && { grant }) },
    );
  } catch {
    return undefined;
  }
}

export function codexResult(reply: Reply, answer: Answer): Fields | undefined {
  if ("questions" in reply) {
    if (answer.kind !== "question") return;
    if (answer.answers === null) return { answers: {} };
    if (answer.answers.length !== reply.questions.length) return;
    return {
      answers: Object.fromEntries(
        answer.answers.map(({ chosen, written }, i) => [
          reply.questions[i],
          { answers: written === null ? chosen : [...chosen, written] },
        ]),
      ),
    };
  }
  if (answer.kind !== "approval" || !reply.choices.includes(answer.choice)) return;
  if (reply.grant)
    return {
      permissions: answer.choice === "deny" ? {} : reply.grant,
      scope: answer.choice === "allow-session" ? "session" : "turn",
    };
  return { decision: choices.find((c) => c.id === answer.choice)?.decision };
}
