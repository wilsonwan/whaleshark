import type { Attributes } from "../attributes.ts";
import type { Subject } from "./groups.ts";
import { agentWord, times } from "./words.ts";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type Step = NonNullable<Attributes["whaleshark.step"]>;
const steps: Record<Step, string> = {
  data_folder: "Opening the server's folder",
  lock: "Waiting for an earlier server",
  database: "Opening the database",
  leftover_agents: "Ending agents of an earlier server",
  clones: "Looking after unfinished clones",
  title_folders: "Preparing the writer of titles",
  tools_endpoint: "Preparing the agents' tools",
  sessions: "Reading the sessions",
  socket: "Opening the server for the apps",
  check_agent: "Checking the agent",
  worktree: "Making a worktree",
  earlier_agent: "Ending the agent's earlier program",
  environment: "Reading the folder's environment",
  worktree_presence: "Finding the worktree",
  open_agent: "Starting the agent",
  session_move: "Moving a session",
  more_messages: "Waiting for more messages of the person",
  send_message: "Handing the message to the agent",
};

const shortTexts: Record<NonNullable<Attributes["whaleshark.short_text"]>, string> = {
  title: "Writing a title",
  branch_name: "Writing a branch name",
  commit: "Writing a commit message",
  pull_request: "Writing the text of a pull request",
  clean_up: "Cleaning up dictated text",
};

const appSteps: Record<NonNullable<Attributes["whaleshark.app.step"]>, string> = {
  reach: "Reaching the computer",
  sign_in: "Signing in with SSH",
  attach: "Finding the server",
  hello: "Greeting the server",
};

const hubLines: Record<NonNullable<Attributes["whaleshark.hub.line"]>, string> = {
  notices: "Handing notifications to the hub",
  reach: "The way through the hub",
  mcp: "Sharing MCP servers through the hub",
  guests: "Lending sessions to the guests of the hub",
};

const connections: Readonly<Record<string, string>> = {
  "whaleshark-android": "The connection of the phone",
  "whaleshark-desktop": "The connection of the desktop app",
  "whaleshark-hub": "The connection of the hub",
};

/** By the part of a method's name before the dot. */
const asked: Readonly<Record<string, string>> = {
  agents: "agents",
  attachments: "attached files",
  browser: "the browser",
  dictation: "dictation",
  directory: "folders",
  files: "files",
  folders: "folders",
  forge: "pull requests and issues",
  git: "changes in Git",
  github: "GitHub",
  hub: "the hub",
  images: "pictures",
  mcp: "MCP servers",
  pages: "pages",
  phones: "phones",
  projects: "folders",
  pullRequests: "pull requests",
  readAloud: "reading aloud",
  schedules: "automations",
  sessions: "sessions",
  settings: "settings",
  terminals: "terminals",
  timeline: "conversations",
  usage: "usage",
  worktrees: "worktrees",
};

const named = (words: Readonly<Record<string, string>>, name: string | null, other: string) =>
  name !== null && Object.hasOwn(words, name) ? words[name]! : other;

const readsDatabase: ReadonlySet<string | null> = new Set(["SELECT", "WITH", "PRAGMA"]);

/** What a subject is to a person, as one thing: "Git push", "Starting a session". */
export function thingWord({ operation, name }: Subject): string {
  switch (operation) {
    case "server_run":
      return "The server";
    case "server_start":
      return "Starting the server";
    case "start_session":
      return "Starting a session";
    case "step":
      return named(steps, name, "A part of the start");
    case "invoke_agent":
      return `A turn of ${agentWord(name)}`;
    case "execute_tool":
      return "A tool of an agent";
    case "wait_for_person":
      return "Asking you";
    case "agent_process":
      return `The program of ${agentWord(name)}`;
    case "short_text":
      return named(shortTexts, name, "Writing a short text");
    case "call":
      return `Asking the server about ${named(asked, name?.split(".")[0] ?? null, "something else")}`;
    case "database":
      return readsDatabase.has(name) ? "Reading the database" : "Writing to the database";
    case "git":
      return name === null || name === "other" ? "A Git command" : `Git ${name}`;
    case "mcp":
      return name === "tools/call" ? "A tool of an MCP server" : "Asking an MCP server";
    case "app_open_session":
      return "Opening a session";
    case "app_send":
      return "Sending a message";
    case "app_connect":
      return "Connecting the app";
    case "app_step":
      return named(appSteps, name, "A part of connecting");
    case "event_loop_stall":
      return "A standstill of the server";
    case "first_output":
      return `The first word of ${agentWord(name)}`;
    case "hub":
      return named(hubLines, name, "The work with the hub");
    case "connection":
      return named(connections, name, "The connection of an app");
    case "record":
      return "Writing the record";
  }
}

export function failedTitle(subject: Subject, count: number): string {
  if (subject.operation === "server_run") return `The server stopped by itself ${times(count)}`;
  if (subject.operation === "connection") return `${thingWord(subject)} broke off ${times(count)}`;
  return `${thingWord(subject)} failed ${times(count)}`;
}

const timesAsLong = (factor: number) => factor.toFixed(1);

export const slowerTitle = (subject: Subject, part: "usual" | "slow_end", factor: number) =>
  part === "usual"
    ? `${thingWord(subject)} takes ${timesAsLong(factor)} times as long`
    : `${thingWord(subject)} now and then takes ${timesAsLong(factor)} times as long`;

const causes: Readonly<Record<string, string>> = {
  move_pack: "The session could not be packed",
  move_unpack: "The session could not be unpacked",
  move_send: "The session could not be sent",
  move_default_branch: "The default branch was unknown",
  move_repository: "The other repository could not be read",
  move_space: "There was too little space",
  move_history: "The projects had no commit in common",
  move_connection: "The connection was lost",
  timeout: "It took too long",
  ETIMEDOUT: "It took too long",
  ENOSPC: "The disk is full",
  EROFS: "The disk cannot be written to",
  ENOMEM: "The computer ran out of memory",
  EMFILE: "Too many files were open",
  EACCES: "The system did not allow it",
  EPERM: "The system did not allow it",
  ENETUNREACH: "There was no network",
  EHOSTUNREACH: "The other computer could not be reached",
  ENOTFOUND: "The other computer could not be found",
  ECONNREFUSED: "The other computer refused the connection",
  ECONNRESET: "The connection broke off",
  agent_not_started: "The agent did not start",
  agent_exited: "The agent's program ended by itself",
  conversation_gone: "The agent no longer had the conversation",
  unreachable: "It could not be reached",
  sqlite_error: "The database gave an error",
};

export const causeOf = (error: string): string | undefined =>
  Object.hasOwn(causes, error) ? causes[error] : undefined;

const stepNames: Readonly<Record<string, string>> = {
  "the tests": "Tests",
  "waited for you": "Waited for you",
};

/** The name of a row of a turn's steps, from the words of a part. */
export const stepName = (words: string) => stepNames[words] ?? capital(words);

export const firstWordOf = (agent: string | null) => `First word of ${agentWord(agent)}`;
