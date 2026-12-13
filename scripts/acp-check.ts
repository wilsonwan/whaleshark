import { createHash } from "node:crypto";
import { constants as flags, openSync, closeSync, fstatSync, readSync } from "node:fs";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { constants, homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import { grok } from "../apps/server/src/grok.ts";
import { grokDependents, grokFailure, grokReport, refusedOpening } from "./grok-check.ts";
import { copilot } from "../apps/server/src/copilot.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import { socketPathFor } from "../apps/server/src/paths.ts";
import {
  logsFolderName,
  rawLogFileName,
  rotatedRawLogFileName,
} from "../apps/server/src/raw-log.ts";
import type {
  Agent,
  AgentModel,
  ClientConnection,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  agentTextLength,
  bump,
  checkEdit,
  checkReply,
  checkStop,
  CheckView,
  connectToServer,
  cut,
  defaultTiming,
  describeFailure,
  isFields,
  oneLine,
  openSession,
  readOptional,
  readRawLog,
  result,
  ServerLog,
  startServer,
  stopServer,
  turnTools,
  waitUntilListening,
  type CheckResult,
  type Fields,
  type RunningServer,
  type Timing,
} from "./claude-code-check.ts";
import { checkTools, refined } from "./acp-tools-check.ts";
import type { AnswerOptions } from "./acp-approvals-check.ts";
import {
  type Verdict,
  conversationChecks,
  conversationReport,
  judgement,
  reportedModel,
} from "./acp-conversation-check.ts";
import { type SignalSource } from "./smoke-server.ts";

export function modelListFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return cut(
    "model list: " +
      (message.startsWith("Whaleshark could not list the agent's models.")
        ? "Whaleshark could not list the agent's models."
        : message.includes("did not list its models within")
          ? "the listing timed out"
          : "the agent is unavailable"),
    200,
  );
}

export interface CheckedAgent {
  readonly hooks: AcpHooks;
  /** Relative to the home folder. */
  readonly configFiles: readonly string[];
}

export const checkedAgents: Readonly<Record<string, CheckedAgent>> = {
  [antigravity.id]: {
    hooks: antigravity,
    configFiles: [".gemini/antigravity-cli/settings.json", ".gemini/config/mcp_config.json"],
  },
  [grok.id]: { hooks: grok, configFiles: [] },
  [copilot.id]: { hooks: copilot, configFiles: [] },
};

export const defaultAgentId = antigravity.id;

export const notesFileName = "notes.txt";
export const notesText = "one\ntwo\nthree\n";
export const changedWord = "deux";
const commandEditNote = "the agent used a command, not its file editing tool";
const replacementStep = "switch auto to full access";

export const prompts = {
  reply: "Reply with the single word ok.",
  command: `Run the command \`cat ${notesFileName}\`, then reply with the single word read.`,
  list: "Write the numbers from 1 to 300, one per line, and nothing else.",
  edit: `Change the word two to ${changedWord} in ${notesFileName}, then reply with the single word done.`,
  resume: "Reply with the new word you put in the file, and nothing else.",
} as const;

export const permissionMethod = "session/request_permission";
const updateMethod = "session/update";
const handledUpdates = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "notice",
  "current_mode_update",
  "config_option_update",
]);
const mappedToolKinds = new Set(["execute", "edit", "delete", "move", "read", "search", "fetch"]);
const maxToolCalls = 100_000;
const maxSessionIds = 20;
const maxIdLength = 200;
export const maxListed = 50;
export const maxTextLength = 600;
const sendMethods = new Set(["session/resume", "session/load"]);
const toAgentPrefix = /^(\S+ \S+ )to the agent: (.*)$/;

export type Direction = "from" | "to";

export interface AcpLogged {
  session: string;
  direction: Direction;
  message: Fields;
}

export interface AcpRawLog {
  entries: AcpLogged[];
  stderrLines: number;
  cutEntries: number;
  otherEntries: number;
}

/** Takes the files in the order they were written, the rotated one first. */
export function readAcpRawLog(files: readonly string[]): AcpRawLog {
  const log: AcpRawLog = { entries: [], stderrLines: 0, cutEntries: 0, otherEntries: 0 };
  for (const file of files) {
    for (const line of file.split("\n")) {
      if (line === "") continue;
      const sent = toAgentPrefix.exec(line);
      const direction: Direction = sent ? "to" : "from";
      const reading = readRawLog([sent ? `${sent[1]}${sent[2]}` : line]);
      for (const { session, message } of reading.messages) {
        log.entries.push({ session, direction, message });
      }
      log.stderrLines += reading.stderrLines;
      log.cutEntries += reading.cutEntries;
      log.otherEntries += reading.otherEntries;
    }
  }
  return log;
}

function idOf(message: Fields): string | undefined {
  return typeof message.id === "string" || typeof message.id === "number"
    ? `${typeof message.id}:${message.id}`
    : undefined;
}

function methodOf(message: Fields): string | undefined {
  return typeof message.method === "string" ? message.method : undefined;
}

function nameOf(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

function paramsOf(message: Fields): Fields {
  return isFields(message.params) ? message.params : {};
}

export interface AcpTally {
  updates: Map<string, number>;
  toolKinds: Map<string, number>;
  requests: Map<string, number>;
  notifications: Map<string, number>;
}

export function tallyAcp(entries: readonly AcpLogged[]): AcpTally {
  const tally: AcpTally = {
    updates: new Map(),
    toolKinds: new Map(),
    requests: new Map(),
    notifications: new Map(),
  };
  const kinds = new Map<string, string>();
  for (const { session, direction, message } of entries) {
    if (direction !== "from") continue;
    const method = methodOf(message);
    if (method === undefined) continue;
    if (method !== updateMethod) {
      if (idOf(message) === undefined) bump(tally.notifications, method);
      else if (method !== permissionMethod && method !== "elicitation/create")
        bump(tally.requests, method);
      continue;
    }
    const params = paramsOf(message);
    const update = isFields(params.update) ? params.update : {};
    const type = nameOf(update.sessionUpdate, "(no type)");
    if (!handledUpdates.has(type)) bump(tally.updates, type);
    if (type !== "tool_call" && type !== "tool_call_update") continue;
    const key = `${session}:${nameOf(update.toolCallId, "(no id)")}`;
    if (kinds.has(key) || kinds.size < maxToolCalls) {
      const kind = typeof update.kind === "string" ? update.kind : undefined;
      if (kind !== undefined || !kinds.has(key)) kinds.set(key, kind ?? "(no kind)");
    }
  }
  for (const kind of kinds.values()) if (!mappedToolKinds.has(kind)) bump(tally.toolKinds, kind);
  return tally;
}

const namedFields = new Set(["type", "kind", "status", "sessionUpdate"]);
const maxShapeDepth = 5;
const maxShapeItems = 8;
const maxShapeFields = 24;

function shapeOf(value: unknown, depth = 0): string {
  if (Array.isArray(value)) {
    if (depth >= maxShapeDepth) return "[…]";
    const items = value.slice(0, maxShapeItems).map((item) => shapeOf(item, depth + 1));
    return `[${[...items, ...(value.length > maxShapeItems ? ["…"] : [])].join(", ")}]`;
  }
  if (!isFields(value)) return value === null ? "null" : typeof value;
  if (depth >= maxShapeDepth) return "{…}";
  const fields = Object.entries(value);
  const shown = fields.slice(0, maxShapeFields).map(([name, field]) => {
    const named = namedFields.has(name) && typeof field === "string";
    return `${cut(name, 40)}: ${named ? cut(field, 40) : shapeOf(field, depth + 1)}`;
  });
  return `{${[...shown, ...(fields.length > maxShapeFields ? ["…"] : [])].join(", ")}}`;
}

/** Field names and types, with the value of none but the fields that name a type, kind or status. */
export function toolCallShapes(entries: readonly AcpLogged[]): string[] {
  const numbers = new Map<string, number>();
  const shapes: string[] = [];
  for (const { session, direction, message } of entries) {
    if (direction !== "from" || shapes.length >= maxListed) continue;
    const params = paramsOf(message);
    const asked = methodOf(message) === permissionMethod;
    const call = asked ? params.toolCall : params.update;
    if (!isFields(call)) continue;
    const type = call.sessionUpdate;
    if (!asked && type !== "tool_call" && type !== "tool_call_update") continue;
    const key = `${session}:${nameOf(call.toolCallId, "(no id)")}`;
    const number = numbers.get(key) ?? numbers.size + 1;
    numbers.set(key, number);
    shapes.push(`call ${number}${asked ? ", permission asked" : ""}: ${shapeOf(call)}`);
  }
  return shapes;
}

export interface PermissionObservation {
  offered: string[];
  chosen: string | undefined;
}

export function permissionObservations(entries: readonly AcpLogged[]): PermissionObservation[] {
  const pending = new Map<
    string,
    { observation: PermissionObservation; optionKinds: Map<string, string> }
  >();
  const found: PermissionObservation[] = [];
  for (const { session, direction, message } of entries) {
    const id = idOf(message);
    if (id === undefined) continue;
    const key = `${session}:${id}`;
    if (direction === "from" && methodOf(message) === permissionMethod) {
      if (pending.has(key) || found.length >= maxListed) continue;
      const options = paramsOf(message).options;
      const kindById = new Map<string, string>();
      const offered: string[] = [];
      for (const option of Array.isArray(options) ? options.slice(0, maxListed) : []) {
        if (!isFields(option)) continue;
        const kind = nameOf(option.kind, "(no kind)");
        offered.push(cut(kind, 60));
        if (typeof option.optionId === "string") kindById.set(option.optionId, kind);
      }
      const observation = { offered, chosen: undefined };
      pending.set(key, { observation, optionKinds: kindById });
      found.push(observation);
    } else if (direction === "to" && methodOf(message) === undefined) {
      const entry = pending.get(key);
      if (!entry) continue;
      pending.delete(key);
      const outcome = isFields(message.result) ? message.result.outcome : undefined;
      if (isFields(outcome) && outcome.outcome === "selected") {
        const optionId = typeof outcome.optionId === "string" ? outcome.optionId : "";
        entry.observation.chosen = cut(
          nameOf(entry.optionKinds.get(optionId), "(an unknown option)"),
          60,
        );
      } else if (isFields(outcome)) {
        entry.observation.chosen = "cancelled";
      }
    }
  }
  return found;
}

export function permissionNotes(observations: readonly PermissionObservation[]): string[] {
  if (observations.length === 0) return ["no permission request came"];
  return observations.map(
    (seen, index) =>
      `permission request ${index + 1} offered ${seen.offered.join(", ") || "no options"}; ` +
      `the adapter chose ${seen.chosen ?? "nothing that was logged"}`,
  );
}

export interface Handshake {
  protocolVersion: string | undefined;
  capabilities: string | undefined;
  authMethods: string[];
  modes: string[];
  currentMode: string | undefined;
  configOptions: string[];
  agentSessions: string[];
}

function describeMode(mode: unknown): string | undefined {
  return isFields(mode) && typeof mode.id === "string" ? cut(mode.id, 60) : undefined;
}

function describeOption(option: unknown): string | undefined {
  if (!isFields(option) || typeof option.id !== "string") return undefined;
  const parts = [option.type, option.category].filter((part) => typeof part === "string");
  return `${cut(option.id, 60)}${parts.length === 0 ? "" : ` (${parts.join(", ")})`}`;
}

function listOf(value: unknown, describe: (item: unknown) => string | undefined): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(value) ? value.slice(0, maxListed) : []) {
    const text = describe(item);
    if (text !== undefined) out.push(text);
  }
  return out;
}

export function readHandshake(entries: readonly AcpLogged[]): Handshake {
  const handshake: Handshake = {
    protocolVersion: undefined,
    capabilities: undefined,
    authMethods: [],
    modes: [],
    currentMode: undefined,
    configOptions: [],
    agentSessions: [],
  };
  const asked = new Map<string, string>();
  let sawInitialize = false;
  let sawSession = false;
  const remember = (value: unknown) => {
    if (
      typeof value === "string" &&
      value !== "" &&
      !handshake.agentSessions.includes(value) &&
      handshake.agentSessions.length < maxSessionIds
    ) {
      handshake.agentSessions.push(cut(value, maxIdLength));
    }
  };
  for (const { session, direction, message } of entries) {
    const id = idOf(message);
    const method = methodOf(message);
    if (direction === "to" && method !== undefined) {
      if (id !== undefined) asked.set(`${session}:${id}`, method);
      if (sendMethods.has(method)) remember(paramsOf(message).sessionId);
      continue;
    }
    if (direction !== "from" || method !== undefined || id === undefined) continue;
    const answered = asked.get(`${session}:${id}`);
    const body = isFields(message.result) ? message.result : undefined;
    if (body === undefined) continue;
    if (answered === "initialize" && !sawInitialize) {
      sawInitialize = true;
      handshake.protocolVersion =
        typeof body.protocolVersion === "number" ? String(body.protocolVersion) : "(none)";
      handshake.capabilities = cut(JSON.stringify(body.agentCapabilities ?? null), maxTextLength);
      handshake.authMethods = listOf(body.authMethods, (method) =>
        isFields(method) && typeof method.id === "string" ? cut(method.id, 60) : undefined,
      );
    } else if (answered === "session/new") {
      remember(body.sessionId);
      if (sawSession) continue;
      sawSession = true;
      const modes = isFields(body.modes) ? body.modes : {};
      handshake.modes = listOf(modes.availableModes, describeMode);
      handshake.currentMode =
        typeof modes.currentModeId === "string" ? cut(modes.currentModeId, 60) : undefined;
      handshake.configOptions = listOf(body.configOptions, describeOption);
    }
  }
  return handshake;
}

export type FileHashes = ReadonlyMap<string, string | undefined>;

export function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function hashFiles(
  paths: readonly string[],
  read: (path: string) => Promise<Uint8Array | undefined>,
): Promise<FileHashes> {
  const hashes = new Map<string, string | undefined>();
  for (const path of paths) {
    const bytes = await read(path);
    hashes.set(path, bytes === undefined ? undefined : hashBytes(bytes));
  }
  return hashes;
}

export function hashChanges(before: FileHashes, after: FileHashes): string[] {
  const changes: string[] = [];
  for (const [path, was] of before) {
    const now = after.get(path);
    if (was === now) continue;
    const what = was === undefined ? "was added" : now === undefined ? "was removed" : "changed";
    changes.push(`${path} ${what}`);
  }
  return changes;
}

export function checkAgentsList(agents: readonly Agent[], hooks: AcpHooks): CheckResult {
  const name = "agents.list";
  const agent = agents.find((candidate) => candidate.id === hooks.id);
  if (!agent) return { name, passed: false, reason: `${hooks.id} is not listed` };
  const problems: string[] = [];
  if (agent.state !== "ready") {
    problems.push(
      `the state is ${agent.state}${agent.message ? `: ${oneLine(agent.message)}` : ""}`,
    );
  }
  if (agent.version === null) problems.push("no version");
  if (hooks === grok) {
    const offered = agent.permissionModes;
    if (
      offered?.length !== 2 ||
      offered[0].mode !== "auto" ||
      offered[1].mode !== "full-access" ||
      offered.some((row) => row.enforcedBy !== "agent")
    )
      problems.push("expected agent-enforced auto and full access");
    return result(name, problems, "auto and full access enforced by Grok Build");
  }
  if (hooks === copilot) {
    const offered = agent.permissionModes;
    if (
      offered?.length !== 3 ||
      offered[0].mode !== "ask" ||
      offered[1].mode !== "auto" ||
      offered[2].mode !== "full-access" ||
      offered.some((m) => m.enforcedBy !== "agent")
    )
      problems.push("expected agent-enforced ask, auto and full-access");
    return result(name, problems, "ask, auto and full-access enforced by Copilot");
  }
  const full = agent.permissionModes?.find((offered) => offered.mode === "full-access");
  if (full?.enforcedBy !== "app") {
    problems.push(`full-access is ${full ? `enforced by ${full.enforcedBy}` : "not offered"}`);
  }
  return result(
    name,
    problems,
    `${agent.name} ${agent.version ?? ""} is ready, with full-access enforced by the app`,
  );
}

export function checkCommand(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const commands = items.filter((item) => item.kind === "tool" && item.tool.kind === "command");
  if (commands.length === 0) problems.push("no command item");
  else if (!commands.some((item) => item.kind === "tool" && item.status === "done")) {
    problems.push("no command item is done");
  }
  if (state !== "done") problems.push(describeFailure([...items], state));
  return result("turn 2: a command", problems, "a command item that is done, and the state done");
}

function contentOf(item: TimelineItem): string | undefined {
  switch (item.kind) {
    case "user":
    case "agent":
    case "thinking":
    case "notice":
      return `${item.kind}\n${item.text}`;
    case "tool":
      return `tool\n${JSON.stringify(item.tool)}`;
    default:
      return undefined;
  }
}

export function checkResumeWord(
  earlier: readonly TimelineItem[],
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const word = new RegExp(`\\b${changedWord}\\b`, "i");
  if (!items.some((item) => item.kind === "agent" && word.test(item.text))) {
    problems.push(`no agent item holding the word ${changedWord}`);
  }
  const held = new Set(earlier.map(contentOf));
  const replayed = items.filter((item) => {
    const content = contentOf(item);
    return content !== undefined && held.has(content);
  });
  if (replayed.length > 0) problems.push(`${replayed.length} item(s) appear twice in the timeline`);
  if (state !== "done") problems.push(describeFailure([...items], state));
  return result(
    "turn 5: resume after a restart",
    problems,
    `an agent item holding the word ${changedWord}, no item twice, and the state done`,
  );
}

export interface Report {
  agent: string;
  version: string | null;
  results: readonly CheckResult[];
  handshake: Handshake;
  notes: readonly string[];
  tally: AcpTally;
  toolShapes: readonly string[];
  configChanges: readonly string[];
  configFiles: readonly string[];
  reading: Pick<AcpRawLog, "entries" | "stderrLines" | "cutEntries" | "otherEntries">;
}

function countLines(title: string, counts: ReadonlyMap<string, number>): string[] {
  const rows = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [title, ...(rows.length === 0 ? ["  none"] : rows.map(([name, n]) => `  ${name}: ${n}`))];
}

function listLine(title: string, values: readonly string[]): string {
  return `${title} ${values.length === 0 ? "none" : values.join(", ")}`;
}

export function formatReport(report: Report): string[] {
  const { handshake, reading, tally } = report;
  return [
    `${report.agent} version: ${report.version ?? "not reported"}`,
    `Protocol version initialize returned: ${handshake.protocolVersion ?? "not seen"}`,
    `Capabilities initialize returned: ${handshake.capabilities ?? "not seen"}`,
    listLine("Authentication methods initialize returned:", handshake.authMethods),
    listLine("Modes session/new returned:", handshake.modes),
    `Mode session/new started in: ${handshake.currentMode ?? "none"}`,
    listLine("Config options session/new returned:", handshake.configOptions),
    "Checks:",
    ...report.results.map(
      (check) => `  ${check.passed ? "pass" : "FAIL"}  ${check.name}: ${check.reason}`,
    ),
    "What the permission step showed:",
    ...report.notes.map((note) => `  ${note}`),
    "Shapes of the tool calls the agent sent:",
    ...(report.toolShapes.length === 0 ? ["  none"] : report.toolShapes.map((row) => `  ${row}`)),
    ...countLines("Update types the adapter dropped:", tally.updates),
    ...countLines("Tool kinds the adapter mapped to other:", tally.toolKinds),
    ...countLines("Request methods the adapter declined:", tally.requests),
    ...countLines("Notification methods the adapter dropped:", tally.notifications),
    report.configChanges.length === 0
      ? `Configuration files unchanged: ${report.configFiles.join(", ")}`
      : `Configuration files changed: ${report.configChanges.join("; ")}`,
    listLine("Sessions left in the agent's own history:", handshake.agentSessions),
    `Raw log: ${reading.entries.length} messages, ${reading.stderrLines} stderr lines, ` +
      `${reading.cutEntries} cut entries, ${reading.otherEntries} other entries`,
  ];
}

export interface CheckOptions {
  agent?: string;
  approvals?: boolean;
  usage?: boolean;
  answer?: AnswerOptions["answer"];
  /** The environment the server runs in. The current one when missing. */
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  signals?: SignalSource;
  /** The folder the temporary root is made in. The system's when missing. */
  root?: string;
  timing?: Timing;
}

const stopSignals = ["SIGINT", "SIGTERM"] as const;

type Client = Pick<ClientConnection, "call">;

const maxSettingsBytes = 1024 * 1024;

interface Configuration {
  hashes: FileHashes;
  unchecked: Set<string>;
  trusted: boolean[] | undefined;
}

export async function configuration(
  paths: readonly string[],
  projects: readonly string[],
): Promise<Configuration> {
  const unchecked = new Set<string>();
  let trusted: boolean[] | undefined;
  const hashes = await hashFiles(paths, async (path) => {
    let bytes: Buffer;
    try {
      const file = await open(path, flags.O_RDONLY | flags.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > maxSettingsBytes) {
          unchecked.add(path);
          return;
        }
        bytes = Buffer.alloc(info.size);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== bytes.length || (await file.stat()).size !== offset) {
          unchecked.add(path);
          return;
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unchecked.add(path);
      else if (path.endsWith("/settings.json")) trusted = projects.map(() => false);
      return;
    }
    if (path.endsWith("/settings.json")) {
      try {
        const settings: unknown = JSON.parse(bytes.toString("utf8"));
        if (isFields(settings)) {
          const list = settings.trustedWorkspaces ?? [];
          if (Array.isArray(list) && list.every((entry) => typeof entry === "string"))
            trusted = projects.map((project) => list.includes(project));
        }
      } catch {}
    }
    return bytes;
  });
  return { hashes, unchecked, trusted };
}

export function configurationNotes(before: Configuration, after: Configuration): string[] {
  const unchecked = new Set([...before.unchecked, ...after.unchecked]);
  const checked = new Map([...before.hashes].filter(([path]) => !unchecked.has(path)));
  const notes = [
    hashChanges(checked, after.hashes).length
      ? "Checked settings changed."
      : "No change detected in checked settings.",
  ];
  if (unchecked.size)
    notes.push(`${unchecked.size} file(s) unchecked (over 1 MiB, unreadable or changing).`);
  for (const [i, name] of ["Test project", "Trust probe"].entries()) {
    const was = before.trusted?.[i];
    const now = after.trusted?.[i];
    const state =
      was === undefined || now === undefined
        ? "unknown"
        : was === now
          ? "unchanged"
          : now
            ? "added"
            : "removed";
    notes.push(`${name} in the agent’s trusted workspaces: ${state}.`);
  }
  return notes;
}

interface TurnOptions {
  pinned?: AgentModel;
  models?: AgentModel[];
  timing?: Timing;
  announce?: (name: string) => void;
  person?: AnswerOptions;
}

export function checkedTurns(
  client: Client,
  view: CheckView,
  session: string,
  options: TurnOptions,
) {
  const tools = turnTools(client, view, session, options.timing ?? defaultTiming, options.announce);
  const { person } = options;
  const wait = async (since: number, settled: () => boolean) => {
    if (!person) throw new Error("An interactive terminal is required");
    const { answerUntil } = await import("./acp-approvals-check.ts");
    return answerUntil(client, view, session, since, settled, person);
  };
  const plain = async (
    name: string,
    prompt: string,
    evaluate: (
      items: TimelineItem[],
      state: SessionState | undefined,
      answered: Set<string>,
    ) => CheckResult,
  ) => {
    if (!person)
      return tools.plain(name, prompt, (items, state) => evaluate(items, state, new Set()));
    const { since, seq } = await tools.begin(name, prompt);
    try {
      const answered = await wait(since, tools.settledAfter(seq));
      return evaluate(view.itemsAfter(since), view.state, answered);
    } catch (error) {
      if (view.aborted || person.signal.aborted) throw error;
      await tools.recover(seq);
      return result(name, ["could not obtain a decision or finish the turn in time"], "");
    }
  };
  return { ...tools, plain, wait: person ? wait : undefined };
}

async function stopTurn(
  client: Client,
  view: CheckView,
  sessionId: string,
  timing: Timing,
  tools: ReturnType<typeof checkedTurns>,
): Promise<CheckResult> {
  const name = "turn 3: stop";
  const { since, seq } = await tools.begin(name, prompts.list);
  const settled = tools.settledAfter(seq);
  let streamed = false;
  let elapsedMs: number | undefined;
  try {
    const started = () => {
      streamed = agentTextLength(view.itemsAfter(since)) > 0;
      return streamed || settled();
    };
    if (tools.wait) await tools.wait(since, started);
    else await view.waitFor("the reply to start streaming", timing.turnMs, started);
    if (streamed && !settled()) {
      const stoppedAt = Date.now();
      await client.call("sessions.stop", { session: sessionId });
      await view.waitFor(
        "the turn to stop",
        timing.stopMs,
        () =>
          view.state === "stopped" &&
          view
            .itemsAfter(since)
            .some((item) => item.kind === "turn-end" && item.outcome === "stopped"),
      );
      elapsedMs = Date.now() - stoppedAt;
    }
  } catch (error) {
    if (view.aborted) throw error;
    await tools.recover(seq);
    return tools.failed(name, error);
  }
  return checkStop(view.itemsAfter(since), view.state, streamed, elapsedMs);
}

const changedNotes = Buffer.from(notesText.replace("two", changedWord));

function matchesFile(path: string, expected?: Buffer) {
  let file;
  try {
    file = openSync(path, flags.O_RDONLY | flags.O_NONBLOCK | flags.O_NOFOLLOW);
    if (!fstatSync(file).isFile()) return false;
    if (!expected) return true;
    const bytes = Buffer.alloc(expected.length + 1);
    return (
      readSync(file, bytes) === expected.length &&
      bytes.subarray(0, expected.length).equals(expected)
    );
  } catch {
    return false;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

// Sample at completion, before a later command can take credit for the change.
export class AcpCheckView extends CheckView {
  #observe?: (items: readonly TimelineItem[]) => void;
  watchFile(path: string, expected?: Buffer) {
    const since = this.highestSeq;
    let changedBy: string | null = null;
    this.#observe = matchesFile(path, expected)
      ? undefined
      : (items) => {
          const completed = items.find(
            (item) => item.seq > since && item.kind === "tool" && item.status !== "running",
          );
          if (!completed || !matchesFile(path, expected)) return;
          changedBy = completed.id;
          this.#observe = undefined;
        };
    return () => {
      this.#observe = undefined;
      return changedBy;
    };
  }
  override applyItems(items: readonly TimelineItem[]) {
    super.applyItems(items);
    this.#observe?.(items);
  }
}

export function editedByCommand(
  project: string,
  items: readonly TimelineItem[],
  state: SessionState | undefined,
  changedBy?: string | null,
) {
  const path = join(project, notesFileName);
  return (
    state === "done" &&
    items.some(
      (item) =>
        item.kind === "tool" &&
        item.status === "done" &&
        item.tool.kind === "command" &&
        (changedBy === undefined || item.id === changedBy) &&
        item.tool.command.split(/[\s"'<>;|&]+/u).some((word) => resolve(project, word) === path),
    ) &&
    matchesFile(path, changedNotes)
  );
}

export function confirmedReplacement(ran: boolean, confirmed: boolean, mode: string | undefined) {
  return ran && confirmed && mode === "full-access";
}

export function grokEdit(
  project: string,
  items: TimelineItem[],
  state: SessionState | undefined,
  editor: string | null,
): CheckResult {
  const edit = checkEdit(
    items.filter((item) => item.kind !== "tool" || item.status === "done"),
    state,
  );
  if (!matchesFile(join(project, notesFileName), changedNotes))
    return result(edit.name, ["the file did not have the expected content"], "");
  if (edit.passed || state !== "done") return edit;
  const changed = items.find((item) => item.id === editor);
  return changed?.kind === "tool" && changed.tool.kind === "command" && changed.status === "done"
    ? result(edit.name, [], commandEditNote)
    : edit;
}

export function baseEdit(
  hooks: AcpHooks,
  project: string,
  items: TimelineItem[],
  state: SessionState | undefined,
  editor: string | null,
  edit: CheckResult,
): Verdict {
  if (hooks === grok || hooks === antigravity) return grokEdit(project, items, state, editor);
  if (hooks === copilot && !edit.passed && editedByCommand(project, items, state, editor))
    return {
      ...judgement(edit.name, "unverified"),
      reason: "unverified: the agent used a command",
    };
  return edit;
}

export function checkExit(results: readonly Verdict[]) {
  return results.every(
    (check) =>
      check.passed ||
      check.skipped ||
      check.status === "unverified" ||
      check.status === "unsupported",
  )
    ? 0
    : 1;
}

export interface TurnsRun {
  results: CheckResult[];
  notes: string[];
  session: string;
  agent: Agent | undefined;
  words: string[];
}

/**
 * A turn that fails or times out fails its check and the next turn still runs. An error before the
 * first turn, or an abort of the view, rejects.
 */
export async function runTurns(
  client: Pick<ClientConnection, "call" | "upload">,
  view: CheckView,
  hooks: AcpHooks,
  projectPath: string,
  readEntries: () => Promise<readonly AcpLogged[]>,
  options: TurnOptions = {},
): Promise<TurnsRun> {
  const timing = options.timing ?? defaultTiming;
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  const { agents } = await client.call("agents.list", {});
  const agent = agents.find((candidate) => candidate.id === hooks.id);
  const results: Verdict[] = [checkAgentsList(agents, hooks)];
  const { project } = await client.call("projects.add", { path: projectPath });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const conversation = options.person;
  const models =
    conversation && hooks.models
      ? (options.models ?? (await client.call("agents.models", { agent: hooks.id })).models).slice(
          0,
          maxListed,
        )
      : [];
  if (conversation)
    results.push(
      judgement("model listing and cleanup", hooks.models ? models.length > 0 : "unsupported"),
    );
  const first = options.pinned ?? models[0];
  const { session } = await client.call("sessions.start", {
    ...(first && { model: first.id, thinkingLevel: first.defaultThinkingLevel ?? undefined }),
    project: project.id,
    agent: hooks.id,
    mode: hooks === grok ? "auto" : hooks === copilot ? "ask" : "full-access",
  });
  view.watch(session.id);
  view.applyItems((await client.call("timeline.subscribe", { session: session.id })).items);
  await view.waitFor(
    "the new session in the directory",
    timing.stopMs,
    () => view.session !== undefined,
  );
  const tools = checkedTurns(client, view, session.id, options);
  const deadline = Date.now() + 120_000;
  if (hooks === copilot) options.announce?.("Copilot in ask");
  results.push(await tools.plain("turn 1: a reply", prompts.reply, checkReply));
  if (hooks === copilot && view.state === "error") {
    const probe = await import("./copilot-check.ts");
    const notes = probe.openingRefusal(await readEntries(), session.id, view.itemsAfter(0));
    if (notes)
      return { results: results.slice(0, -1), notes, session: session.id, agent, words: [] };
  }
  const stopped = { results, notes: [], session: session.id, agent, words: [] };
  if (hooks === grok) {
    const name = replacementStep;
    const entries = await readEntries();
    const refused = refusedOpening(entries, session.id);
    if (refused || grokFailure(view)) {
      if (refused) results.pop();
      results.push({
        name,
        passed: true,
        skipped: true,
        reason: "skipped after the first turn failed",
      });
      return stopped;
    }
    let ran = false;
    try {
      const since = view.highestSeq;
      let changed = false;
      const replacement = client
        .call("sessions.setMode", { session: session.id, mode: "full-access" })
        .finally(() => {
          changed = true;
          view.watch(session.id);
        });
      await Promise.all([replacement, tools.wait?.(since, () => changed)]);
      ran = (await tools.plain(name, prompts.reply, checkReply)).passed;
    } catch (error) {
      if (view.aborted) throw error;
    }
    const log = await readEntries();
    const evidence = grokReport(log, session.id, true, "auto", true)[0]!;
    const passed = confirmedReplacement(ran, evidence.passed, view.session?.data.mode);
    results.push({
      name,
      passed,
      reason: passed
        ? "full access confirmed"
        : evidence.passed
          ? "prompt failed"
          : evidence.reason,
    });
    if (!passed) return stopped;
  }
  if (conversation) {
    const title = hooks.titleModel && hooks.titleSetup && (hooks.titleDelete || hooks.forget);
    if (title) {
      const changed = () => refined(view.session?.data.title, prompts.reply);
      await view.waitFor("a refined session title", deadline - Date.now(), changed).catch(() => {});
      results.push(judgement("title refinement", Date.now() <= deadline && changed()));
      results.push(
        judgement("title model, isolation and deletion outside the session log", "unverified"),
      );
    } else results.push(judgement("title refinement", "unsupported"));
  }
  if (first) results.push(judgement("starting model", reportedModel(view.itemsAfter(0), first)));
  const before = options.person && hooks !== antigravity ? 0 : (await readEntries()).length;
  const command =
    hooks === copilot && options.person
      ? (await import("./copilot-check.ts")).commandPrompt
      : prompts.command;
  const commandResult = await tools.plain("turn 2: a command", command, (items, state) => {
    if (hooks === antigravity && items.some((item) => item.kind === "request"))
      return result("turn 2: a command", ["unexpected request"], "");
    return checkCommand(items, state);
  });
  if (hooks === antigravity && commandResult.passed) {
    const { commandGranted } = await import("./acp-approvals-check.ts");
    const entries = (await readEntries())
      .slice(before)
      .filter((entry) => entry.session === session.id);
    results.push(
      commandGranted(entries, "cat " + notesFileName)
        ? commandResult
        : result(commandResult.name, ["missing full-access command grant"], ""),
    );
  } else results.push(commandResult);
  const notes = options.person
    ? []
    : permissionNotes(permissionObservations((await readEntries()).slice(before)));
  if (hooks === grok && grokFailure(view)) return stopped;
  results.push(await stopTurn(client, view, session.id, timing, tools));
  if (hooks === grok && grokFailure(view)) return stopped;
  const beforeEdit = view.highestSeq;
  const changedBy =
    view instanceof AcpCheckView
      ? view.watchFile(join(projectPath, notesFileName), changedNotes)
      : undefined;
  const edit = await tools.plain("turn 4: an edit", prompts.edit, checkEdit);
  const editor = changedBy?.() ?? null;
  const editItems = view.itemsAfter(beforeEdit);
  results.push(baseEdit(hooks, projectPath, editItems, view.state, editor, edit));
  if (hooks === grok && grokFailure(view)) return stopped;
  const extra = conversation
    ? await conversationChecks(
        client,
        view,
        hooks,
        projectPath,
        session.id,
        conversation,
        readEntries,
        models,
        options.announce,
        !!options.pinned,
      )
    : undefined;
  results.push(...(extra?.results ?? []));
  if (conversation)
    results.push(
      ...(await checkTools(
        client,
        view,
        hooks,
        session.id,
        conversation,
        readEntries,
        false,
        options.announce,
      )),
    );
  return { results, notes, session: session.id, agent, words: extra?.words ?? [] };
}

/** Rejects on an error before the turn or on an abort of the view. */
export async function runResumeTurn(
  client: Client,
  view: CheckView,
  sessionId: string,
  options: TurnOptions = {},
): Promise<CheckResult> {
  const timing = options.timing ?? defaultTiming;
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  view.watch(sessionId);
  view.applyItems((await client.call("timeline.subscribe", { session: sessionId })).items);
  await view.waitFor(
    "the session in the directory",
    timing.stopMs,
    () => view.session !== undefined,
  );
  const earlier = [...view.items.values()];
  const { plain } = checkedTurns(client, view, sessionId, options);
  return plain("turn 5: resume after a restart", prompts.resume, (items, state) =>
    checkResumeWord(earlier, items, state),
  );
}

/**
 * Resolves with the exit code: 0 when every check passed, 1 when one failed or the check could not
 * run, 128 plus the signal's number when interrupted. Its temporary folders are deleted also on
 * failure and on SIGINT or SIGTERM.
 */
export async function runAcpCheck(options: CheckOptions = {}): Promise<number> {
  const out = options.out ?? ((line) => console.log(line));
  if (options.approvals && !options.answer && (!process.stdin.isTTY || !process.stderr.isTTY)) {
    out("Run the approvals check in an interactive terminal to answer the requests.");
    return 1;
  }
  const agentId = options.agent ?? defaultAgentId;
  const checked = Object.hasOwn(checkedAgents, agentId) ? checkedAgents[agentId] : undefined;
  if (!checked) {
    out(`Unknown agent. Known: ${Object.keys(checkedAgents).join(", ")}`);
    return 1;
  }
  if (
    options.usage &&
    (options.approvals || ![antigravity, copilot, grok].includes(checked.hooks))
  ) {
    out("Choose antigravity --usage, copilot --usage or grok --usage on its own.");
    return 1;
  }
  const isCopilot = checked.hooks === copilot;
  if (!options.usage && !options.answer && (!process.stdin.isTTY || !process.stderr.isTTY)) {
    out(
      isCopilot
        ? "Run the Copilot check in an interactive terminal to answer the requests."
        : "Run the ACP check in an interactive terminal to answer the requests.",
    );
    return 1;
  }
  const probe = isCopilot && !options.usage ? await import("./copilot-check.ts") : undefined;
  const signals = options.signals ?? process;
  const env: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    WHALESHARK_TERMINAL_HOST: "detached",
  };
  if (checked.hooks === grok && env.CHECK_MODEL) {
    env.WHALESHARK_GROK_CHECK_MODEL = env.CHECK_MODEL;
    out("Grok Build model " + oneLine(env.CHECK_MODEL));
  }
  const home = env.HOME ?? homedir();
  const configPaths = checked.configFiles.map((file) => join(home, file));
  let view = new AcpCheckView();
  let log = new ServerLog();
  let interrupted: NodeJS.Signals | undefined;
  const current: { server?: RunningServer } = {};
  let tempRoot: string | undefined;
  let modelLog: (() => Promise<readonly AcpLogged[]>) | undefined;
  const controller = new AbortController();
  const onSignal = (signal: NodeJS.Signals) => {
    controller.abort();
    interrupted ??= signal;
    view.abort(`received ${signal}`);
    if (current.server?.running) current.server.child.kill("SIGTERM");
  };
  for (const signal of stopSignals) signals.on(signal, onSignal);
  const interruptedCode = () => 128 + (interrupted ? constants.signals[interrupted] : 0);
  let connection: Awaited<ReturnType<typeof connectToServer>> | undefined;
  const startListening = async (dataDir: string): Promise<RunningServer | undefined> => {
    const started = startServer(dataDir, env, log);
    current.server = started;
    const listening = await waitUntilListening(started, log, () => interrupted !== undefined);
    if (listening) return started;
    if (!interrupted) out("The server did not start listening.");
    return undefined;
  };
  const cannotRun = () => {
    out(probe ? "The Copilot check could not run." : "The ACP check could not run.");
    return 1;
  };
  try {
    tempRoot = await mkdtemp(join(options.root ?? tmpdir(), "ws-acp-"));
    const dataDir = join(tempRoot, "data");
    const project = join(tempRoot, "project");
    await mkdir(dataDir);
    await mkdir(project);
    if (!options.usage) await writeFile(join(project, notesFileName), notesText);
    const rawLogFiles = () =>
      Promise.all(
        [rotatedRawLogFileName, rawLogFileName].map((name) =>
          readOptional(join(dataDir, logsFolderName, name)),
        ),
      ).then((texts) => texts.filter((text) => text !== undefined));
    const readEntries = async () => readAcpRawLog(await rawLogFiles()).entries;
    if (probe) modelLog = readEntries;
    const trustProject = join(tempRoot, "trust");
    const projects = [project, trustProject];
    const configBefore = options.approvals ? await configuration(configPaths, projects) : undefined;
    const settings = await probe?.loginSettings(home, env);
    const reportSettings = async () => {
      if (!probe || !settings) return;
      for (const note of probe.settingsNotes(settings, await probe.loginSettings(home, env)))
        out(note);
    };
    const announce = (name: string) => out(`Running ${name}`);

    const first = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!first) return 1;
    connection = await connectToServer(socketPathFor(dataDir), view);
    let pinned: AgentModel | undefined;
    let models: AgentModel[] | undefined;
    if (
      checked.hooks.models &&
      (env.CHECK_MODEL !== undefined || (!options.approvals && !options.usage))
    ) {
      try {
        models = (await connection.client.call("agents.models", { agent: agentId })).models;
      } catch (error) {
        const reason = modelListFailure(error);
        out(reason);
        const steps = options.approvals
          ? [
              "agents.list",
              "accept-edits",
              "approve command",
              "deny command",
              "auto command",
              "full-access command",
            ]
          : options.usage
            ? ["Plan limits", "Short turn", "Session and model reports for the whole turn"]
            : [
                "agents.list",
                "model listing and cleanup",
                "starting model",
                "turn 1: a reply",
                "title refinement",
                "turn 2: a command",
                "turn 3: stop",
                "turn 4: an edit",
                "model switch",
                "commands",
                "compaction",
                "context",
                "images",
                "files",
                "attachments and a mention",
                "steering",
                "HTTP MCP tools",
                "relayed MCP servers",
                "resume after restart",
              ];
        for (const step of steps) out(cut("unverified  " + step + ": " + reason, 200));
        return 0;
      }
    }
    if (env.CHECK_MODEL !== undefined) {
      if (models) {
        pinned = models.find((row) => row.id === env.CHECK_MODEL);
        if (!pinned) {
          out("FAIL  CHECK_MODEL is not offered by the agent.");
          return 1;
        }
        out("CHECK_MODEL " + oneLine(pinned.id));
      } else if (checked.hooks !== grok || !env.CHECK_MODEL)
        out("CHECK_MODEL is not applicable to this agent.");
    }
    if (options.usage) {
      const { checkAcpUsage } = await import("./acp-usage-check.ts");
      const passed = await checkAcpUsage(
        connection.client,
        view,
        checked.hooks,
        project,
        readEntries,
        options.timing ?? defaultTiming,
        controller.signal,
        out,
        options.env,
        pinned?.id,
      );
      connection.close();
      connection = undefined;
      const shutdown = await stopServer(first, "server shutdown");
      if (interrupted) return interruptedCode();
      return passed && shutdown.passed ? 0 : 1;
    }
    const checkingGrok = checked.hooks === grok;
    const showOpening = (checks: readonly Verdict[]) => {
      for (const check of checks)
        out(
          cut(
            `${check.status ?? (check.skipped ? "not checked" : check.passed ? "pass" : "FAIL")}  ${check.name}: ${check.reason}`,
            maxTextLength,
          ),
        );
    };
    let autoSession: string | undefined;
    let fullSession: string | undefined;
    let autoError: string | undefined;
    const reportGrokFailure = async (completed: readonly Verdict[]) => {
      if (!checkingGrok) return false;
      const entries = await readEntries();
      const firstId = autoSession ?? view.session?.id;
      if (!firstId) return false;
      const replacement = completed.find((step) => step.name === replacementStep);
      const launches = [
        {
          id: firstId,
          mode: "auto" as const,
          error: autoError,
          switched: replacement && !replacement.skipped,
        },
        ...(fullSession
          ? [{ id: fullSession, mode: "full-access" as const, error: undefined, switched: false }]
          : []),
      ];
      const messages = new Set<string>();
      let refusal: string | undefined;
      const reports = launches.map(({ id, mode, error, switched }) => {
        const checks = grokReport(entries, id, false, mode, switched);
        const message = view.session?.id === id ? grokFailure(view) : error;
        if (refusedOpening(entries, id)) refusal ??= checks[0]!.reason;
        else if (message) messages.add(message);
        return checks;
      });
      if (!refusal && !messages.size) return false;
      const failedStep = replacement?.skipped
        ? completed.find((step) => step.name === "turn 1: a reply")
        : replacement && !replacement.passed
          ? replacement
          : undefined;
      for (const line of conversationReport(completed.filter((step) => step !== failedStep)))
        out(line);
      for (const step of completed)
        if (step.reason === commandEditNote) out("note  " + step.reason);
      if (failedStep && !messages.size) out("FAIL  " + failedStep.name + ": " + failedStep.reason);
      for (const [index, checks] of reports.entries()) {
        out(index === 0 ? "First session" : "Second session");
        showOpening(checks);
      }
      for (const message of messages)
        out(cut("FAIL  " + (failedStep?.name ?? "prompt") + ": " + message, 200));
      const reason = refusal ? "opening refused (" + refusal + ")" : "prompt failed (see above)";
      for (const line of conversationReport(grokDependents(reason, !!options.approvals, completed)))
        out(line);
      return true;
    };
    if (checkingGrok) {
      const agent = (await connection.client.call("agents.list", {})).agents.find(
        (a) => a.id === grok.id,
      );
      out("Grok Build " + (agent?.version ?? "unknown") + " · grok " + grok.args.join(" "));
    }
    const turns: TurnOptions = {
      models,
      pinned,
      timing: options.timing,
      announce,
      person: {
        signal: controller.signal,
        timing: options.timing ?? defaultTiming,
        answer: options.answer,
      },
    };
    if (options.approvals) {
      const { runApprovalChecks, approvalNotes } = await import("./acp-approvals-check.ts");
      const results = await runApprovalChecks(connection.client, view, checked.hooks, {
        model: pinned?.id,
        project,
        trustProject,
        readEntries,
        answer: options.answer,
        announce,
        launched: (session) =>
          log
            .tail()
            .some(
              (line) =>
                line.includes("Started the agent process ") &&
                line.endsWith("for session " + session),
            ),
        signal: controller.signal,
        timing: options.timing ?? defaultTiming,
      });
      const main = checkingGrok ? view.session : undefined;
      let secondOpening: Verdict[] = [];
      if (main) {
        autoSession = main.id;
        autoError = grokFailure(view);
        const timing = turns.person!.timing;
        const other = await openSession(
          connection.client,
          view,
          main.data.project,
          "full-access",
          timing,
          grok.id,
          { model: pinned?.id },
        );
        fullSession = other;
        const stopped = await stopTurn(
          connection.client,
          view,
          other,
          timing,
          checkedTurns(connection.client, view, other, turns),
        );
        if (await reportGrokFailure(results)) return 1;
        secondOpening = grokReport(await readEntries(), other, false, "full-access");
        results.push({ ...stopped, name: "stop the second session" });
        view.watch(main.id);
        view.applyItems(
          (await connection.client.call("timeline.subscribe", { session: main.id })).items,
        );
        const before = (await readEntries()).length;
        const reply = await checkedTurns(connection.client, view, main.id, turns).plain(
          "continue the first session",
          prompts.reply,
          checkReply,
        );
        if (await reportGrokFailure(results)) return 1;
        const continued = (await readEntries())
          .slice(before)
          .filter((e) => e.session === main.id && e.direction === "to");
        results.push(
          judgement(
            "first session continued independently",
            reply.passed &&
              continued.some((e) => e.message.method === "session/prompt") &&
              !continued.some((e) => e.message.method === "initialize"),
          ),
        );
      }
      connection.close();
      connection = undefined;
      results.push(await stopServer(first, "server shutdown"));
      if (main && !interrupted) {
        view = new AcpCheckView();
        log = new ServerLog();
        const second = await startListening(dataDir);
        if (!second) return 1;
        connection = await connectToServer(socketPathFor(dataDir), view);
        view.applyEntities((await connection.client.call("directory.subscribe", {})).entities);
        view.watch(main.id);
        view.applyItems(
          (await connection.client.call("timeline.subscribe", { session: main.id })).items,
        );
        const reply = await checkedTurns(connection.client, view, main.id, turns).plain(
          "resume after restart",
          prompts.reply,
          checkReply,
        );
        if (await reportGrokFailure(results)) return 1;
        results.push({ ...reply, name: "resume after restart" });
        connection.close();
        connection = undefined;
        results.push(
          await stopServer(second, "server shutdown after resume"),
          ...grokReport(await readEntries(), main.id),
        );
      }
      if (interrupted) return interruptedCode();
      if (checkingGrok) {
        if (main) out("First session");
        showOpening(results);
        if (main) {
          out("Second session");
          showOpening(secondOpening);
        }
        return checkExit([...results, ...secondOpening]);
      }
      for (const check of results) {
        for (const line of check.refusal ?? []) out(line);
        const mark = check.unverified
          ? "unverified"
          : !check.passed
            ? "FAIL"
            : check.skipped
              ? "skip"
              : "pass";
        out(cut(`${mark}  ${check.name}: ${check.reason}`, maxTextLength));
        if (check.note) out(check.note);
      }
      const entries = await readEntries();
      for (const line of approvalNotes(entries, checked.hooks)) out(line);
      if (probe) await reportSettings();
      else if (configBefore)
        for (const line of configurationNotes(
          configBefore,
          await configuration(configPaths, projects),
        ))
          out(line);
      return results.every((check) => check.passed) ? 0 : 1;
    }
    const results: Verdict[] = [];
    const copilotExit = () =>
      results.every(
        (check) => check.passed || check.status === "unverified" || check.status === "unsupported",
      )
        ? 0
        : 1;
    let words: string[];
    let session: string;
    const additionalSessions: string[] = [];
    let version: string | null = null;
    try {
      const run = await runTurns(
        connection.client,
        view,
        checked.hooks,
        project,
        readEntries,
        turns,
      );
      if (probe && run.notes.length) {
        for (const line of run.notes) out(line);
        for (const name of [
          "reply",
          "command permission",
          "stop",
          "edit",
          "conversation checks",
          "resume",
          "question",
        ])
          out("unverified  " + name + ": " + run.notes[0]);
      }
      results.push(...run.results);
      if (probe && view.session) {
        const projectId = view.session.data.project;
        for (const mode of ["auto", "full-access"] as const) {
          const id = await openSession(
            connection.client,
            view,
            projectId,
            mode,
            turns.person!.timing,
            copilot.id,
            { model: pinned?.id },
          );
          const before = (await readEntries()).length;
          const reply = await checkedTurns(connection.client, view, id, turns).plain(
            "Copilot in " + mode,
            prompts.reply,
            checkReply,
          );
          const log = await readEntries();
          additionalSessions.push(id);
          const refusal = probe.openingRefusal(log, id, view.itemsAfter(0));
          if (refusal) {
            for (const line of refusal) out(line);
            out("unverified  " + mode + " opening: " + refusal[0]);
            continue;
          }
          results.push(
            judgement(
              mode + " opening",
              reply.passed && probe.copilotApprovalTurn(log, id, before, prompts.reply, mode),
            ),
          );
        }
      }
      if (probe && run.notes.length) {
        for (const line of conversationReport(results)) out(line);
        await reportSettings();
        return copilotExit();
      }
      words = run.words;
      session = run.session;
      version = run.agent?.version ?? null;
      if (checkingGrok && view.session) {
        autoSession = session;
        autoError = grokFailure(view);
        fullSession = await openSession(
          connection.client,
          view,
          view.session.data.project,
          "full-access",
          turns.person!.timing,
          grok.id,
        );
        const fullReply = await checkedTurns(connection.client, view, fullSession, turns).plain(
          "full access",
          prompts.reply,
          checkReply,
        );
        if (await reportGrokFailure(results)) return 1;
        results.push({ ...fullReply, name: "full access reply" });
      }
    } catch {
      if (!interrupted && (await reportGrokFailure(results))) return 1;
      return interrupted ? interruptedCode() : cannotRun();
    }
    connection.close();
    connection = undefined;
    results.push(await stopServer(first, "the server stops on SIGTERM"));
    if (interrupted) return interruptedCode();

    view = new AcpCheckView();
    log = new ServerLog();
    const second = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!second) return 1;
    connection = await connectToServer(socketPathFor(dataDir), view);
    try {
      const beforeResume = words.length
        ? ((await connection.client.call("timeline.fetch", { session })).items.at(-1)?.seq ?? 0)
        : 0;
      const beforeLoad = probe ? (await readEntries()).length : 0;
      const resumedTurn = await runResumeTurn(connection.client, view, session, turns);
      if (await reportGrokFailure(results)) return 1;
      results.push(resumedTurn);
      if (probe && view.state === "error") {
        const refusal = probe.openingRefusal(
          (await readEntries()).slice(beforeLoad),
          session,
          view.itemsAfter(beforeResume),
        );
        if (refusal) {
          for (const line of refusal) out(line);
          out("unverified  resume and question: " + refusal[0]);
          results.pop();
          for (const line of conversationReport(results)) out(line);
          await reportSettings();
          return copilotExit();
        }
      }
      if (words.length) {
        const resumed = view.itemsAfter(beforeResume);
        const queued = (await connection.client.call("sessions.queue", { session })).entries;
        results.push(
          judgement(
            "no late steering after resume",
            words.every(
              (word) =>
                !resumed.some(
                  (item) =>
                    (item.kind === "agent" || item.kind === "user") && item.text.includes(word),
                ) &&
                queued.filter((entry) => entry.text === word).length +
                  view.itemsAfter(0).filter((item) => item.kind === "user" && item.text === word)
                    .length ===
                  1,
            ),
          ),
        );
      }
      if (turns.person)
        results.push(
          ...(await checkTools(
            connection.client,
            view,
            checked.hooks,
            session,
            turns.person,
            readEntries,
            true,
            announce,
          )),
        );
      if (probe)
        results.push(
          await checkedTurns(connection.client, view, session, turns).plain(
            "turn 6: a question",
            probe.questionPrompt,
            probe.checkQuestion,
          ),
        );
    } catch {
      if (!interrupted && (await reportGrokFailure(results))) return 1;
      return interrupted ? interruptedCode() : cannotRun();
    }
    connection.close();
    connection = undefined;
    results.push(await stopServer(second, "the server stops on SIGTERM after the restart"));
    if (interrupted) return interruptedCode();

    const reading = readAcpRawLog(await rawLogFiles());
    if (probe) {
      const report = probe.copilotReport(reading.entries, session, additionalSessions);
      results.push(...report.checks);
      out(`GitHub Copilot CLI version: ${version ?? "not reported"}`);
      for (const check of results.slice(0, maxListed))
        out(
          check.status
            ? conversationReport([check])[0]!
            : cut(
                `${check.passed ? "pass" : "FAIL"}  ${check.name}${check.passed || report.checks.includes(check) ? ": " + check.reason : ""}`,
                maxTextLength,
              ),
        );
      for (const note of report.notes) out(note);
      await reportSettings();
      return copilotExit();
    }
    for (const line of conversationReport(results)) out(line);
    for (const step of results) if (step.reason === commandEditNote) out("note  " + step.reason);
    if (checkingGrok) {
      const report = [
        ...grokReport(reading.entries, session, true, "auto", true),
        ...(fullSession ? grokReport(reading.entries, fullSession, false, "full-access") : []),
      ];
      showOpening(report);
      results.push(...report);
    }
    return checkExit(results);
  } catch {
    if (interrupted) return interruptedCode();
    if (!options.approvals) return cannotRun();
    out("Could not complete the approvals check.");
    return 1;
  } finally {
    connection?.close();
    if (current.server?.running) {
      current.server.child.kill("SIGKILL");
      await current.server.exited;
    }
    if (probe && modelLog) {
      for (const line of probe.sessionModels(await modelLog().catch(() => []))) out(line);
    }
    if (tempRoot !== undefined) await rm(tempRoot, { recursive: true, force: true });
    for (const signal of stopSignals) signals.off(signal, onSignal);
  }
}
