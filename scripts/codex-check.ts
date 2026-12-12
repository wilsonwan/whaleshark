import { checkSubagents } from "./codex-subagents-check.ts";
import { checkUsage } from "./codex-usage-check.ts";
import { checkTools, CodexToolsLog } from "./codex-tools-check.ts";
import { checkApprovals } from "./codex-approvals-check.ts";
import { supportedRequests } from "../apps/server/src/codex-rpc.ts";
import { checkConversation } from "./codex-conversation-check.ts";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as flags } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { constants, homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { killProcessGroup } from "../apps/server/src/agent-process.ts";
import { installedCodex } from "../apps/server/src/codex.ts";
import { CodexMapping } from "../apps/server/src/codex-mapping.ts";
import { maxSocketPathBytes, socketPathFor } from "../apps/server/src/paths.ts";
import {
  logsFolderName,
  rawLogFileName,
  rotatedRawLogFileName,
} from "../apps/server/src/raw-log.ts";
import type {
  ClientConnection,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  bump,
  checkEdit,
  checkReply,
  checkStop,
  CheckView,
  connectToServer,
  countLines,
  cut,
  defaultTiming,
  isFields,
  oneLine,
  openSession,
  readOptional,
  ServerLog,
  startServer,
  stopServer,
  stopSignals,
  turnTools,
  waitUntilListening,
  type CheckResult,
  type Fields,
  type RunningServer,
  type Timing,
} from "./claude-code-check.ts";
import type { SignalSource } from "./smoke-server.ts";

export const codexAgent = "codex";
export const notesFileName = "notes.txt";
export const notesText = "one\ntwo\nthree\n";
export const newWord = "kumquat";
export const unknownThreadText = "no rollout found for thread id";

export const prompts = {
  reply: "Reply with the single word ok.",
  command: `Run the command \`cat ${notesFileName}\`, then reply with one word.`,
  list: "Write the numbers from 1 to 300, one per line, and nothing else.",
  edit: `Use apply_patch, not a shell command, to change the word two to ${newWord} in ${notesFileName}, editing only that file, then reply with one word.`,
  resume: "Reply with the word you changed in the file, and nothing else.",
} as const;

export const defaultProbeMs = 30_000;

const unreadablePrefix = "unreadable: ";
const maxPages = 50;
const maxReasonLength = 300;
const codexModes = ["ask", "accept-edits", "auto", "full-access"].map((mode) => ({
  mode,
  enforcedBy: "agent",
}));

export function codexConfigPath(env: NodeJS.ProcessEnv): string {
  const folder =
    env.CODEX_HOME !== undefined && env.CODEX_HOME !== ""
      ? env.CODEX_HOME
      : join(env.HOME !== undefined && env.HOME !== "" ? env.HOME : homedir(), ".codex");
  return join(folder, "config.toml");
}

export async function hashConfig(path: string, bounded = false): Promise<string> {
  try {
    if (bounded) {
      const file = await open(path, flags.O_RDONLY | flags.O_NONBLOCK);
      try {
        if (!(await file.stat()).isFile()) return unreadablePrefix + "not a regular file";
        const limit = 1024 * 1024;
        if ((await file.stat()).size > limit) return "unchecked (over 1 MiB)";
        const bytes = Buffer.alloc(limit);
        let used = 0;
        while (used < limit) {
          const { bytesRead } = await file.read(bytes, used, limit - used, null);
          if (!bytesRead) break;
          used += bytesRead;
        }
        if ((await file.stat()).size > limit) return "unchecked (over 1 MiB)";
        return createHash("sha256").update(bytes.subarray(0, used)).digest("hex");
      } finally {
        await file.close();
      }
    }
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch (error) {
    const code = isFields(error) && typeof error.code === "string" ? error.code : "error";
    return code === "ENOENT" ? "absent" : `${unreadablePrefix}${code}`;
  }
}

export function checkConfigUnchanged(path: string, before: string, after: string): CheckResult {
  const name = "Codex's configuration file is unchanged";
  const unreadable = [before, after].find((hash) => hash.startsWith(unreadablePrefix));
  if (unreadable !== undefined) {
    return {
      name,
      passed: false,
      reason: `${path} could not be read: before ${before}, after ${after}`,
    };
  }
  return before === after
    ? {
        name,
        passed: true,
        reason: `${path} held ${before === "absent" ? "nothing" : "the same bytes"} before and after (${before})`,
      }
    : {
        name,
        passed: false,
        reason: `${path} CHANGED while the check ran: before ${before}, after ${after}`,
      };
}

export interface ListedAgent {
  id: string;
  state: string;
  version: string | null;
  permissionModes?: readonly { mode: string; enforcedBy: string }[] | undefined;
}

export function checkAgentsList(agents: readonly ListedAgent[]): CheckResult {
  const name = "turn 1: agents.list shows Codex";
  const codex = agents.find((agent) => agent.id === codexAgent);
  if (codex === undefined) return { name, passed: false, reason: "agents.list has no codex" };
  const problems: string[] = [];
  if (codex.state !== "ready") problems.push(`its state is ${codex.state}, not ready`);
  if (codex.version === null) problems.push("it shows no version");
  if (JSON.stringify(codex.permissionModes) !== JSON.stringify(codexModes)) {
    problems.push(
      `its modes are ${JSON.stringify(codex.permissionModes)}, expected the four agent-enforced modes`,
    );
  }
  return problems.length === 0
    ? {
        name,
        passed: true,
        reason: `ready, version ${codex.version}, all four modes enforced by the agent`,
      }
    : { name, passed: false, reason: problems.join("; ") };
}

function describeFailure(items: readonly TimelineItem[], state: SessionState | undefined): string {
  const failure = items.find((item) => item.kind === "turn-end" && item.outcome === "failed");
  const base = `the state was ${state ?? "unknown"}`;
  return failure?.kind === "turn-end" && failure.error !== undefined
    ? `${base}; the turn failed: ${oneLine(failure.error)}`
    : base;
}

export function checkCommand(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const name = "turn 2: a command";
  const problems: string[] = [];
  const commands = items.filter((item) => item.kind === "tool" && item.tool.kind === "command");
  const ran = commands.find(
    (item) =>
      item.kind === "tool" &&
      item.tool.kind === "command" &&
      item.status === "done" &&
      item.tool.exitCode === 0,
  );
  if (commands.length === 0) problems.push("no command item");
  else if (ran === undefined) {
    const first = commands[0];
    problems.push(
      first?.kind === "tool" && first.tool.kind === "command"
        ? `the command item is ${first.status} with exit code ${first.tool.exitCode ?? "none"}, not done with 0`
        : "no command item that is done with exit code 0",
    );
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return problems.length === 0
    ? { name, passed: true, reason: "a command item, done, with exit code 0" }
    : { name, passed: false, reason: problems.join("; ") };
}

const envelopeFields = new Set(["id", "seq", "rev", "time"]);

export function contentKey(item: TimelineItem): string | undefined {
  if (item.kind === "user" || item.kind === "turn-end") return undefined;
  return JSON.stringify(
    Object.entries(item)
      .filter(([name]) => !envelopeFields.has(name))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

function counted(items: readonly TimelineItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = contentKey(item);
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function checkResumeAfterRestart(
  before: readonly TimelineItem[],
  after: readonly TimelineItem[],
  state: SessionState | undefined,
  word = newWord,
): CheckResult {
  const name = "turn 5: resume after a restart";
  const problems: string[] = [];
  const known = new Set(before.map((item) => item.id));
  const replies = after.filter((item) => !known.has(item.id));
  const pattern = new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`, "i");
  if (!replies.some((item) => item.kind === "agent" && pattern.test(item.text))) {
    problems.push(`no new agent item holding the word ${word}`);
  }
  const ids = new Set<string>();
  const repeatedIds = new Set<string>();
  for (const item of after) {
    if (ids.has(item.id)) repeatedIds.add(item.id);
    ids.add(item.id);
  }
  if (repeatedIds.size > 0) problems.push(`${repeatedIds.size} timeline item id(s) appear twice`);
  const earlier = counted(before);
  const replayed = [...counted(replies)].filter(([key]) => earlier.has(key)).length;
  if (replayed > 0) problems.push(`${replayed} earlier item content(s) appear again`);
  if (state !== "done") problems.push(describeFailure(after, state));
  return problems.length === 0
    ? {
        name,
        passed: true,
        reason: `a new agent item holds ${word}, the state is done, and no item id or earlier content appears twice`,
      }
    : { name, passed: false, reason: problems.join("; ") };
}

export async function fetchTimeline(
  client: Pick<ClientConnection, "call">,
  session: string,
): Promise<TimelineItem[]> {
  const pages: TimelineItem[][] = [];
  let before: number | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await client.call(
      "timeline.fetch",
      before === undefined ? { session } : { session, before },
    );
    pages.unshift([...result.items].sort((a, b) => a.seq - b.seq));
    if (!result.older || result.items.length === 0) break;
    before = Math.min(...result.items.map((item) => item.seq));
  }
  return pages.flat();
}

export interface ProbeOptions {
  command: string;
  folder: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type ProbeOutcome =
  | { kind: "error"; code: unknown; message: string }
  | { kind: "resumed" }
  | { kind: "failed"; reason: string };

export function runProbe(options: ProbeOptions): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    const child = spawn(options.command, ["app-server", "--listen", "stdio://"], {
      cwd: options.folder,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let outcome: ProbeOutcome | undefined;
    let ended = false;
    const finish = (found: ProbeOutcome) => {
      if (outcome !== undefined) return;
      outcome = found;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (ended) resolve(found);
      else if (child.pid !== undefined) killProcessGroup(child.pid);
    };
    const abort = () => finish({ kind: "failed", reason: "the probe was stopped" });
    const timer = setTimeout(
      () => finish({ kind: "failed", reason: `no answer within ${options.timeoutMs / 1000} s` }),
      options.timeoutMs,
    );
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const send = (message: Fields) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdin.on("error", () => {});
    child.once("error", (error) =>
      finish({ kind: "failed", reason: `it could not be started: ${String(error)}` }),
    );
    child.once("close", () => {
      ended = true;
      finish({ kind: "failed", reason: "the process ended before it answered" });
      if (outcome !== undefined) resolve(outcome);
    });
    let buffer = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isFields(message)) continue;
        if (message.id === 1) {
          if ("error" in message) return finish({ kind: "failed", reason: "initialize failed" });
          send({ method: "initialized" });
          send({
            id: 2,
            method: "thread/resume",
            params: {
              threadId: randomUUID(),
              approvalPolicy: "never",
              sandbox: "danger-full-access",
              excludeTurns: true,
            },
          });
        } else if (message.id === 2) {
          const error = isFields(message.error) ? message.error : undefined;
          finish(
            error === undefined
              ? { kind: "resumed" }
              : {
                  kind: "error",
                  code: error.code,
                  message: typeof error.message === "string" ? error.message : "",
                },
          );
        }
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "whaleshark-codex-check", title: "Whaleshark", version: "0.0.0" },
        capabilities: null,
      },
    });
  });
}

export function judgeProbe(outcome: ProbeOutcome): CheckResult {
  const name = "probe: resuming an unknown thread";
  if (outcome.kind === "failed") return { name, passed: false, reason: outcome.reason };
  if (outcome.kind === "resumed") {
    return { name, passed: false, reason: "Codex resumed a thread that does not exist" };
  }
  const begins = outcome.message.startsWith(unknownThreadText);
  return {
    name,
    passed: begins,
    reason: `error code ${JSON.stringify(outcome.code)}, message ${JSON.stringify(cut(outcome.message, maxReasonLength))}; begins with "${unknownThreadText}": ${begins ? "yes" : "no"}`,
  };
}

export interface CodexLogEntry {
  session: string;
  fromAdapter: boolean;
  message: Fields;
}

export interface CodexRawLog {
  entries: CodexLogEntry[];
  stderrLines: number;
  cutEntries: number;
  otherEntries: number;
}

const entryPattern = /^(\S+) (\S+) (.*)$/;

/** Takes the files' texts, the rotated one first. */
export function readCodexRawLog(files: readonly string[]): CodexRawLog {
  const reading: CodexRawLog = { entries: [], stderrLines: 0, cutEntries: 0, otherEntries: 0 };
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
      const fromAdapter = text.startsWith("sent: ");
      let parsed: unknown;
      try {
        parsed = JSON.parse(fromAdapter ? text.slice("sent: ".length) : text);
      } catch {
        if (text.endsWith("…")) reading.cutEntries++;
        else reading.otherEntries++;
        continue;
      }
      for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
        if (isFields(message)) reading.entries.push({ session, fromAdapter, message });
        else reading.otherEntries++;
      }
    }
  }
  return reading;
}

export interface ThreadAnswer {
  session: string;
  method: string;
  thread: string;
  approvalPolicy: string;
  sandbox: string;
}

export interface CodexTally {
  droppedMethods: Map<string, number>;
  droppedItemTypes: Map<string, number>;
  requests: Map<string, number>;
  handled: Map<string, number>;
  unreadable: Map<string, number>;
  answers: ThreadAnswer[];
  threads: string[];
}

function named(value: unknown): string {
  if (isFields(value)) return named(value.type);
  return typeof value === "string" ? cut(value, 60) : "(none)";
}

function itemTypeOf(params: unknown): string {
  const item = isFields(params) ? params.item : undefined;
  return isFields(item) && typeof item.type === "string" ? cut(item.type, 60) : "(no type)";
}

export function tallyCodexDropped(entries: readonly CodexLogEntry[]): CodexTally {
  const tally: CodexTally = {
    droppedMethods: new Map(),
    droppedItemTypes: new Map(),
    requests: new Map(),
    handled: new Map(),
    unreadable: new Map(),
    answers: [],
    threads: [],
  };
  const sessions = new Map<
    string,
    {
      mapping: CodexMapping;
      reports: { count: number };
      pending: Map<unknown, string>;
      incoming: Map<unknown, string>;
      beforeTurnId: Fields[] | undefined;
      thread?: string;
      compacting?: boolean;
      steers: Set<string>;
    }
  >();
  const note = (mapping: CodexMapping, reports: { count: number }, message: Fields) => {
    const before = reports.count;
    const method = String(message.method);
    mapping.notification(method, message.params);
    if (reports.count > before) return;
    if (method === "item/completed" && itemTypeOf(message.params) === "contextCompaction") return;
    bump(tally.droppedMethods, method);
    if (method === "item/started" || method === "item/completed") {
      bump(tally.droppedItemTypes, itemTypeOf(message.params));
    }
  };
  for (const { session, fromAdapter, message } of entries) {
    let held = sessions.get(session);
    if (!held) {
      const reports = { count: 0 };
      const steers = new Set<string>();
      const mapping = new CodexMapping({
        receipt: (id) => {
          if (steers.delete(id)) reports.count++;
        },
        report: () => reports.count++,
        drop: (reason) => bump(tally.unreadable, reason),
      });
      held = {
        mapping,
        reports,
        steers,
        pending: new Map(),
        incoming: new Map(),
        beforeTurnId: undefined,
      };
      sessions.set(session, held);
    }
    const { mapping, reports, pending } = held;
    const { id, method } = message;
    if (fromAdapter) {
      if (typeof method !== "string" || id === undefined) {
        const call = held.incoming.get(id);
        if (call) {
          bump("error" in message ? tally.requests : tally.handled, call);
          held.incoming.delete(id);
        }
        continue;
      }
      if (
        method === "thread/start" &&
        isFields(message.params) &&
        message.params.ephemeral === true
      )
        continue;
      pending.set(id, method);
      if (
        method === "turn/steer" &&
        isFields(message.params) &&
        typeof message.params.clientUserMessageId === "string"
      ) {
        held.steers.add(message.params.clientUserMessageId);
      }
      if (method === "thread/compact/start") {
        held.compacting = true;
        mapping.turnStarting(true);
      }
      if (method === "turn/start") {
        held.steers.clear();
        mapping.turnStarting();
        held.beforeTurnId = [];
      }
      continue;
    }
    if (typeof method === "string") {
      if (
        method === "turn/started" &&
        held.compacting &&
        isFields(message.params) &&
        message.params.threadId === held.thread &&
        isFields(message.params.turn) &&
        typeof message.params.turn.id === "string"
      ) {
        mapping.turnStarted(message.params.turn.id);
        held.compacting = false;
        continue;
      }
      if (method === "skills/changed") continue;
      if (id !== undefined) {
        if (supportedRequests.has(method)) held.incoming.set(id, method);
        else bump(tally.requests, method);
      } else if (method === "serverRequest/resolved" && isFields(message.params)) {
        const name = held.incoming.get(message.params.requestId);
        if (name) bump(tally.handled, name);
        held.incoming.delete(message.params.requestId);
      } else if (held.beforeTurnId !== undefined) held.beforeTurnId.push(message);
      else note(mapping, reports, message);
      continue;
    }
    const answered = pending.get(id);
    pending.delete(id);
    const result = isFields(message.result) ? message.result : undefined;
    if (answered === "thread/compact/start" && result) mapping.compactAcknowledged();
    if (answered === "turn/start") {
      const turn = isFields(result?.turn) ? result.turn : {};
      if (typeof turn.id === "string") mapping.turnStarted(turn.id);
      else mapping.turnRefused();
      const early = held.beforeTurnId ?? [];
      held.beforeTurnId = undefined;
      for (const each of early) note(mapping, reports, each);
      continue;
    }
    if (result === undefined) continue;
    if (answered === "thread/start" || answered === "thread/resume") {
      const thread = isFields(result.thread) ? result.thread : {};
      if (typeof thread.id !== "string") continue;
      held.thread = thread.id;
      mapping.threadOpened(thread.id, result.model);
      tally.answers.push({
        session,
        method: answered,
        thread: cut(thread.id, 100),
        approvalPolicy: named(result.approvalPolicy),
        sandbox: named(result.sandbox),
      });
      if (!tally.threads.includes(thread.id)) tally.threads.push(thread.id);
    }
  }
  return tally;
}

export interface CodexReport {
  version: string | undefined;
  results: readonly CheckResult[];
  configPath: string;
  configBefore: string;
  configAfter: string;
  reading: Pick<CodexRawLog, "entries" | "stderrLines" | "cutEntries" | "otherEntries">;
  tally: CodexTally;
}

export function formatCodexReport(report: CodexReport): string[] {
  const { reading, tally } = report;
  const changed = report.configBefore !== report.configAfter;
  return [
    ...(changed
      ? [
          `FAIL: Codex's configuration file ${report.configPath} CHANGED while the check ran (before ${report.configBefore}, after ${report.configAfter}). The check never writes to it.`,
        ]
      : []),
    `Codex version: ${report.version ?? "unknown"}`,
    "Checks:",
    ...report.results.map(
      (check) => `  ${check.passed ? "pass" : "FAIL"}  ${check.name}: ${check.reason}`,
    ),
    "What Codex reported in its answers to thread/start and thread/resume:",
    ...(tally.answers.length === 0
      ? ["  none"]
      : tally.answers.map(
          (answer) =>
            `  ${answer.method} for thread ${answer.thread}: approval policy ${answer.approvalPolicy}, sandbox ${answer.sandbox}`,
        )),
    ...countLines("Notification methods the adapter dropped:", tally.droppedMethods),
    ...countLines("Item types the adapter dropped:", tally.droppedItemTypes),
    ...countLines("Requests the adapter handled:", tally.handled),
    ...countLines("Requests the adapter refused:", tally.requests),
    ...countLines("Messages the adapter could not read:", tally.unreadable),
    "Threads left in Codex's history:",
    ...(tally.threads.length === 0 ? ["  none"] : tally.threads.map((thread) => `  ${thread}`)),
    `Raw log: ${reading.entries.length} messages (lines the adapter sent start with "sent: "), ${reading.stderrLines} stderr lines, ` +
      `${reading.cutEntries} entries cut at 64 KiB (not counted above), ${reading.otherEntries} other entries`,
  ];
}

async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out after ${ms / 1000} seconds waiting for ${what}`)),
      ms,
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface CodexRunOptions {
  timing?: Timing;
  announce?: (name: string) => void;
}

export interface CodexChecksRun {
  results: CheckResult[];
  session: string;
  timeline: TimelineItem[];
  version: string | undefined;
}

/** A turn that fails or times out fails its check, and the next turn still runs. */
export async function runCodexChecks(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  projectPath: string,
  options: CodexRunOptions = {},
): Promise<CodexChecksRun> {
  const timing = options.timing ?? defaultTiming;
  const directory = await client.call("directory.subscribe", {});
  view.applyEntities(directory.entities);
  const { project } = await client.call("projects.add", { path: projectPath });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const sessionId = await openSession(client, view, project.id, "full-access", timing, codexAgent);
  const { settledAfter, begin, recover, failed, plain } = turnTools(
    client,
    view,
    sessionId,
    timing,
    options.announce,
  );
  const results: CheckResult[] = [];
  results.push(await plain("turn 1: a reply", prompts.reply, checkReply));
  const { agents } = await client.call("agents.list", {});
  results.push(checkAgentsList(agents));
  const version = agents.find((agent) => agent.id === codexAgent)?.version ?? undefined;
  results.push(await plain("turn 2: a command", prompts.command, checkCommand));
  results.push(await stopTurn());
  results.push(await plain("turn 4: an edit", prompts.edit, checkEdit));
  return {
    results,
    session: sessionId,
    timeline: await fetchTimeline(client, sessionId),
    version,
  };

  async function stopTurn(): Promise<CheckResult> {
    const name = "turn 3: stop";
    const { since, seq } = await begin(name, prompts.list);
    const settled = settledAfter(seq);
    const streamedText = () =>
      view.itemsAfter(since).some((item) => item.kind === "agent" && item.text.length > 0);
    let streamed = false;
    let elapsedMs: number | undefined;
    try {
      await view.waitFor("the reply to start streaming", timing.turnMs, () => {
        streamed = streamedText();
        return streamed || settled();
      });
      if (streamed && !settled()) {
        const stoppedAt = Date.now();
        const stopped = view.waitFor("the turn to stop", timing.stopMs, () => {
          const items = view.itemsAfter(since);
          return (
            view.state === "stopped" &&
            items.some((item) => item.kind === "turn-end" && item.outcome === "stopped")
          );
        });
        const answered = client.call("sessions.stop", { session: sessionId });
        await Promise.all([within(timing.stopMs, "the answer to the stop", answered), stopped]);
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

export async function runCodexResumeCheck(
  client: Pick<ClientConnection, "call">,
  view: CheckView,
  sessionId: string,
  before: readonly TimelineItem[],
  options: CodexRunOptions = {},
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
  const name = "turn 5: resume after a restart";
  let state: SessionState | undefined;
  const asked = await plain(name, prompts.resume, (_items, settled) => {
    state = settled;
    return { name, passed: true, reason: "" };
  });
  if (!asked.passed || state === undefined) return asked;
  return checkResumeAfterRestart(before, await fetchTimeline(client, sessionId), state);
}

async function initRepository(folder: string, root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const global = join(root, "git-config-global");
  const system = join(root, "git-config-system");
  await writeFile(global, "");
  await writeFile(system, "");
  await new Promise<void>((resolve, reject) => {
    const child = spawn("git", ["init", "-q"], {
      cwd: folder,
      env: { ...env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_SYSTEM: system },
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`git init exited with ${code}`)),
    );
  });
}

export function privateCheckLine(line: string) {
  return cut(line.replace(/\p{Cc}/gu, " "), 2000);
}

export interface CodexCheckOptions {
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  signals?: SignalSource;
  root?: string;
  timing?: Timing;
  probeMs?: number;
  conversation?: boolean;
  approvals?: boolean;
  tools?: boolean;
  usage?: boolean;
  subagents?: boolean;
  proc?: string;
  ask?: (signal: AbortSignal) => Promise<string>;
}

/**
 * Resolves with the exit code: 0 when every check passed, 1 when one failed or the check could not
 * run, 128 plus the signal's number when interrupted.
 */
export async function runCodexCheck(options: CodexCheckOptions = {}): Promise<number> {
  const summaryOnly = options.tools || options.usage || options.subagents;
  const privateCheck = options.approvals || summaryOnly;
  const print = options.out ?? ((line: string) => console.log(line));
  const out = (line: string) => print(privateCheck ? privateCheckLine(line) : line);
  const signals = options.signals ?? process;
  const env = options.env ?? process.env;
  const serverEnv = { ...env, WHALESHARK_TERMINAL_HOST: "detached" };
  const configPath = codexConfigPath(env);
  const configBefore = await hashConfig(configPath, privateCheck);
  let view = new CheckView();
  const toolsLog = new CodexToolsLog();
  let log = options.tools ? toolsLog : new ServerLog();
  let interrupted: NodeJS.Signals | undefined;
  const stop = new AbortController();
  const current: { server?: RunningServer } = {};
  let tempRoot: string | undefined;
  let reported = false;
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted ??= signal;
    stop.abort();
    view.abort(`received ${signal}`);
    if (current.server?.running) current.server.child.kill("SIGTERM");
  };
  for (const signal of stopSignals) signals.on(signal, onSignal);
  const interruptedCode = () => 128 + (interrupted ? constants.signals[interrupted] : 0);
  let connection: { client: ClientConnection; close: () => void } | undefined;
  const startListening = async (dataDir: string): Promise<RunningServer | undefined> => {
    const started = startServer(dataDir, serverEnv, log);
    current.server = started;
    const listening = await waitUntilListening(started, log, () => interrupted !== undefined);
    if (listening) return started;
    if (!interrupted && !privateCheck) {
      out("The server did not start listening. The end of its log:");
      for (const line of log.tail()) out(`  ${line}`);
    }
    return undefined;
  };
  const couldNotRun = (error: unknown): number => {
    if (interrupted) return interruptedCode();
    if (privateCheck) {
      out(
        options.subagents
          ? "The subagent check could not start or finish."
          : options.usage
            ? "The usage check could not start or finish."
            : options.tools
              ? "The tools check could not start or finish."
              : "The approvals check could not start or finish.",
      );
      return 1;
    }
    out(`The check could not run: ${error instanceof Error ? oneLine(error.message) : "unknown"}`);
    return 1;
  };
  try {
    tempRoot = await mkdtemp(join(options.root ?? tmpdir(), "ws-cx-"));
    const dataDir = join(tempRoot, "data");
    const project = join(tempRoot, "project");
    await mkdir(dataDir);
    await mkdir(project);
    if (Buffer.byteLength(socketPathFor(dataDir)) > maxSocketPathBytes) {
      if (summaryOnly) out("The socket path is too long. Run the check with a shorter TMPDIR.");
      else
        out(
          `The socket path ${socketPathFor(dataDir)} is too long. Run the check with a shorter TMPDIR.`,
        );
      return 1;
    }
    await writeFile(join(project, notesFileName), notesText);
    await initRepository(project, tempRoot, env);
    const rawLogFiles = () =>
      Promise.all(
        [rotatedRawLogFileName, rawLogFileName].map((name) =>
          readOptional(join(dataDir, logsFolderName, name)),
        ),
      ).then((texts) => texts.filter((text) => text !== undefined));
    const results: CheckResult[] = [];

    if (options.conversation || privateCheck) {
      const read = async () => readCodexRawLog(await rawLogFiles()).entries;
      const connect = async () => {
        const server = await startListening(dataDir);
        if (!server || interrupted) throw new Error("Cannot start the server");
        connection = await connectToServer(socketPathFor(dataDir), view, "whaleshark-codex-check");
        return { client: connection.client, view };
      };
      const finish = async () => {
        connection?.close();
        connection = undefined;
        if (current.server?.running)
          results.push(await stopServer(current.server, "server shutdown"));
      };
      const restart = async () => {
        await finish();
        view = new CheckView();
        log = options.tools ? toolsLog : new ServerLog();
        log.listening = false;
        return connect();
      };
      try {
        if (options.subagents)
          await checkSubagents({ ...(await connect()), project, out, timing: options.timing });
        else if (options.usage)
          await checkUsage({
            ...(await connect()),
            proc: options.proc,
            env,
            signal: stop.signal,
            project,
            read,
            out,
            timing: options.timing,
          });
        else if (options.tools)
          await checkTools({
            ...(await connect()),
            restart,
            read,
            project,
            out,
            signal: stop.signal,
            timing: options.timing,
            log: toolsLog,
            ask: options.ask,
          });
        else if (options.approvals)
          await checkApprovals({
            ...(await connect()),
            project,
            read,
            timing: options.timing,
            out,
            signal: stop.signal,
          });
        else
          await checkConversation({
            ...(await connect()),
            project,
            read,
            timing: options.timing,
            out: (line) => out(oneLine(line, 400)),
            restart,
          });
      } catch (error) {
        if (options.tools && !toolsLog.resumed)
          out("Unverified resume. The resumed conversation was not confirmed.");
        results.push({
          name: options.subagents
            ? "subagents"
            : options.usage
              ? "usage"
              : options.tools
                ? "tools"
                : options.approvals
                  ? "approvals"
                  : "conversation",
          passed: false,
          reason: privateCheck
            ? "a step failed or was interrupted"
            : error instanceof Error
              ? oneLine(error.message)
              : "unknown error",
        });
      } finally {
        await finish();
      }
      if (options.tools && toolsLog.hasDummy) {
        const passed = await toolsLog.verify(dataDir).then(
          () => true,
          () => false,
        );
        results.push({
          name: "dummy value in storage and logs",
          passed,
          reason: passed ? "absent" : "found or could not check",
        });
      }
      const after = await hashConfig(configPath, privateCheck);
      const same = checkConfigUnchanged(configPath, configBefore, after);
      if (summaryOnly && [configBefore, after].some((hash) => hash.startsWith("unchecked")))
        out("Unverified configuration. File exceeds 1 MiB.");
      else if (same.passed && after.startsWith("unchecked"))
        out(`Skip configuration comparison, ${after}.`);
      else results.push({ ...same, reason: same.passed ? "same bytes" : "changed or unreadable" });
      reported = true;
      for (const result of results)
        out(
          `${result.passed ? "Pass" : "FAIL"} ${result.name}, ${summaryOnly && !result.passed ? "check failed" : result.reason}`,
        );
      if (summaryOnly)
        return interrupted ? interruptedCode() : results.every((result) => result.passed) ? 0 : 1;
      const tally = tallyCodexDropped(await read());
      if (options.approvals) {
        for (const line of [
          ...countLines("Handled requests", tally.handled),
          ...countLines("Refused requests", tally.requests),
        ])
          out(line);
      } else
        for (const line of countLines("Dropped methods", tally.droppedMethods).slice(0, 50))
          out(oneLine(line, 200));
      return interrupted ? interruptedCode() : results.every((result) => result.passed) ? 0 : 1;
    }
    out("Running probe: resuming an unknown thread");
    const program = installedCodex(env as Record<string, string>);
    results.push(
      program === undefined
        ? {
            name: "probe: resuming an unknown thread",
            passed: false,
            reason: "codex was not found",
          }
        : judgeProbe(
            await runProbe({
              command: program.command,
              folder: project,
              env,
              timeoutMs: options.probeMs ?? defaultProbeMs,
              signal: stop.signal,
            }),
          ),
    );
    if (interrupted) return interruptedCode();

    const first = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!first) return 1;
    connection = await connectToServer(socketPathFor(dataDir), view, "whaleshark-codex-check");
    let run: CodexChecksRun;
    try {
      run = await runCodexChecks(connection.client, view, project, {
        timing: options.timing,
        announce: (name) => out(`Running ${name}`),
      });
      results.push(...run.results);
    } catch (error) {
      return couldNotRun(error);
    }
    connection.close();
    connection = undefined;
    results.push(await stopServer(first, "the server stops on SIGTERM"));
    if (interrupted) return interruptedCode();

    view = new CheckView();
    log = new ServerLog();
    const second = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!second) return 1;
    connection = await connectToServer(socketPathFor(dataDir), view, "whaleshark-codex-check");
    try {
      results.push(
        await runCodexResumeCheck(connection.client, view, run.session, run.timeline, {
          timing: options.timing,
          announce: (name) => out(`Running ${name}`),
        }),
      );
    } catch (error) {
      return couldNotRun(error);
    }
    connection.close();
    connection = undefined;
    results.push(await stopServer(second, "the server stops on SIGTERM after the restart"));
    if (interrupted) return interruptedCode();

    const configAfter = await hashConfig(configPath, privateCheck);
    results.push(checkConfigUnchanged(configPath, configBefore, configAfter));
    const reading = readCodexRawLog(await rawLogFiles());
    reported = true;
    for (const line of formatCodexReport({
      version: run.version,
      results,
      configPath,
      configBefore,
      configAfter,
      reading,
      tally: tallyCodexDropped(reading.entries),
    })) {
      out(line);
    }
    return results.every((check) => check.passed) ? 0 : 1;
  } catch (error) {
    return couldNotRun(error);
  } finally {
    connection?.close();
    if (current.server?.running) {
      current.server.child.kill("SIGKILL");
      await current.server.exited;
    }
    if (tempRoot !== undefined) await rm(tempRoot, { recursive: true, force: true });
    for (const signal of stopSignals) signals.off(signal, onSignal);
    if (!reported) {
      const configAfter = await hashConfig(configPath, privateCheck);
      if (options.tools) out("Unverified configuration and resume. The check did not finish.");
      else if (options.subagents)
        out("Unverified configuration. The subagent check did not finish.");
      else if (options.usage) out("Unverified configuration. The usage check did not finish.");
      else if (options.approvals)
        out(
          configAfter === configBefore
            ? "Configuration comparison unchanged or unchecked."
            : "FAIL configuration changed.",
        );
      else if (configAfter !== configBefore) {
        out(
          `FAIL: Codex's configuration file ${configPath} CHANGED while the check ran (before ${configBefore}, after ${configAfter}). The check never writes to it.`,
        );
      }
    }
  }
}
