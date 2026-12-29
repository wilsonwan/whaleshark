import {
  appErrors,
  appSteps,
  errorCode,
  methods,
  requestDetailsSchema,
  toolStatuses,
} from "@whaleshark/protocol";
import { commandKinds } from "./commands.ts";
import { genAi, genAiOperations, otherError } from "./genai.ts";
import { isPublicModel, otherModel } from "./models.ts";

type Rule =
  /** One of a fixed set. Anything else is written as `other`. */
  | { type: "one"; of: readonly string[]; other: string }
  /** A UUID that Whaleshark made. Anything else is left out. */
  | { type: "id" }
  /** A whole number from 0. Anything else is left out. */
  | { type: "count" }
  /** A number of seconds from 0. Anything else is left out. */
  | { type: "seconds" }
  | { type: "flag" }
  /** A version of digits, with a known word for a release before the final one. */
  | { type: "version" }
  /** The name of a public model, or a number for any other. */
  | { type: "model" }
  /** Whole numbers from 0. */
  | { type: "counts" };

const one = <const T extends readonly string[]>(of: T) => ({
  type: "one" as const,
  of,
  other: "other",
});
const id = { type: "id" } as const;
const count = { type: "count" } as const;
const seconds = { type: "seconds" } as const;
const flag = { type: "flag" } as const;
const version = { type: "version" } as const;

export const agentNames = [
  "claudecode",
  "codex",
  "antigravity",
  "pi",
  "opencode",
  "copilot",
  "grok",
  "fake",
] as const;

export const toolKinds = [
  "shell",
  "edit",
  "read",
  "search",
  "fetch",
  "mcp",
  "subagent",
  "compact",
  "other",
] as const;

export const outcomes = [
  "done",
  "failed",
  "declined",
  "stopped",
  "interrupted",
  "cancelled",
  "answered",
  "dismissed",
  /** It was still open when the server ended. */
  "cut_off",
] as const;

export const steps = [
  "data_folder",
  "lock",
  "database",
  "leftover_agents",
  "clones",
  "title_folders",
  "tools_endpoint",
  "sessions",
  "socket",
  "check_agent",
  "worktree",
  "earlier_agent",
  "environment",
  "worktree_presence",
  "open_agent",
  "more_messages",
  "send_message",
  "session_move",
] as const;

export const appNames = [
  "whaleshark-desktop",
  "whaleshark-android",
  "whaleshark-web",
  "whaleshark-status",
  "whaleshark-hub",
  "whaleshark-app",
  "whaleshark-hold",
  "whaleshark-pair",
  "whaleshark-update",
] as const;

const systemErrors = [
  "EACCES",
  "EADDRINUSE",
  "EAGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EEXIST",
  "EHOSTUNREACH",
  "EIO",
  "EISDIR",
  "EMFILE",
  "ENETUNREACH",
  "ENOENT",
  "ENOMEM",
  "ENOSPC",
  "ENOTDIR",
  "ENOTEMPTY",
  "ENOTFOUND",
  "EPERM",
  "EPIPE",
  "EROFS",
  "ETIMEDOUT",
] as const;

const ownErrors = [
  "move_pack",
  "move_send",
  "move_unpack",
  "move_history",
  "move_repository",
  "move_default_branch",
  "move_space",
  "move_connection",
  "move_failed",
  "move_ticket",
  "move_agent",
  "move_project",
  "move_link",
  "move_busy",
  "move_stopped",
  "move_size",
  "agent_exited",
  "agent_failed",
  "agent_not_started",
  "conversation_gone",
  "cut_off",
  "hub_failed",
  "guests_failed",
  "mcp_error",
  "mcp_link_ended",
  "server_exited",
  "signed_out",
  "sqlite_error",
  "tool_failed",
  "untrusted_project",
  "usage_limit",
] as const;

const protocolErrors = Object.values(errorCode) as (typeof errorCode)[keyof typeof errorCode][];

/** Everything an entry of the record can say. No attribute takes a text of its caller's choosing. */
export const attributes = {
  "service.name": one(["whaleshark-server"]),
  "service.version": version,
  "service.instance.id": id,
  "whaleshark.server.id": id,
  "os.type": one(["linux", "darwin", "windows"]),
  "host.arch": one(["amd64", "arm64"]),
  "process.runtime.name": one(["nodejs"]),
  "process.runtime.version": version,

  [genAi.operation]: one([genAiOperations.agent, genAiOperations.tool]),
  [genAi.agent]: one(agentNames),
  [genAi.conversation]: id,
  [genAi.model]: { type: "model" },
  [genAi.tool]: one(toolKinds),
  [genAi.inputTokens]: count,
  [genAi.outputTokens]: count,
  [genAi.cacheReadTokens]: count,
  [genAi.cacheWriteTokens]: count,
  [genAi.reasoningTokens]: count,
  [genAi.mcpMethod]: one([
    "initialize",
    "ping",
    "tools/list",
    "tools/call",
    "resources/list",
    "resources/read",
    "resources/templates/list",
    "prompts/list",
    "prompts/get",
    "completion/complete",
    "logging/setLevel",
  ]),

  "error.type": {
    type: "one",
    of: [...protocolErrors, ...appErrors, ...ownErrors, ...systemErrors, otherError],
    other: otherError,
  },
  "whaleshark.outcome": one(outcomes),
  "whaleshark.step": one(steps),
  "whaleshark.project.id": id,
  "whaleshark.session.parent.id": id,
  "whaleshark.request.id": id,

  "whaleshark.turn.cause": one([
    "message",
    "compact",
    "schedule",
    "job",
    "watch",
    "limit_reset",
    "background",
    "restart",
    "session",
  ]),
  "whaleshark.turn.new_process": flag,
  /** From the start of the turn, without the time it waited for a person. */
  "whaleshark.turn.first_output": seconds,
  "whaleshark.turn.tools": count,
  "whaleshark.turn.tools_failed": count,
  /** The part of the length in which a person was asked something. */
  "whaleshark.waited": seconds,
  "whaleshark.wait.kind": one(requestDetailsSchema.options.map(({ shape }) => shape.kind.value)),
  "whaleshark.command.kind": one(commandKinds),
  "process.exit.code": count,
  "process.exit.signal": one(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGABRT", "SIGSEGV"]),
  "process.pid": count,

  "whaleshark.method": one(Object.keys(methods)),
  "whaleshark.app": one(appNames),
  "whaleshark.app.version": version,
  "whaleshark.phone": flag,
  "whaleshark.app.step": one(appSteps),
  "whaleshark.app.through_hub": flag,

  "whaleshark.short_text": one(["title", "branch_name", "commit", "pull_request", "clean_up"]),
  /** How long it waited for its turn before it started. */
  "whaleshark.queued": seconds,

  "db.operation.name": one([
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "WITH",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "PRAGMA",
  ]),
  "db.collection.name": one([
    "attachments",
    "away_sessions",
    "background_work",
    "favorite_models",
    "forge_seen",
    "guest_links",
    "guest_loans",
    "guest_outside",
    "guest_suggestions",
    "guests",
    "hub_link",
    "hub_mcp",
    "hub_mcp_known",
    "hub_mcp_moved",
    "hub_mcp_out",
    "hub_mcp_own_names",
    "hub_mcp_uses",
    "hub_members",
    "hub_notices",
    "hub_outbox",
    "hub_reach",
    "hub_removed",
    "left_items",
    "mcp_servers",
    "mcp_switches",
    "mission_asks",
    "mission_decisions",
    "mission_files",
    "mission_folder_asks",
    "mission_library",
    "mission_news",
    "mission_old_parts",
    "mission_parts",
    "mission_rule_changes",
    "mission_sessions",
    "mission_thread_folders",
    "mission_threads",
    "missions",
    "page_versions",
    "pages",
    "pending_subagent_reports",
    "projects",
    "projects_kept",
    "pull_request_watches",
    "queue_entries",
    "removed_sessions",
    "saved_settings",
    "schedule_claims",
    "schedule_runs",
    "schedules",
    "server",
    "session_forge_items",
    "session_issues",
    "session_pull_links",
    "session_pull_requests",
    "session_unlinked",
    "sessions",
    "settings",
    "settings_only_here",
    "settings_to_share",
    "side_chat_copies",
    "side_chat_items",
    "side_chats",
    "terminal_jobs",
    "timeline_items",
    "turn_points",
    "usage",
    "usage_kept",
    "word_list_terms",
    "worktree_move_deliveries",
    "worktree_moves",
    "worktrees",
  ]),

  "whaleshark.git.command": one([
    "add",
    "apply",
    "branch",
    "cat-file",
    "check-attr",
    "check-ref-format",
    "checkout",
    "clone",
    "commit",
    "commit-tree",
    "config",
    "diff",
    "diff-index",
    "diff-tree",
    "fetch",
    "for-each-ref",
    "hash-object",
    "init",
    "log",
    "ls-files",
    "ls-remote",
    "ls-tree",
    "merge-base",
    "mktree",
    "pull",
    "push",
    "read-tree",
    "remote",
    "reset",
    "restore",
    "rev-list",
    "rev-parse",
    "rm",
    "show",
    "show-ref",
    "stash",
    "status",
    "switch",
    "symbolic-ref",
    "update-index",
    "update-ref",
    "var",
    "worktree",
    "write-tree",
  ]),

  "whaleshark.guests.change": one([
    "on",
    "off",
    "made",
    "opened",
    "ended",
    "refused",
    "failed",
    "lent",
    "returned",
    "outside",
    "inside",
    "outside-open",
    "outside-shut",
  ]),
  "whaleshark.guests.count": count,
  "whaleshark.hub.line": one(["notices", "reach", "mcp", "guests"]),
  "whaleshark.hub.state": one([
    "off",
    "new",
    "open",
    "taken",
    "no-ssh",
    "off-at-hub",
    "gone",
    "refused",
    "other-key",
    "blocked",
    "tailscale-check",
    "tailscale-refused",
    "unreachable",
    "no-program",
    "old",
    "failed",
    "not-running",
    "busy",
  ]),
  "whaleshark.mcp.transport": one(["command", "http", "hub"]),

  /** The operation a summary of quick work counts, and how often each length came. */
  "whaleshark.quick.operation": one(["call", "database", "git", "mcp"]),
  "whaleshark.quick.lengths": { type: "counts" },
  "whaleshark.quick.total": seconds,
  "whaleshark.lost": count,
  "whaleshark.gap": seconds,
} as const satisfies Record<string, Rule>;

type Table = typeof attributes;
export type AttributeName = keyof Table;

type ValueOf<R> = R extends { type: "one"; of: readonly (infer T)[] }
  ? T
  : R extends { type: "count" | "seconds" }
    ? number
    : R extends { type: "flag" }
      ? boolean
      : R extends { type: "counts" }
        ? readonly number[]
        : string;

export type Attributes = { [N in AttributeName]?: ValueOf<Table[N]> | undefined };
export type ErrorType = NonNullable<Attributes["error.type"]>;
export type StepName = (typeof steps)[number];
export type Outcome = (typeof outcomes)[number];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const versionShape =
  /^v?\d{1,5}(?:\.\d{1,5}){1,3}(?:-(?:alpha|beta|canary|dev|next|nightly|preview|rc)(?:\.?\d{1,14}){0,3})?(?:\+[0-9a-f]{7,40})?$/;
const maxCounts = 32;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export type CheckedValue = string | number | boolean | readonly number[];

function checkedValue(rule: Rule, value: unknown, model: (name: string) => string) {
  switch (rule.type) {
    case "one":
      return typeof value === "string" && rule.of.includes(value) ? value : rule.other;
    case "id":
      return typeof value === "string" && uuid.test(value) ? value : undefined;
    case "count":
      return isCount(value) ? value : undefined;
    case "seconds":
      return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.round(value * 1000) / 1000
        : undefined;
    case "flag":
      return typeof value === "boolean" ? value : undefined;
    case "version":
      return typeof value === "string" && versionShape.test(value) ? value : undefined;
    case "counts":
      return Array.isArray(value) && value.length <= maxCounts && value.every(isCount)
        ? (value as number[])
        : undefined;
    case "model": {
      if (typeof value !== "string" || value === "") return undefined;
      const name = model(value);
      return isPublicModel(name) || otherModel.test(name) ? name : "other";
    }
  }
}

/**
 * The attributes as they may be written. It does not trust the types: a name that is not in the
 * table is left out, and a value outside its rule becomes `other` or is left out.
 */
export function checkAttributes(
  given: Readonly<Record<string, unknown>>,
  model: (name: string) => string,
): Partial<Record<AttributeName, CheckedValue>> {
  const checked: Partial<Record<AttributeName, CheckedValue>> = {};
  for (const [name, value] of Object.entries(given)) {
    if (value === undefined || value === null || !Object.hasOwn(attributes, name)) continue;
    const known = name as AttributeName;
    const kept = checkedValue(attributes[known], value, model);
    if (kept !== undefined) checked[known] = kept;
  }
  return checked;
}

/** Whether the value is written as a number with a fraction. */
export function isSeconds(name: AttributeName): boolean {
  return attributes[name].type === "seconds";
}

/** A value from outside for an attribute with a fixed set: the value itself, or undefined. */
export function known<N extends AttributeName>(
  name: N,
  value: string | null | undefined,
): Attributes[N] {
  const rule: Rule = attributes[name];
  if (rule.type !== "one" || value === null || value === undefined) return undefined;
  return (rule.of.includes(value) ? value : rule.other) as Attributes[N];
}

export const toolOutcomes: Record<(typeof toolStatuses)[number], Outcome | undefined> = {
  running: undefined,
  done: "done",
  failed: "failed",
  declined: "declined",
  cancelled: "cancelled",
};
