import type { Attributes } from "../attributes.ts";
import type { CommandKind } from "../commands.ts";
import { genAi } from "../genai.ts";
import type { Subject } from "./groups.ts";
import type { RecordedSpan } from "./recording.ts";
import { subjectOf } from "./groups.ts";

const agents: Readonly<Record<string, string>> = {
  claudecode: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  pi: "Pi",
  opencode: "OpenCode",
  copilot: "Copilot",
  grok: "Grok",
  fake: "the test agent",
};

export const agentWord = (name: string | null | undefined) =>
  name ? (agents[name] ?? "another agent") : "an agent";

const commands: Record<CommandKind, string> = {
  test: "the tests",
  build: "a build",
  lint: "lint and format",
  install: "installing",
  git: "Git",
  search: "looking through files in the shell",
  other: "other commands",
};

const tools: Record<NonNullable<Attributes[typeof genAi.tool]>, string> = {
  shell: "commands",
  edit: "edits",
  read: "reading files",
  search: "searching",
  fetch: "the web",
  mcp: "tools of MCP servers",
  subagent: "subagents",
  compact: "making the conversation shorter",
  other: "other tools",
};

export function toolWord(attributes: Attributes): string {
  const kind = attributes["whaleshark.command.kind"];
  return kind ? commands[kind] : tools[attributes[genAi.tool] ?? "other"];
}

const spaced = (name: string | null) => (name ?? "other").replaceAll("_", " ");

const connecting: Readonly<Record<string, string>> = {
  reach: "reach the computer",
  sign_in: "sign in with SSH",
  attach: "find the server there",
  hello: "greet the server",
};

export function subjectWord({ operation, name }: Subject): string {
  switch (operation) {
    case "server_run":
      return "the server itself";
    case "server_start":
      return "start of the server";
    case "start_session":
      return "start of a session";
    case "step":
      return `step: ${spaced(name)}`;
    case "invoke_agent":
      return `turn of ${agentWord(name)}`;
    case "execute_tool":
      return `tool: ${tools[(name ?? "other") as keyof typeof tools]}`;
    case "wait_for_person":
      return `waited for you: ${spaced(name)}`;
    case "agent_process":
      return `process of ${agentWord(name)}`;
    case "short_text":
      return `short text: ${spaced(name)}`;
    case "call":
      return `call ${name ?? "other"}`;
    case "database":
      return `database ${name ?? "other"}`;
    case "git":
      return `git ${name ?? "other"}`;
    case "mcp":
      return `MCP server ${name ?? "other"}`;
    case "app_open_session":
      return "app: open a session";
    case "app_send":
      return "app: send a message";
    case "app_connect":
      return "app: connect";
    case "app_step":
      return `app: connect, ${connecting[name ?? ""] ?? "another step"}`;
    case "event_loop_stall":
      return "the server stood still";
    case "first_output":
      return `first output of ${agentWord(name)}`;
    case "hub":
      return `the hub: ${name ?? "other"}`;
    case "connection":
      return `connection of ${name ?? "other"}`;
    case "record":
      return "the record left entries out";
  }
}

export function spanWord(span: RecordedSpan): string {
  const { attributes } = span;
  if (span.operation === "execute_tool" && attributes["whaleshark.command.kind"])
    return `tool: ${toolWord(attributes)}`;
  const word = subjectWord(subjectOf(span));
  return attributes["whaleshark.app.through_hub"] ? `${word} through the hub` : word;
}

/** Such as `120 ms`, `3.2 s`, `4 min 10 s` and `2 h 5 min`. */
export function took(ms: number): string {
  if (ms < 1) return ms === 0 ? "0 ms" : "under 1 ms";
  if (ms < 999.5) return `${Math.round(ms)} ms`;
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const rest = Math.round(seconds / 60) % 60;
  const hours = Math.floor(Math.round(seconds / 60) / 60);
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

const two = (value: number) => String(value).padStart(2, "0");

/** The computer's own time, such as `2026-12-23 14:03:10`. */
export function moment(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

export const times = (count: number) => (count === 1 ? "once" : `${count} times`);

/** Lines up the columns of rows, with two spaces between them. */
export function table(rows: readonly (readonly string[])[], indent = "  "): string[] {
  const widths: number[] = [];
  for (const row of rows)
    for (const [index, cell] of row.entries())
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
  return rows.map((row) =>
    (indent + row.map((cell, index) => cell.padEnd(widths[index]!)).join("  ")).trimEnd(),
  );
}
