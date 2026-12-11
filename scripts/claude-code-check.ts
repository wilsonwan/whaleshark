import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeMapping } from "../apps/server/src/claude-code-mapping.ts";
import { serverArgs, socketPathFor } from "../apps/server/src/paths.ts";
import {
  logsFolderName,
  rawLogFileName,
  rotatedRawLogFileName,
} from "../apps/server/src/raw-log.ts";
import {
  ClientConnection,
  type Entity,
  type KnownEvent,
  type SessionState,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import { listenTimeoutMs, type SignalSource } from "./smoke-server.ts";

export const claudeCodeAgent = "claudecode";
export const notesFileName = "notes.txt";
export const notesText = "one\ntwo\nthree\n";

export const prompts = {
  reply: "Reply with the single word ok.",
  tools: `Use your Read tool once on ${notesFileName}, then your Bash tool once to run \`echo ok\`, then reply with one word.`,
  list: "Write the numbers from 1 to 300, one per line, and nothing else.",
  edit: `Use your Edit tool once to change the word two to 2 in ${notesFileName}, then reply with one word.`,
  resume: "What single word did you reply with first?",
} as const;

export interface Timing {
  turnMs: number;
  stopMs: number;
}

export const defaultTiming: Timing = { turnMs: 3 * 60_000, stopMs: 6_000 };

const maxKinds = 200;
const maxKindLength = 60;
const maxReasonLength = 200;
const maxServerLogLines = 40;
const maxServerLogLineLength = 500;
const serverStopMs = 30_000;
const controlTypes = new Set(["control_response", "control_request", "keep_alive"]);
const mappedBlockTypes = new Set(["text", "thinking", "redacted_thinking", "tool_use"]);

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cut(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function oneLine(text: string, limit = maxReasonLength): string {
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

function bump(counts: Map<string, number>, name: string): void {
  const key = counts.has(name) || counts.size < maxKinds ? cut(name, maxKindLength) : "(other)";
  counts.set(key, (counts.get(key) ?? 0) + 1);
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
      const mapping = new ClaudeCodeMapping({
        report: () => reports.count++,
        drop: (reason) => bump(tally.unreadable, reason),
        init: () => {},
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

/** The version in the line the server logs when it starts Claude Code. */
export function claudeCodeVersionFromLog(line: string): string | undefined {
  return /^Starting Claude Code (\S+) at /.exec(line)?.[1];
}

/** What the server printed: only what the check reads, and the last lines for a failure. */
export class ServerLog {
  listening = false;
  claudeCodeVersion: string | undefined;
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
    this.#lines.push(text);
    if (this.#lines.length > maxServerLogLines) this.#lines.shift();
  }
}

export interface CheckResult {
  name: string;
  passed: boolean;
  reason: string;
}

function describeFailure(items: readonly TimelineItem[], state: SessionState | undefined): string {
  const failure = items.find((item) => item.kind === "turn-end" && item.outcome === "failed");
  const base = `the state was ${state ?? "unknown"}`;
  return failure?.kind === "turn-end" && failure.error !== undefined
    ? `${base}; the turn failed: ${oneLine(failure.error)}`
    : base;
}

function result(name: string, problems: readonly string[], success: string): CheckResult {
  return problems.length === 0
    ? { name, passed: true, reason: success }
    : { name, passed: false, reason: problems.join("; ") };
}

function agentTextLength(items: readonly TimelineItem[]): number {
  return Math.max(0, ...items.map((item) => (item.kind === "agent" ? item.text.length : 0)));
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

/** What the client knows of the directory and of one session's timeline, from replies and events. */
export class CheckView {
  readonly items = new Map<string, TimelineItem>();
  #sessions = new Map<string, Extract<Entity, { kind: "session" }>>();
  #watched: string | undefined;
  #waiters = new Set<() => void>();
  #aborted: string | undefined;

  watch(sessionId: string): void {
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
    else if (event.data.session === this.#watched) this.applyItems(event.data.items);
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
  timing?: Timing;
  /** Called with each check's name as it starts. */
  announce?: (name: string) => void;
}

const settledStates: readonly SessionState[] = ["done", "stopped", "error"];

function turnTools(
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
  const begin = async (name: string, prompt: string) => {
    if (view.aborted) throw new Error("stopped");
    announce?.(name);
    const since = view.highestSeq;
    const seq = view.session?.seq ?? 0;
    await client.call("sessions.send", { session: sessionId, text: prompt });
    return { since, seq };
  };
  const recover = async (seq: number) => {
    await client.call("sessions.stop", { session: sessionId }).catch(() => {});
    await view.waitFor("the turn to settle", timing.stopMs, settledAfter(seq)).catch(() => {});
  };
  const failed = (name: string, error: unknown): CheckResult => ({
    name,
    passed: false,
    reason: error instanceof Error ? oneLine(error.message) : "an unknown error",
  });
  const plain = async (
    name: string,
    prompt: string,
    evaluate: (items: TimelineItem[], state: SessionState | undefined) => CheckResult,
  ): Promise<CheckResult> => {
    const { since, seq } = await begin(name, prompt);
    try {
      await view.waitFor("the turn to end", timing.turnMs, settledAfter(seq));
    } catch (error) {
      if (view.aborted) throw error;
      await recover(seq);
      return failed(name, error);
    }
    return evaluate(view.itemsAfter(since), view.state);
  };
  return { settledAfter, begin, recover, failed, plain };
}

export interface ChecksRun {
  results: CheckResult[];
  /** The session the turns ran in. */
  session: string;
}

/**
 * Runs the four turns through the client and returns each check's result and the session's id. A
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
  const { session } = await client.call("sessions.start", {
    project: project.id,
    agent: claudeCodeAgent,
  });
  view.watch(session.id);
  const timeline = await client.call("timeline.subscribe", { session: session.id });
  view.applyItems(timeline.items);
  await view.waitFor(
    "the new session in the directory",
    timing.stopMs,
    () => view.session !== undefined,
  );

  const { settledAfter, begin, recover, failed, plain } = turnTools(
    client,
    view,
    session.id,
    timing,
    options.announce,
  );

  const results: CheckResult[] = [];
  results.push(await plain("turn 1: a reply", prompts.reply, checkReply));
  results.push(await plain("turn 2: read and command", prompts.tools, checkTools));
  results.push(await stopTurn());
  results.push(await plain("turn 4: an edit", prompts.edit, checkEdit));
  return { results, session: session.id };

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
        await client.call("sessions.stop", { session: session.id });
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

export interface Report {
  claudeCodeVersion: string | undefined;
  sdkVersion: string | undefined;
  results: readonly CheckResult[];
  order: string;
  reading: Pick<RawLogReading, "messages" | "stderrLines" | "cutEntries" | "otherEntries">;
  tally: DroppedTally;
}

function countLines(title: string, counts: ReadonlyMap<string, number>): string[] {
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
    `Raw log: ${reading.messages.length} messages, ${reading.stderrLines} stderr lines, ` +
      `${reading.cutEntries} cut entries, ${reading.otherEntries} other entries`,
  ];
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

async function readOptional(path: string | URL): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export interface CheckOptions {
  /** The environment the server runs in. The current one when missing. */
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  signals?: SignalSource;
  /** The folder the temporary root is made in. The system's when missing. */
  root?: string;
  timing?: Timing;
}

const stopSignals = ["SIGINT", "SIGTERM"] as const;

interface ServerExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface RunningServer {
  child: ChildProcess;
  exited: Promise<ServerExit>;
  readonly running: boolean;
}

function startServer(dataDir: string, env: NodeJS.ProcessEnv, log: ServerLog): RunningServer {
  const child = spawn(process.execPath, serverArgs(["run", "--data-dir", dataDir]), {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let running = true;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk: string) => log.push(chunk));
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

function waitUntilListening(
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

async function stopServer(server: RunningServer, name: string): Promise<CheckResult> {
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
 * failed or the check could not run, 128 plus the signal's number when interrupted. It stops the
 * server with SIGTERM, starts it again on the same data folder and asks the session what it
 * replied with first. Its temporary folders are deleted also on failure and on SIGINT or SIGTERM.
 */
export async function runClaudeCodeCheck(options: CheckOptions = {}): Promise<number> {
  const out = options.out ?? ((line) => console.log(line));
  const signals = options.signals ?? process;
  const env = options.env ?? process.env;
  let view = new CheckView();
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

    const first = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!first) return 1;

    connection = await connectToServer(socketPathFor(dataDir), view);
    const results: CheckResult[] = [];
    let session: string;
    try {
      const run = await runChecks(connection.client, view, project, {
        timing: options.timing,
        announce: (name) => out(`Running ${name}`),
      });
      results.push(...run.results);
      session = run.session;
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
    if (interrupted) return interruptedCode();
    claudeCodeVersion = log.claudeCodeVersion;

    view = new CheckView();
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

    const files = [rotatedRawLogFileName, rawLogFileName].map((name) =>
      readOptional(join(dataDir, logsFolderName, name)),
    );
    const reading = readRawLog((await Promise.all(files)).filter((text) => text !== undefined));
    const sdkVersion = sdkVersionFrom((await readOptional(sdkPackagePath)) ?? "");
    for (const line of formatReport({
      claudeCodeVersion,
      sdkVersion,
      results,
      order: summariseOrder(reading.messages),
      reading,
      tally: tallyDropped(reading.messages),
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

async function connectToServer(
  socketPath: string,
  view: CheckView,
): Promise<{ client: ClientConnection; close: () => void }> {
  const socket = connect(socketPath);
  const client = new ClientConnection({
    app: { name: "whaleshark-claude-code-check", version: "0.0.0" },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.destroy(),
    onEvent: (event) => view.handle(event),
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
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
