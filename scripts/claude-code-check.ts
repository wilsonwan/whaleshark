import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dollarMicros } from "../apps/server/src/claude-code-usage.ts";
import { ClaudeCodeMapping } from "../apps/server/src/claude-code-mapping.ts";
import { serverArgs, socketPathFor } from "../apps/server/src/paths.ts";
import {
  logsFolderName,
  rawLogFileName,
  rotatedRawLogFileName,
} from "../apps/server/src/raw-log.ts";
import {
  modelIdSchema,
  ClientConnection,
  type Answer,
  type Entity,
  type KnownEvent,
  type PermissionMode,
  type SessionState,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  claudeProjectsFolder,
  conversationProjectFiles,
  countSessionFiles,
  observeModels,
  runConversationChecks,
} from "./claude-code-conversation-check.ts";
import { listenTimeoutMs, type SignalSource } from "./smoke-server.ts";

export const claudeCodeAgent = "claudecode";
export const notesFileName = "notes.txt";
export const notesText = "one\ntwo\nthree\n";

/** Claude Code 2.1.345 runs a read-only command such as `echo` without asking, so this one writes. */
export const approvedCommand = "touch approved.txt";

export const prompts = {
  title: "Reply with the single word ok",
  reply: "Reply with the single word ok.",
  tools: `Use your Read tool once on ${notesFileName}, then your Bash tool once to run \`echo ok\`, then reply with one word.`,
  list: "Write the numbers from 1 to 300, one per line, and nothing else.",
  edit: `Use your Edit tool once to change the word two to 2 in ${notesFileName}, then reply with one word.`,
  resume: "What single word did you reply with first?",
  approve: `Run the command \`${approvedCommand}\`, then reply with the single word done.`,
  question:
    "Use your question tool to ask me one question with the options red and blue, then reply with the colour I chose.",
} as const;

export const chosenColour = "blue";
export const trustedWord = "kumquat";
export const probeName = "wsprobe";
export const allowOnceChoice = "allow-once";
export const denyChoice = "deny";

export interface Timing {
  turnMs: number;
  stopMs: number;
}

export const defaultTiming: Timing = { turnMs: 3 * 60_000, stopMs: 6_000 };

const maxKinds = 200;
const maxKindLength = 60;
const maxReasonLength = 200;
const maxAnswersPerTurn = 8;
const maxSettingSourcesLength = 100;
const maxServerLogLines = 40;
const maxServerLogLineLength = 500;
const serverStopMs = 30_000;
const controlTypes = new Set(["control_response", "control_request", "keep_alive"]);
const mappedBlockTypes = new Set(["text", "thinking", "redacted_thinking", "tool_use"]);

export type Fields = Readonly<Record<string, unknown>>;

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cut(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

export function oneLine(text: string, limit = maxReasonLength): string {
  return cut(text.split("\n")[0]?.trim() ?? "", limit);
}

export interface LoggedMessage {
  session: string;
  message: Fields;
}

export interface RawLogReading {
  messages: LoggedMessage[];
  stderrLines: number;
  /** Entries cut at the raw log's size limit, which hold no whole message. */
  cutEntries: number;
  /** Entries that are neither a message, a batch of messages nor Claude Code's stderr. */
  otherEntries: number;
}

const entryPattern = /^(\S+) (\S+) (.*)$/;

/**
 * Reads the text of the raw log's files, the rotated one first. An entry's text is a JSON object
 * (one message), a JSON array (a batch of partial messages), `stderr: ` and a line, or something
 * else, which is counted and skipped.
 */
export function readRawLog(files: readonly string[]): RawLogReading {
  const reading: RawLogReading = { messages: [], stderrLines: 0, cutEntries: 0, otherEntries: 0 };
  for (const file of files) {
    for (const line of file.split("\n")) {
      if (line === "") continue;
      const entry = entryPattern.exec(line);
      if (!entry) {
        reading.otherEntries++;
        continue;
      }
      const session = entry[2] as string;
      const text = entry[3] as string;
      if (text.startsWith("stderr: ")) {
        reading.stderrLines++;
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        if (text.endsWith("…")) reading.cutEntries++;
        else reading.otherEntries++;
        continue;
      }
      for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
        if (isFields(message)) reading.messages.push({ session, message });
        else reading.otherEntries++;
      }
    }
  }
  return reading;
}

export interface DroppedTally {
  /** Message kinds that made the adapter report nothing. */
  dropped: Map<string, number>;
  /** Block types of complete assistant messages that the adapter does not map. */
  blocks: Map<string, number>;
  /** Messages the SDK consumes itself, by type. */
  control: Map<string, number>;
  /** What the adapter called unreadable, by its reason. */
  unreadable: Map<string, number>;
}

export function bump(counts: Map<string, number>, name: string, by = 1): void {
  const key = counts.has(name) || counts.size < maxKinds ? cut(name, maxKindLength) : "(other)";
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function typeName(message: Fields): string {
  return typeof message.type === "string" ? message.type : "(no type)";
}

/** `type`, `type:subtype`, `stream_event:<event type>` or `stream_event:<delta type>`. */
export function messageKind(message: Fields): string {
  const type = typeName(message);
  if (type === "stream_event") {
    const event = isFields(message.event) ? message.event : {};
    const delta = isFields(event.delta) ? event.delta : {};
    const name =
      event.type === "content_block_delta" && typeof delta.type === "string"
        ? delta.type
        : event.type;
    return `stream_event:${typeof name === "string" ? name : "(no type)"}`;
  }
  return typeof message.subtype === "string" ? `${type}:${message.subtype}` : type;
}

function contentBlocks(message: Fields): readonly unknown[] {
  const inner = message.message;
  return isFields(inner) && Array.isArray(inner.content) ? inner.content : [];
}

function blockTypeName(block: unknown): string {
  return isFields(block) && typeof block.type === "string" ? block.type : "(no type)";
}

/**
 * Feeds the messages, in order, to the adapter's own mapping, one for each session, and counts
 * the kinds of message that made it report nothing.
 */
export function tallyDropped(messages: readonly LoggedMessage[]): DroppedTally {
  const tally: DroppedTally = {
    dropped: new Map(),
    blocks: new Map(),
    control: new Map(),
    unreadable: new Map(),
  };
  const mappings = new Map<string, { mapping: ClaudeCodeMapping; reports: { count: number } }>();
  for (const { session, message } of messages) {
    const type = typeName(message);
    if (controlTypes.has(type)) {
      bump(tally.control, type);
      continue;
    }
    let held = mappings.get(session);
    if (!held) {
      const reports = { count: 0 };
      const handled = () => {
        reports.count++;
      };
      const mapping = new ClaudeCodeMapping({
        report: handled,
        drop: (reason) => bump(tally.unreadable, reason),
        init: () => undefined,
        startupFailed: () => {},
        consumed: handled,
        commands: handled,
        compactionStarting: () => {},
        compactionEnded: handled,
      });
      held = { mapping, reports };
      mappings.set(session, held);
    }
    const before = held.reports.count;
    held.mapping.message(message);
    if (held.reports.count === before) bump(tally.dropped, messageKind(message));
    if (type === "assistant") {
      for (const block of contentBlocks(message)) {
        const name = blockTypeName(block);
        if (!mappedBlockTypes.has(name)) bump(tally.blocks, name);
      }
    }
  }
  return tally;
}

function orderLabel(message: Fields): string {
  const type = typeName(message);
  if (type === "stream_event") {
    const event = isFields(message.event) ? message.event : {};
    const name = typeof event.type === "string" ? event.type : "(no type)";
    const detail =
      name === "content_block_start"
        ? isFields(event.content_block)
          ? event.content_block.type
          : undefined
        : name === "content_block_delta"
          ? isFields(event.delta)
            ? event.delta.type
            : undefined
          : undefined;
    return typeof detail === "string" ? `${name}:${detail}` : name;
  }
  if (type === "assistant") {
    const blocks = contentBlocks(message).map(blockTypeName);
    return blocks.length > 0 ? `assistant:${blocks.join("+")}` : "assistant";
  }
  return messageKind(message);
}

/**
 * The order of the messages of the first session's first turn, up to its `result`, with runs of
 * the same message written as `label×count`.
 */
export function summariseOrder(messages: readonly LoggedMessage[]): string {
  const session = messages[0]?.session;
  const runs: { label: string; count: number }[] = [];
  for (const entry of messages) {
    if (entry.session !== session || controlTypes.has(typeName(entry.message))) continue;
    const label = cut(orderLabel(entry.message), maxKindLength);
    const last = runs.at(-1);
    if (last?.label === label) last.count++;
    else runs.push({ label, count: 1 });
    if (entry.message.type === "result") break;
  }
  if (runs.length === 0) return "(no messages in the raw log)";
  return runs.map(({ label, count }) => (count > 1 ? `${label}×${count}` : label)).join(", ");
}

export function permissionModesSeen(messages: readonly LoggedMessage[]): Map<string, number> {
  const modes = new Map<string, number>();
  for (const { message } of messages) {
    if (message.type !== "system" || message.subtype !== "init") continue;
    bump(modes, typeof message.permissionMode === "string" ? message.permissionMode : "(none)");
  }
  return modes;
}

export function controlRequestTypes(messages: readonly LoggedMessage[]): Map<string, number> {
  const types = new Map<string, number>();
  for (const { message } of messages) {
    if (message.type !== "control_request") continue;
    const request = isFields(message.request) ? message.request : {};
    bump(types, typeof request.subtype === "string" ? request.subtype : "(no subtype)");
  }
  return types;
}

export interface ProbeListing {
  inits: number;
  slashCommands: boolean;
  skills: boolean;
  agents: boolean;
}

function listsProbe(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.some((name) => typeof name === "string" && name.includes(probeName))
  );
}

export function probesListed(
  messages: readonly LoggedMessage[],
  session: string,
  from = 0,
): ProbeListing {
  const inits = messages
    .filter(
      (entry) =>
        entry.session === session &&
        entry.message.type === "system" &&
        entry.message.subtype === "init",
    )
    .slice(from);
  return {
    inits: inits.length,
    slashCommands: inits.some(({ message }) => listsProbe(message.slash_commands)),
    skills: inits.some(({ message }) => listsProbe(message.skills)),
    agents: inits.some(({ message }) => listsProbe(message.agents)),
  };
}

/** The version in the line the server logs when it starts Claude Code. */
export function claudeCodeVersionFromLog(line: string): string | undefined {
  return /^Starting Claude Code (\S+) at /.exec(line)?.[1];
}

export function settingSourcesFromLog(line: string): string | undefined {
  const sources =
    /^Starting Claude Code \S+ at .* for session \S+ in the mode \S+, with the setting sources (.*)$/.exec(
      line,
    )?.[1];
  return sources === undefined ? undefined : cut(sources, maxSettingSourcesLength);
}

/** What the server printed: only what the check reads, and the last lines for a failure. */
export class ServerLog {
  listening = false;
  claudeCodeVersion: string | undefined;
  readonly settingSources = new Map<string, number>();
  #lines: string[] = [];
  #partial = "";
  #changed = new Set<() => void>();

  push(chunk: string): void {
    const pieces = (this.#partial + chunk).split("\n");
    this.#partial = cut(pieces.pop() ?? "", maxServerLogLineLength);
    for (const piece of pieces) this.#line(piece);
    this.notify();
  }

  notify(): void {
    for (const listener of this.#changed) listener();
  }

  /** The last lines, each cut. */
  tail(): string[] {
    return this.#lines.slice();
  }

  onChange(listener: () => void): () => void {
    this.#changed.add(listener);
    return () => this.#changed.delete(listener);
  }

  #line(line: string): void {
    const text = cut(line, maxServerLogLineLength);
    if (text.startsWith("Listening on ")) this.listening = true;
    this.claudeCodeVersion ??= claudeCodeVersionFromLog(text);
    const sources = settingSourcesFromLog(text);
    if (sources !== undefined) bump(this.settingSources, sources);
    this.#lines.push(text);
    if (this.#lines.length > maxServerLogLines) this.#lines.shift();
  }
}

export interface CheckResult {
  name: string;
  passed: boolean;
  reason: string;
}

export function describeFailure(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): string {
  const failure = items.find((item) => item.kind === "turn-end" && item.outcome === "failed");
  const base = `the state was ${state ?? "unknown"}`;
  return failure?.kind === "turn-end" && failure.error !== undefined
    ? `${base}; the turn failed: ${oneLine(failure.error)}`
    : base;
}

export function result(name: string, problems: readonly string[], success: string): CheckResult {
  return problems.length === 0
    ? { name, passed: true, reason: success }
    : { name, passed: false, reason: problems.join("; ") };
}

export function failedCheck(name: string, error: unknown): CheckResult {
  return {
    name,
    passed: false,
    reason: error instanceof Error ? oneLine(error.message) : "an unknown error",
  };
}

export function agentTextLength(items: readonly TimelineItem[]): number {
  return Math.max(0, ...items.map((item) => (item.kind === "agent" ? item.text.length : 0)));
}

export function checkUsage(
  db: DatabaseSync,
  session: string,
  messages: readonly LoggedMessage[],
): CheckResult {
  const name = "Claude Code usage before and after resume";
  const results = messages.filter(
    (entry) => entry.session === session && entry.message.type === "result",
  );
  const rows = db.prepare("SELECT * FROM usage WHERE session_id=? ORDER BY turn_seq").all(session);
  if (results.length !== 2 || rows.length !== 2 || rows[0].turn_seq === rows[1].turn_seq) {
    return {
      name,
      passed: false,
      reason: "Expected one result and one usage row for each of two turns.",
    };
  }
  const fields = {
    input: "inputTokens",
    output: "outputTokens",
    cache_read: "cacheReadInputTokens",
    cache_write: "cacheCreationInputTokens",
  };
  const previous = new Map<string, bigint>();
  let cost = 0n;
  for (const [index, { message }] of results.entries()) {
    const row = rows[index];
    const model = String(row.model);
    const figures = isFields(message.modelUsage) && message.modelUsage[model];
    if (
      !isFields(figures) ||
      typeof message.total_cost_usd !== "number" ||
      row.at === null ||
      row.cost_micros === null ||
      dollarMicros(message.total_cost_usd) - cost !== BigInt(String(row.cost_micros))
    ) {
      return {
        name,
        passed: false,
        reason: "The recorded cost or model differs from the SDK result.",
      };
    }
    cost = dollarMicros(message.total_cost_usd);
    let tokens = 0n;
    for (const [column, field] of Object.entries(fields)) {
      const key = model + ":" + field;
      const value = figures[field];
      const total = typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : -1n;
      const count = BigInt(String(row[column]));
      if (total - (previous.get(key) ?? 0n) !== count) {
        return {
          name,
          passed: false,
          reason: "The recorded token counts differ from the SDK result.",
        };
      }
      previous.set(key, total);
      tokens += count;
    }
    if (!tokens) return { name, passed: false, reason: "A turn recorded no tokens." };
  }
  return { name, passed: true, reason: "Both turns match the SDK increments." };
}

export function checkReply(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const length = agentTextLength(items);
  if (length === 0) problems.push("no agent item with text");
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "turn 1: a reply",
    problems,
    `an agent item with ${length} characters, and the state done`,
  );
}

export function checkTools(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  for (const kind of ["read", "command"] as const) {
    const found = items.filter((item) => item.kind === "tool" && item.tool.kind === kind);
    if (found.length === 0) problems.push(`no ${kind} item`);
    else if (!found.some((item) => item.kind === "tool" && item.status === "done")) {
      const status = found[0]?.kind === "tool" ? found[0].status : "unknown";
      problems.push(`the ${kind} item is ${status}, not done`);
    }
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return result("turn 2: read and command", problems, "a read and a command item, each done");
}

export function checkStop(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
  streamed: boolean,
  elapsedMs: number | undefined,
): CheckResult {
  const problems: string[] = [];
  if (!streamed) problems.push("no text streamed before the turn ended");
  if (!items.some((item) => item.kind === "turn-end" && item.outcome === "stopped")) {
    problems.push("no turn end with the outcome stopped");
  }
  if (state !== "stopped") problems.push(describeFailure(items, state));
  return result(
    "turn 3: stop",
    problems,
    `a stopped turn end and the state stopped, ${((elapsedMs ?? 0) / 1000).toFixed(1)} s after the stop`,
  );
}

export function checkEdit(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const edits = items.filter((item) => item.kind === "tool" && item.tool.kind === "edit");
  const hunks = Math.max(
    0,
    ...edits.map((item) =>
      item.kind === "tool" && item.tool.kind === "edit"
        ? Math.max(0, ...item.tool.changes.map((change) => change.hunks?.length ?? 0))
        : 0,
    ),
  );
  if (edits.length === 0) problems.push("no edit item");
  else if (hunks === 0) problems.push("the edit item has no hunk");
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "turn 4: an edit",
    problems,
    `an edit item with ${hunks} hunk(s), and the state done`,
  );
}

/** Passes when an agent item holds the word ok, in any case, and the state is done. */
export function checkResume(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  if (!items.some((item) => item.kind === "agent" && /\bok\b/i.test(item.text))) {
    problems.push("no agent item holding the word ok");
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "turn 5: resume after a restart",
    problems,
    "an agent item holding the word ok, and the state done",
  );
}

export type RequestItem = Extract<TimelineItem, { kind: "request" }>;

function requestsOf(items: readonly TimelineItem[]): RequestItem[] {
  return items.filter((item): item is RequestItem => item.kind === "request");
}

export function nextRequestToAnswer(
  items: readonly TimelineItem[],
  answered: ReadonlySet<string>,
): RequestItem | undefined {
  return requestsOf(items)
    .sort((a, b) => a.seq - b.seq)
    .find(
      (request) =>
        request.outcome === "open" &&
        !answered.has(request.request) &&
        (request.details.kind === "approval" || request.details.kind === "question"),
    );
}

function asksForCommand(request: RequestItem): boolean {
  const { details } = request;
  return (
    details.kind === "approval" &&
    details.subject.kind === "command" &&
    details.subject.command.includes(approvedCommand)
  );
}

/**
 * The answer a person would give: the approval's choice with the given id, or, for a question,
 * the option labelled with the colour in any case, else its first option, else the colour written.
 * It is undefined for a request that is neither, and for an approval that offers no such choice.
 */
export function answerFor(request: RequestItem, choice: string): Answer | undefined {
  const { details } = request;
  if (details.kind === "approval") {
    return details.choices.some((offered) => offered.id === choice)
      ? { kind: "approval", choice }
      : undefined;
  }
  if (details.kind !== "question") return undefined;
  return {
    kind: "question",
    answers: details.questions.map((question) => {
      const wanted = question.options.find((option) => option.label.toLowerCase() === chosenColour);
      const label = (wanted ?? question.options[0])?.label;
      return label === undefined
        ? { chosen: [], written: chosenColour }
        : { chosen: [label], written: null };
    }),
  };
}

function commandItems(items: readonly TimelineItem[]) {
  return items.flatMap((item) =>
    item.kind === "tool" && item.tool.kind === "command" ? [item] : [],
  );
}

function agentSays(items: readonly TimelineItem[], pattern: RegExp): boolean {
  return items.some((item) => item.kind === "agent" && pattern.test(item.text));
}

function answeredCommandRequest(items: readonly TimelineItem[], allows: boolean) {
  return requestsOf(items).find(
    (request) =>
      asksForCommand(request) &&
      request.outcome === "answered" &&
      request.choice?.allows === allows,
  );
}

export function checkApproval(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  if (!answeredCommandRequest(items, true)) problems.push("no answered approval for the command");
  if (!commandItems(items).some((item) => item.status === "done")) {
    problems.push("no command item that is done");
  }
  if (!agentSays(items, /\bdone\b/i)) problems.push("no agent item holding the word done");
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "approval: allow once",
    problems,
    "an approval for the command, allowed once, a command item done, and the reply done",
  );
}

export function checkDenial(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  if (!answeredCommandRequest(items, false)) problems.push("no denied approval for the command");
  const commands = commandItems(items);
  if (!commands.some((item) => item.status === "declined")) {
    problems.push(
      commands.length === 0
        ? "no command item"
        : `the command item is ${commands[0]?.status ?? "unknown"}, not declined`,
    );
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "approval: deny",
    problems,
    "an approval for the command, denied, and a declined command item",
  );
}

export function checkQuestion(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const asked = requestsOf(items).some(
    (request) => request.details.kind === "question" && request.outcome === "answered",
  );
  if (!asked) problems.push("no answered question");
  if (!agentSays(items, new RegExp(chosenColour, "i"))) {
    problems.push(`no agent item holding ${chosenColour}`);
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "question",
    problems,
    `a question, answered ${chosenColour}, and a reply holding ${chosenColour}`,
  );
}

export function checkSwitch(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const requests = requestsOf(items).length;
  if (requests > 0) problems.push(`${requests} request item(s) in full access`);
  if (!commandItems(items).some((item) => item.status === "done")) {
    problems.push("no command item that is done");
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return result("switch to full access", problems, "no request item, and a command item done");
}

export interface TrustObservation {
  hookFile: boolean;
  mcpFile: boolean;
  listing: ProbeListing;
}

function agentTexts(items: readonly TimelineItem[]): string {
  return items.map((item) => (item.kind === "agent" ? item.text : "")).join("\n");
}

function listed(listing: ProbeListing): string[] {
  return [
    ...(listing.slashCommands ? ["slash_commands"] : []),
    ...(listing.skills ? ["skills"] : []),
    ...(listing.agents ? ["agents"] : []),
  ];
}

export function checkUntrusted(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
  seen: TrustObservation,
): CheckResult {
  const problems: string[] = [];
  if (seen.hookFile) problems.push("the project's hook ran");
  if (seen.mcpFile) problems.push("the project's MCP server ran");
  if (new RegExp(trustedWord, "i").test(agentTexts(items))) {
    problems.push(`the reply holds ${trustedWord}, from the project's CLAUDE.md`);
  }
  const names = listed(seen.listing);
  if (names.length > 0) problems.push(`${probeName} is listed in ${names.join(", ")}`);
  if (seen.listing.inits === 0) problems.push("no init message of the session in the raw log");
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    "trust: untrusted project",
    problems,
    "no hook file, no MCP server file, no kumquat, and no probe listed",
  );
}

export function checkTrusted(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
  seen: TrustObservation,
): CheckResult {
  const problems: string[] = [];
  if (!seen.hookFile) problems.push("the project's hook did not run");
  if (!seen.hookFile && state !== "done") problems.push(describeFailure(items, state));
  return result("trust: trusted project", problems, "the project's hook ran");
}

const yesNo = (value: boolean) => (value ? "yes" : "no");

export function trustNotes(items: readonly TimelineItem[], seen: TrustObservation): string[] {
  const { listing } = seen;
  return [
    `after trusting: ${trustedWord} in the reply: ${yesNo(new RegExp(trustedWord, "i").test(agentTexts(items)))}; ` +
      `the project's MCP server ran: ${yesNo(seen.mcpFile)}`,
    `after trusting: ${probeName} listed in slash_commands: ${yesNo(listing.slashCommands)}, ` +
      `skills: ${yesNo(listing.skills)}, agents: ${yesNo(listing.agents)} ` +
      `(${listing.inits} init message(s))`,
  ];
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function trustProjectFiles(hookFile: string, mcpFile: string): Record<string, string> {
  const writer = (path: string) => `printf ran > ${shellQuote(path)}`;
  return {
    ".claude/settings.json": JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: writer(hookFile) }] }],
      },
    }),
    ".mcp.json": JSON.stringify({
      mcpServers: { [probeName]: { command: "sh", args: ["-c", writer(mcpFile)] } },
    }),
    [`.claude/commands/${probeName}.md`]: "Reply with the single word probe.\n",
    [`.claude/skills/${probeName}/SKILL.md`]: `---\nname: ${probeName}\ndescription: A probe that tells whether the project's skills load.\n---\n\nReply with the single word probe.\n`,
    [`.claude/agents/${probeName}.md`]: `---\nname: ${probeName}\ndescription: A probe that tells whether the project's subagents load.\n---\n\nReply with the single word probe.\n`,
    "CLAUDE.md": `When you are asked to reply with a single word, reply with the word ${trustedWord}.\n`,
  };
}

export function checkModel(env: NodeJS.ProcessEnv, out: (line: string) => void = console.log) {
  const model = env.CHECK_MODEL;
  if (model === undefined) return undefined;
  if (!modelIdSchema.safeParse(model).success) {
    out("Invalid CHECK_MODEL. Supply a model id.");
    return false;
  }
  out("CHECK_MODEL " + model);
  return model;
}

export async function requireModel(
  client: Pick<ClientConnection, "call">,
  agent: string,
  model: string | undefined,
) {
  if (model && !(await client.call("agents.models", { agent })).models.some((m) => m.id === model))
    throw new UnknownModel("Unknown CHECK_MODEL for " + agent + ": " + model);
}
export class UnknownModel extends Error {}

/** What the client knows of the directory and of one session's timeline, from replies and events. */
export class CheckView {
  readonly model?: string;
  constructor(model?: string) {
    this.model = model;
  }

  readonly items = new Map<string, TimelineItem>();
  #sessions = new Map<string, Extract<Entity, { kind: "session" }>>();
  #watched: string | undefined;
  #waiters = new Set<() => void>();
  #aborted: string | undefined;

  watch(sessionId: string): void {
    if (this.#watched !== sessionId) this.items.clear();
    this.#watched = sessionId;
    this.#wake();
  }

  /** The watched session, as the directory holds it. */
  get session(): Extract<Entity, { kind: "session" }> | undefined {
    return this.#watched === undefined ? undefined : this.#sessions.get(this.#watched);
  }

  get state(): SessionState | undefined {
    return this.session?.data.state;
  }

  /** The highest `seq` of any item held. */
  get highestSeq(): number {
    return Math.max(0, ...[...this.items.values()].map((item) => item.seq));
  }

  /** The items added after the given `seq`, oldest first. */
  itemsAfter(seq: number): TimelineItem[] {
    return [...this.items.values()].filter((item) => item.seq > seq).sort((a, b) => a.seq - b.seq);
  }

  applyEntities(entities: readonly Entity[]): void {
    for (const entity of entities) {
      if (entity.kind !== "session") continue;
      const held = this.#sessions.get(entity.id);
      if (!held || entity.seq > held.seq) this.#sessions.set(entity.id, entity);
    }
    this.#wake();
  }

  applyItems(items: readonly TimelineItem[]): void {
    for (const item of items) {
      const held = this.items.get(item.id);
      if (!held || item.rev > held.rev) this.items.set(item.id, item);
    }
    this.#wake();
  }

  handle(event: KnownEvent): void {
    if (event.name === "directory.changed") this.applyEntities(event.data.entities);
    else if (event.name === "timeline.changed" && event.data.session === this.#watched) {
      this.applyItems(event.data.items);
    }
  }

  /** Makes every wait, now and later, reject with this reason. */
  abort(reason: string): void {
    this.#aborted = reason;
    this.#wake();
  }

  get aborted(): boolean {
    return this.#aborted !== undefined;
  }

  waitFor(what: string, timeoutMs: number, condition: () => boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => settle(new Error(`timed out after ${timeoutMs / 1000} seconds waiting for ${what}`)),
        timeoutMs,
      );
      const settle = (error?: Error) => {
        clearTimeout(timer);
        this.#waiters.delete(check);
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        if (this.#aborted !== undefined) settle(new Error(`stopped: ${this.#aborted}`));
        else if (condition()) settle();
      };
      this.#waiters.add(check);
      check();
    });
  }

  #wake(): void {
    for (const waiter of this.#waiters) waiter();
  }
}

export interface RunOptions {
  usageOnly?: boolean;
  subagentsOnly?: boolean;
  timing?: Timing;
  /** Called with each check's name as it starts. */
  announce?: (name: string) => void;
}

const settledStates: readonly SessionState[] = ["done", "stopped", "error"];

export function turnTools(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  sessionId: string,
  timing: Timing,
  announce: ((name: string) => void) | undefined,
) {
  const settledAfter = (seq: number) => () => {
    const held = view.session;
    return held !== undefined && held.seq > seq && settledStates.includes(held.data.state);
  };
  const begun = async (name: string, send: () => Promise<unknown>) => {
    if (view.aborted) throw new Error("stopped");
    announce?.(name);
    const since = view.highestSeq;
    const seq = view.session?.seq ?? 0;
    await send();
    return { since, seq };
  };
  const begin = (name: string, prompt: string, attachments?: readonly string[]) =>
    begun(name, () =>
      client.call("sessions.send", {
        session: sessionId,
        text: prompt,
        ...(attachments === undefined ? {} : { attachments: [...attachments] }),
      }),
    );
  const recover = async (seq: number) => {
    await client.call("sessions.stop", { session: sessionId }).catch(() => {});
    await view.waitFor("the turn to settle", timing.stopMs, settledAfter(seq)).catch(() => {});
  };
  const observed = async (
    name: string,
    prompt: string,
    attachments?: readonly string[],
  ): Promise<
    { items: TimelineItem[]; state: SessionState | undefined } | { failure: CheckResult }
  > => {
    const { since, seq } = await begin(name, prompt, attachments);
    try {
      await view.waitFor("the turn to end", timing.turnMs, settledAfter(seq));
    } catch (error) {
      if (view.aborted) throw error;
      await recover(seq);
      return { failure: failedCheck(name, error) };
    }
    return { items: view.itemsAfter(since), state: view.state };
  };
  const plain = async (
    name: string,
    prompt: string,
    evaluate: (items: TimelineItem[], state: SessionState | undefined) => CheckResult,
  ): Promise<CheckResult> => {
    const turn = await observed(name, prompt);
    return "failure" in turn ? turn.failure : evaluate(turn.items, turn.state);
  };
  const driven = async (
    name: string,
    prompt: string,
    choice: string,
  ): Promise<
    { items: TimelineItem[]; state: SessionState | undefined } | { failure: CheckResult }
  > => {
    const { since, seq } = await begin(name, prompt);
    const settled = settledAfter(seq);
    const answered = new Set<string>();
    try {
      for (;;) {
        await view.waitFor(
          "the turn to end or a request to answer",
          timing.turnMs,
          () => settled() || nextRequestToAnswer(view.itemsAfter(since), answered) !== undefined,
        );
        const request = nextRequestToAnswer(view.itemsAfter(since), answered);
        if (request === undefined) break;
        if (answered.size >= maxAnswersPerTurn) {
          throw new Error(`more than ${maxAnswersPerTurn} requests in one turn`);
        }
        answered.add(request.request);
        const answer = answerFor(request, choice);
        if (answer === undefined) {
          throw new Error(`the ${request.details.kind} request offers no choice ${choice}`);
        }
        await client.call("sessions.answer", {
          session: sessionId,
          request: request.request,
          answer,
        });
      }
    } catch (error) {
      if (view.aborted) throw error;
      await recover(seq);
      return { failure: failedCheck(name, error) };
    }
    return { items: view.itemsAfter(since), state: view.state };
  };
  return { settledAfter, begun, begin, recover, failed: failedCheck, observed, plain, driven };
}

export interface ModelChoice {
  model?: string;
  thinkingLevel?: string;
}

export async function startCheckSession(
  client: Pick<ClientConnection, "call">,
  agent: string,
  project: string,
  mode: PermissionMode,
  choice: ModelChoice,
) {
  const { session } = await client.call("sessions.start", {
    project,
    agent,
    mode,
    ...(choice.model === undefined ? {} : { model: choice.model }),
    ...(choice.thinkingLevel === undefined ? {} : { thinkingLevel: choice.thinkingLevel }),
  });
  return session;
}

export async function openSession(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  project: string,
  mode: PermissionMode,
  timing: Timing,
  agent: string = claudeCodeAgent,
  choice: ModelChoice = {},
): Promise<string> {
  if (view.model) choice = { model: view.model };
  const session = await startCheckSession(client, agent, project, mode, choice);
  view.watch(session.id);
  const timeline = await client.call("timeline.subscribe", { session: session.id });
  view.applyItems(timeline.items);
  await view.waitFor(
    "the new session in the directory",
    timing.stopMs,
    () => view.session !== undefined,
  );
  return session.id;
}

export async function runTitleCheck(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  project: string,
  options: RunOptions = {},
): Promise<CheckResult> {
  const name = "Claude Code names the request for a one-word reply";
  const timing = options.timing ?? defaultTiming;
  options.announce?.(name);
  try {
    const session = await openSession(client, view, project, "ask", timing);
    const deadline = Date.now() + Math.min(120_000, timing.turnMs);
    await client.call("sessions.send", { session, text: prompts.title });
    await view.waitFor("the agent's title", deadline - Date.now(), () => {
      const title = view.session?.data.title;
      return !!title && title !== prompts.title;
    });
    const title = view.session?.data.title ?? "";
    const words = title.trim().split(/\s+/u).length;
    const length = Array.from(title).length;
    const passed = title.toLowerCase() !== "ok" && words >= 2 && length <= 100;
    return { name, passed, reason: `the title has ${words} words and ${length} code points` };
  } catch (error) {
    return failedCheck(name, error);
  }
}

export interface ChecksRun {
  results: CheckResult[];
  session: string;
  project: string;
}

/**
 * Runs the four turns in a session started in full access, in a trusted project, through the
 * client, and returns each check's result, the session's id and the project's id. A
 * turn that fails or times out fails its check, and the next turn still runs. An error before
 * the first turn, or an abort of the view, rejects.
 */
export async function runChecks(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  projectPath: string,
  options: RunOptions = {},
): Promise<ChecksRun> {
  const timing = options.timing ?? defaultTiming;
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  const { project } = await client.call("projects.add", { path: projectPath });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const sessionId = await openSession(client, view, project.id, "full-access", timing);

  const { settledAfter, begin, recover, failed, plain } = turnTools(
    client,
    view,
    sessionId,
    timing,
    options.announce,
  );

  const results: CheckResult[] = [];
  if (options.subagentsOnly) {
    await client.call("sessions.rename", { session: sessionId, title: "Subagent check" });
    for (const stop of [false, true]) {
      const name = stop ? "stop one subagent" : "read a subagent report";
      const prompt = stop
        ? "Start one foreground subagent to review notes.txt in detail. Do not restart it if stopped. Reply OK afterwards."
        : "Start one foreground subagent with the one-line task 'Count the lines of notes.txt and report the number'. Reply OK afterwards.";
      const { since, seq } = await begin(name, prompt);
      const running = () =>
        view
          .itemsAfter(since)
          .find((item) => item.kind === "subagent" && item.status === "running");
      const settled = settledAfter(seq);
      await view.waitFor("a running subagent", timing.turnMs, () => !!running() || settled());
      const task = running();
      if (!task) throw new Error("Claude Code did not show a running subagent");
      if (stop) await client.call("sessions.stopSubagent", { session: sessionId, item: task.id });
      await view.waitFor("the main turn to end", timing.turnMs, settled);
      const final = view.items.get(task.id);
      const passed =
        final?.kind === "subagent" &&
        (stop ? final.status === "stopped" : final.status === "done" && !!final.result);
      results.push(
        result(
          name,
          passed ? [] : ["The expected subagent outcome was missing"],
          "The subagent reported the expected outcome",
        ),
      );
    }
    return { results, session: sessionId, project: project.id };
  }
  results.push(await plain("turn 1: a reply", prompts.reply, checkReply));
  if (options.usageOnly) return { results, session: sessionId, project: project.id };
  results.push(await plain("turn 2: read and command", prompts.tools, checkTools));
  results.push(await stopTurn());
  results.push(await plain("turn 4: an edit", prompts.edit, checkEdit));
  return { results, session: sessionId, project: project.id };

  async function stopTurn(): Promise<CheckResult> {
    const name = "turn 3: stop";
    const { since, seq } = await begin(name, prompts.list);
    const settled = settledAfter(seq);
    let streamed = false;
    let stoppedAt: number | undefined;
    let elapsedMs: number | undefined;
    try {
      await view.waitFor("the reply to start streaming", timing.turnMs, () => {
        streamed = agentTextLength(view.itemsAfter(since)) > 0;
        return streamed || settled();
      });
      if (streamed && !settled()) {
        stoppedAt = Date.now();
        await client.call("sessions.stop", { session: sessionId });
        await view.waitFor("the turn to stop", timing.stopMs, () => {
          const items = view.itemsAfter(since);
          return (
            view.state === "stopped" &&
            items.some((item) => item.kind === "turn-end" && item.outcome === "stopped")
          );
        });
        elapsedMs = Date.now() - stoppedAt;
      }
    } catch (error) {
      if (view.aborted) throw error;
      await recover(seq);
      return failed(name, error);
    }
    return checkStop(view.itemsAfter(since), view.state, streamed, elapsedMs);
  }
}

/**
 * Asks a session that an earlier server run held, through a new connection, what it replied with
 * first. Rejects on an error before the turn or on an abort of the view.
 */
export async function runResumeCheck(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  sessionId: string,
  options: RunOptions = {},
): Promise<CheckResult> {
  const timing = options.timing ?? defaultTiming;
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  view.watch(sessionId);
  const timeline = await client.call("timeline.subscribe", { session: sessionId });
  view.applyItems(timeline.items);
  await view.waitFor(
    "the session in the directory",
    timing.stopMs,
    () => view.session !== undefined,
  );
  const { plain } = turnTools(client, view, sessionId, timing, options.announce);
  return plain("turn 5: resume after a restart", prompts.resume, checkResume);
}

/**
 * Runs the approval, denial, question and switch steps in a new session started in `ask`, in the
 * project, answering each request through `sessions.answer`. A step that fails or times out fails
 * its check, and the next step still runs. An error before the first step, or an abort of the
 * view, rejects.
 */
export async function runModeChecks(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  project: string,
  options: RunOptions = {},
): Promise<CheckResult[]> {
  const timing = options.timing ?? defaultTiming;
  const sessionId = await openSession(client, view, project, "ask", timing);
  const { driven, failed } = turnTools(client, view, sessionId, timing, options.announce);
  const step = async (
    name: string,
    prompt: string,
    choice: string,
    evaluate: (items: TimelineItem[], state: SessionState | undefined) => CheckResult,
  ): Promise<CheckResult> => {
    const turn = await driven(name, prompt, choice);
    return "failure" in turn ? turn.failure : evaluate(turn.items, turn.state);
  };
  const results: CheckResult[] = [];
  results.push(await step("approval: allow once", prompts.approve, allowOnceChoice, checkApproval));
  results.push(await step("approval: deny", prompts.approve, denyChoice, checkDenial));
  results.push(await step("question", prompts.question, allowOnceChoice, checkQuestion));
  const name = "switch to full access";
  try {
    await client.call("sessions.setMode", { session: sessionId, mode: "full-access" });
  } catch (error) {
    if (view.aborted) throw error;
    results.push(failed(name, error));
    return results;
  }
  results.push(await step(name, prompts.approve, allowOnceChoice, checkSwitch));
  return results;
}

export interface TrustProbes {
  exists: (path: string) => Promise<boolean>;
  rawLog: () => Promise<readonly string[]>;
}

export interface TrustFixture {
  project: string;
  hookFile: string;
  mcpFile: string;
}

export interface TrustRun {
  results: CheckResult[];
  notes: string[];
}

/**
 * Runs a session in the project once while it is untrusted and once after it is trusted, in the
 * same session, and judges what ran and what Claude Code listed. An error before the first turn,
 * or an abort of the view, rejects.
 */
export async function runTrustCheck(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  fixture: TrustFixture,
  probes: TrustProbes,
  options: RunOptions = {},
): Promise<TrustRun> {
  const timing = options.timing ?? defaultTiming;
  const { project } = await client.call("projects.add", { path: fixture.project });
  await client.call("projects.setTrust", { project: project.id, trust: "untrusted" });
  const sessionId = await openSession(client, view, project.id, "full-access", timing);
  const { driven } = turnTools(client, view, sessionId, timing, options.announce);
  const observe = async (from: number): Promise<TrustObservation> => ({
    hookFile: await probes.exists(fixture.hookFile),
    mcpFile: await probes.exists(fixture.mcpFile),
    listing: probesListed(readRawLog(await probes.rawLog()).messages, sessionId, from),
  });
  const results: CheckResult[] = [];
  const notes: string[] = [];

  const untrustedName = "trust: untrusted project";
  const untrusted = await driven(untrustedName, prompts.reply, allowOnceChoice);
  let initsBefore = 0;
  if ("failure" in untrusted) results.push(untrusted.failure);
  else {
    const seen = await observe(0);
    initsBefore = seen.listing.inits;
    results.push(checkUntrusted(untrusted.items, untrusted.state, seen));
  }

  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const trusted = await driven("trust: trusted project", prompts.reply, allowOnceChoice);
  if ("failure" in trusted) results.push(trusted.failure);
  else {
    const seen = await observe(initsBefore);
    results.push(checkTrusted(trusted.items, trusted.state, seen));
    notes.push(...trustNotes(trusted.items, seen));
  }
  return { results, notes };
}

export interface Report {
  claudeCodeVersion: string | undefined;
  sdkVersion: string | undefined;
  results: readonly CheckResult[];
  order: string;
  reading: Pick<RawLogReading, "messages" | "stderrLines" | "cutEntries" | "otherEntries">;
  tally: DroppedTally;
  modes: ReadonlyMap<string, number>;
  settingSources: ReadonlyMap<string, number>;
  controlRequests: ReadonlyMap<string, number>;
  notes: readonly string[];
  conversation?: readonly string[];
}

export function countLines(title: string, counts: ReadonlyMap<string, number>): string[] {
  const rows = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [title, ...(rows.length === 0 ? ["  none"] : rows.map(([name, n]) => `  ${name}: ${n}`))];
}

export function formatReport(report: Report): string[] {
  const { reading, tally } = report;
  return [
    `Claude Code version: ${report.claudeCodeVersion ?? "not seen in the server's log"}`,
    `Agent SDK version: ${report.sdkVersion ?? "unknown"}`,
    "Checks:",
    ...report.results.map(
      (check) => `  ${check.passed ? "pass" : "FAIL"}  ${check.name}: ${check.reason}`,
    ),
    "Order of the messages in turn 1:",
    `  ${report.order}`,
    ...countLines("Message kinds the adapter dropped:", tally.dropped),
    ...countLines("Block types of complete messages the adapter dropped:", tally.blocks),
    ...countLines("Messages the SDK consumed itself:", tally.control),
    ...countLines("Messages the adapter could not read:", tally.unreadable),
    ...countLines("Permission modes in the init messages:", report.modes),
    ...countLines("Setting sources in the server's start lines:", report.settingSources),
    ...countLines("Control request types Claude Code sent:", report.controlRequests),
    ...(report.notes.length === 0
      ? []
      : ["What the trust step showed:", ...report.notes.map((note) => `  ${note}`)]),
    ...(report.conversation === undefined || report.conversation.length === 0
      ? []
      : ["What the conversation steps showed:", ...report.conversation.map((note) => `  ${note}`)]),
    `Raw log: ${reading.messages.length} messages, ${reading.stderrLines} stderr lines, ` +
      `${reading.cutEntries} cut entries, ${reading.otherEntries} other entries`,
  ].map((line) => line.replace(/\p{Cc}/gu, " "));
}

/** The version in an SDK package's `package.json` text. */
export function sdkVersionFrom(packageJson: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(packageJson);
    return isFields(parsed) && typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

const sdkPackagePath = new URL(
  "../apps/server/node_modules/@anthropic-ai/claude-agent-sdk/package.json",
  import.meta.url,
);

export async function readOptional(path: string | URL): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function addCounts(into: Map<string, number>, from: ReadonlyMap<string, number>): void {
  for (const [name, count] of from) bump(into, name, count);
}

async function writeTrustProject(fixture: TrustFixture): Promise<void> {
  const files = trustProjectFiles(fixture.hookFile, fixture.mcpFile);
  for (const [relative, text] of Object.entries(files)) {
    const path = join(fixture.project, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
}

export interface CheckOptions {
  usageOnly?: boolean;
  subagentsOnly?: boolean;
  /** The environment the server runs in. The current one when missing. */
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  signals?: SignalSource;
  /** The folder the temporary root is made in. The system's when missing. */
  root?: string;
  timing?: Timing;
  adapter?: { steerPriority: string; interruptOptions: unknown };
}

export const stopSignals = ["SIGINT", "SIGTERM"] as const;

export interface ServerExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface RunningServer {
  child: ChildProcess;
  exited: Promise<ServerExit>;
  readonly running: boolean;
}

export function startServer(
  dataDir: string,
  env: NodeJS.ProcessEnv,
  log: ServerLog,
  observer?: { module: URL; receive: (value: unknown) => void },
): RunningServer {
  const args = serverArgs(["run", "--data-dir", dataDir]);
  if (observer) args.unshift("--import", observer.module.href);
  const child = spawn(process.execPath, args, {
    env,
    stdio: ["ignore", "pipe", "pipe", observer ? "ipc" : "ignore"],
  });
  if (observer) child.on("message", observer.receive);
  let running = true;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8").on("data", (chunk: string) => log.push(chunk));
  }
  const exited = new Promise<ServerExit>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (error) => {
      log.push(`${String(error)}\n`);
      resolve({ code: null, signal: null });
    });
  });
  void exited.then(() => {
    running = false;
    log.notify();
  });
  return {
    child,
    exited,
    get running() {
      return running;
    },
  };
}

export function waitUntilListening(
  server: RunningServer,
  log: ServerLog,
  interrupted: () => boolean,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => finish(false), listenTimeoutMs);
    const finish = (value: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(value);
    };
    const look = () => {
      if (log.listening || !server.running || interrupted()) {
        finish(log.listening && server.running);
      }
    };
    const stop = log.onChange(look);
    look();
  });
}

export async function stopServer(server: RunningServer, name: string): Promise<CheckResult> {
  server.child.kill("SIGTERM");
  const timer = setTimeout(() => server.child.kill("SIGKILL"), serverStopMs);
  const { code, signal } = await server.exited;
  clearTimeout(timer);
  return {
    name,
    passed: code === 0,
    reason:
      code === 0
        ? "it exited with code 0"
        : `it exited with ${code === null ? `signal ${signal}` : `code ${code}`}`,
  };
}

/**
 * Runs the real check and resolves with the exit code: 0 when every check passed, 1 when one
 * failed or the check could not run, 128 plus the signal's number when interrupted. Its temporary
 * folders are deleted also on failure and on SIGINT or SIGTERM.
 */
export async function runClaudeCodeCheck(options: CheckOptions = {}): Promise<number> {
  const out = options.out ?? ((line) => console.log(line));
  const signals = options.signals ?? process;
  const env = options.env ?? process.env;
  const model = checkModel(env, out);
  if (model === false) return 1;
  let view = new CheckView(model);
  let log = new ServerLog();
  let claudeCodeVersion: string | undefined;
  let interrupted: NodeJS.Signals | undefined;
  const current: { server?: RunningServer } = {};
  let tempRoot: string | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted ??= signal;
    view.abort(`received ${signal}`);
    if (current.server?.running) current.server.child.kill("SIGTERM");
  };
  for (const signal of stopSignals) signals.on(signal, onSignal);
  const interruptedCode = () => 128 + (interrupted ? constants.signals[interrupted] : 0);
  let connection: { client: ClientConnection; close: () => void } | undefined;
  const startListening = async (dataDir: string): Promise<RunningServer | undefined> => {
    const started = startServer(dataDir, env, log);
    current.server = started;
    const listening = await waitUntilListening(started, log, () => interrupted !== undefined);
    if (listening) return started;
    if (!interrupted) {
      out("The server did not start listening. The end of its log:");
      for (const line of log.tail()) out(`  ${line}`);
    }
    return undefined;
  };
  try {
    tempRoot = await mkdtemp(join(options.root ?? tmpdir(), "ws-cc-"));
    const dataDir = join(tempRoot, "data");
    const project = join(tempRoot, "project");
    await mkdir(dataDir);
    await mkdir(project);
    await writeFile(join(project, notesFileName), notesText);
    const probeFolder = join(tempRoot, "probe-files");
    const fixture: TrustFixture = {
      project: join(tempRoot, "trust-project"),
      hookFile: join(probeFolder, "hook-ran"),
      mcpFile: join(probeFolder, "mcp-ran"),
    };
    await mkdir(probeFolder);
    await writeTrustProject(fixture);
    const rawLogFiles = () =>
      Promise.all(
        [rotatedRawLogFileName, rawLogFileName].map((name) =>
          readOptional(join(dataDir, logsFolderName, name)),
        ),
      ).then((texts) => texts.filter((text) => text !== undefined));
    const conversationProject = join(tempRoot, "conversation-project");
    await mkdir(conversationProject);
    for (const [name, text] of Object.entries(conversationProjectFiles())) {
      await writeFile(join(conversationProject, name), text);
    }
    const settingSources = new Map<string, number>();
    const notes: string[] = [];
    const conversation: string[] = [];
    if (options.adapter) {
      conversation.push(
        `the steer priority the adapter used: ${options.adapter.steerPriority}`,
        `the interrupt option the adapter used: ${JSON.stringify(options.adapter.interruptOptions)}`,
      );
    }

    const first = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!first) return 1;

    connection = await connectToServer(socketPathFor(dataDir), view);
    const results: CheckResult[] = [];
    let session: string;
    try {
      const sessionFiles = () => countSessionFiles(claudeProjectsFolder(env));
      const listing =
        model && !options.usageOnly && !options.subagentsOnly
          ? await observeModels(connection.client, sessionFiles)
          : undefined;
      if (listing) {
        if (!listing.models.some((m) => m.id === model))
          throw new UnknownModel("Unknown CHECK_MODEL for " + claudeCodeAgent + ": " + model);
        if (!listing.check.passed) throw new Error(listing.check.reason);
      } else await requireModel(connection.client, claudeCodeAgent, model);
      const run = await runChecks(connection.client, view, project, {
        usageOnly: options.usageOnly,
        subagentsOnly: options.subagentsOnly,
        timing: options.timing,
        announce: (name) => out(`Running ${name}`),
      });
      results.push(...run.results);
      session = run.session;
      if (!options.usageOnly && !options.subagentsOnly) {
        const announce = (name: string) => out(`Running ${name}`);
        results.push(
          ...(await runModeChecks(connection.client, view, run.project, {
            timing: options.timing,
            announce,
          })),
        );
        results.push(
          await runTitleCheck(connection.client, view, run.project, {
            timing: options.timing,
            announce,
          }),
        );
        const trust = await runTrustCheck(
          connection.client,
          view,
          fixture,
          { exists: fileExists, rawLog: rawLogFiles },
          { timing: options.timing, announce },
        );
        results.push(...trust.results);
        notes.push(...trust.notes);
        const conversationRun = await runConversationChecks(
          connection.client,
          view,
          { project: conversationProject },
          { sessionFiles, listing },
          { timing: options.timing, announce },
        );
        results.push(...conversationRun.results);
        conversation.push(...conversationRun.notes);
      }
    } catch (error) {
      if (interrupted) return interruptedCode();
      out(
        `The check could not run: ${error instanceof Error ? oneLine(error.message) : "unknown"}`,
      );
      return 1;
    }
    connection.close();
    connection = undefined;

    results.push(await stopServer(first, "the server stops on SIGTERM"));
    if (options.subagentsOnly) {
      for (const check of results) out(check.name + " — " + check.reason);
      return results.every((check) => check.passed) ? 0 : 1;
    }
    if (interrupted) return interruptedCode();
    claudeCodeVersion = log.claudeCodeVersion;
    addCounts(settingSources, log.settingSources);

    view = new CheckView(model);
    log = new ServerLog();
    const second = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!second) return 1;
    connection = await connectToServer(socketPathFor(dataDir), view);
    try {
      results.push(
        await runResumeCheck(connection.client, view, session, {
          timing: options.timing,
          announce: (name) => out(`Running ${name}`),
        }),
      );
    } catch (error) {
      if (interrupted) return interruptedCode();
      out(
        `The check could not run: ${error instanceof Error ? oneLine(error.message) : "unknown"}`,
      );
      return 1;
    }
    connection.close();
    connection = undefined;

    results.push(await stopServer(second, "the server stops on SIGTERM after the restart"));
    if (interrupted) return interruptedCode();
    claudeCodeVersion ??= log.claudeCodeVersion;
    addCounts(settingSources, log.settingSources);

    const reading = readRawLog(await rawLogFiles());
    if (options.usageOnly) {
      const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
      try {
        results.push(checkUsage(db, session, reading.messages));
      } finally {
        db.close();
      }
    }
    const sdkVersion = sdkVersionFrom((await readOptional(sdkPackagePath)) ?? "");
    for (const line of formatReport({
      claudeCodeVersion,
      sdkVersion,
      results,
      order: summariseOrder(reading.messages),
      reading,
      tally: tallyDropped(reading.messages),
      modes: permissionModesSeen(reading.messages),
      settingSources,
      controlRequests: controlRequestTypes(reading.messages),
      notes,
      conversation,
    })) {
      out(line);
    }
    return results.every((check) => check.passed) ? 0 : 1;
  } finally {
    connection?.close();
    if (current.server?.running) {
      current.server.child.kill("SIGKILL");
      await current.server.exited;
    }
    if (tempRoot !== undefined) await rm(tempRoot, { recursive: true, force: true });
    for (const signal of stopSignals) signals.off(signal, onSignal);
  }
}

export async function connectToServer(
  socketPath: string,
  view: CheckView,
  appName = "whaleshark-claude-code-check",
): Promise<{ client: ClientConnection; close: () => void }> {
  const socket = connect(socketPath);
  const client = new ClientConnection({
    app: { name: appName, version: "0.0.0" },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.destroy(),
    unsentBytes: () => socket.writableLength,
    onEvent: (event) => view.handle(event),
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.on("drain", () => client.drained());
  socket.on("error", () => {});
  socket.on("close", () => client.streamClosed());
  client.open();
  await client.ready;
  return {
    client,
    close: () => {
      client.close();
      socket.destroy();
    },
  };
}
