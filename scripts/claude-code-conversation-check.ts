import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type {
  AgentCommand,
  AgentModel,
  ClientConnection,
  QueueEntry,
  SessionContext,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  claudeCodeAgent,
  cut,
  defaultTiming,
  describeFailure,
  failedCheck,
  openSession,
  prompts,
  result,
  turnTools,
  type CheckResult,
  type CheckView,
  type ModelChoice,
  type Timing,
} from "./claude-code-check.ts";

export const sleepPrompt = "Run `sleep 3` three times, one after another, then reply done.";
export const steerText = "Also reply with the word blue.";
export const countPrompt = "Write the numbers from 1 to 60, one per line, and nothing else.";
/** Claude Code runs it itself, with no request to a model. */
export const localCommand = "/context";
export const attachmentsPrompt =
  "Reply with the colour of the image, the first word of the attached file and the first word of the mentioned file.";

export const attachedWord = "Quillfeather";
export const mentionedWord = "Lanternwick";
export const attachedFileName = "attached-notes.txt";
export const attachedFileText = `${attachedWord} is the first word of this file.\n`;
export const mentionedFileName = "reference notes.txt";
export const mentionedFileText = `${mentionedWord} is the first word of this file.\n`;

const mebibyte = 1024 * 1024;
const imageTargetBytes = Math.round(4.9 * mebibyte);
const imageWidth = 1000;
const maxCountedEntries = 200_000;
const maxCountedDepth = 8;
const maxModelLines = 100;
const maxLineLength = 200;
const activeStates: readonly SessionState[] = ["working", "needs-you"];

export interface ConversationTiming extends Timing {
  /** How long a stopped session must stay quiet. */
  quietMs: number;
  /** How long a context figure may take to reach the directory. */
  contextMs: number;
}

export function conversationTiming(timing: Partial<ConversationTiming> = {}): ConversationTiming {
  return { ...defaultTiming, quietMs: 20_000, contextMs: 30_000, ...timing };
}

/** The PNG of a `width` by `height` image, from its pixels as RGB bytes. */
export function encodePng(
  width: number,
  height: number,
  pixels: Uint8Array,
  level?: number,
): Buffer {
  const rowBytes = width * 3;
  const raw = Buffer.alloc(height * (rowBytes + 1));
  for (let y = 0; y < height; y++) {
    raw.set(pixels.subarray(y * rowBytes, (y + 1) * rowBytes), y * (rowBytes + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, level === undefined ? {} : { level })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  chunk.set(body, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

export function redPng(): Buffer {
  return encodePng(2, 2, Buffer.from([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]));
}

/** An image of random pixels, which do not compress, a little under 4.9 MiB, below the server's 5 MiB. */
export function noisePng(): Buffer {
  const height = Math.floor((imageTargetBytes - 1000) / (imageWidth * 3 + 1));
  return encodePng(imageWidth, height, randomBytes(imageWidth * height * 3), 0);
}

export function conversationProjectFiles(): Record<string, string> {
  return { [mentionedFileName]: mentionedFileText };
}

export function mentionOf(name: string): string {
  return `@"${name}"`;
}

export interface SessionFileCount {
  count: number;
  /** The walk stopped at its bounds, so the count is a lower bound. */
  truncated: boolean;
}

/** Claude Code's own session folders: `projects` under its configuration folder. */
export function claudeProjectsFolder(env: NodeJS.ProcessEnv): string {
  return join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? homedir(), ".claude"), "projects");
}

/** Counts the `.jsonl` files under a folder, reading only, within bounds. A missing folder holds none. */
export async function countSessionFiles(
  root: string,
  bounds: { entries?: number; depth?: number } = {},
): Promise<SessionFileCount> {
  const maxEntries = bounds.entries ?? maxCountedEntries;
  const maxDepth = bounds.depth ?? maxCountedDepth;
  const pending = [{ folder: root, depth: 0 }];
  let count = 0;
  let seen = 0;
  let truncated = false;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.depth > maxDepth) {
      truncated = true;
      continue;
    }
    const entries = await readdir(next.folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (++seen > maxEntries) return { count, truncated: true };
      if (entry.isDirectory())
        pending.push({ folder: join(next.folder, entry.name), depth: next.depth + 1 });
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) count++;
    }
  }
  return { count, truncated };
}

const yesNo = (value: boolean) => (value ? "yes" : "no");

export function modelLine(model: AgentModel): string {
  const levels = model.thinkingLevels.map((level) => level.id).join(", ");
  return cut(
    `model ${model.id}: ${model.name}; default: ${yesNo(model.default)}; levels: ${levels === "" ? "none" : levels}`,
    maxLineLength,
  );
}

export function modelLines(models: readonly AgentModel[]): string[] {
  return models.slice(0, maxModelLines).map(modelLine);
}

export function checkModels(input: {
  models: readonly AgentModel[];
  before: SessionFileCount;
  after: SessionFileCount;
}): CheckResult {
  const { models, before, after } = input;
  const problems: string[] = [];
  if (models.length === 0) problems.push("no model is listed");
  const defaults = models.filter((model) => model.default).length;
  if (defaults > 1) problems.push(`${defaults} models are marked default`);
  if (before.truncated || after.truncated) {
    problems.push("Claude Code's session folder is too large to count");
  } else if (before.count !== after.count) {
    problems.push(`${before.count} session file(s) before the listing and ${after.count} after it`);
  }
  return result(
    names.models,
    problems,
    `${models.length} model(s), ${defaults} default, and ${after.count} session file(s) before and after`,
  );
}

const haiku = /haiku/i;
const sonnet = /sonnet/i;

function nameMatches(model: AgentModel, pattern: RegExp): boolean {
  return pattern.test(model.id) || pattern.test(model.name);
}

export interface PickedModels {
  /** The listed model that matches haiku. Missing: the session starts on Claude Code's default. */
  cheap: AgentModel | undefined;
  /** `low` when the cheap model offers it. */
  level: string | undefined;
  /** The model to switch to: one matching sonnet, else another listed one. */
  other: AgentModel | undefined;
}

export function pickModels(models: readonly AgentModel[]): PickedModels {
  const cheap = models.find((model) => nameMatches(model, haiku));
  const level = cheap?.thinkingLevels.some((entry) => entry.id === "low") ? "low" : undefined;
  const others = models.filter(
    (model) => model !== cheap && (cheap !== undefined || !model.default),
  );
  const other =
    others.find((model) => nameMatches(model, sonnet)) ??
    others.find((model) => !model.default) ??
    others[0];
  return { cheap, level, other };
}

export interface StoredChoice {
  model: string | null;
  thinkingLevel: string | null;
}

export interface TurnObservation {
  items: readonly TimelineItem[];
  state: SessionState | undefined;
}

/** The models the `agent` items name, each once, in order. */
export function namedModels(items: readonly TimelineItem[]): string[] {
  const named = items.flatMap((item) =>
    item.kind === "agent" && item.model !== null ? [item.model] : [],
  );
  return [...new Set(named)];
}

function agentTexts(items: readonly TimelineItem[]): string {
  return items.map((item) => (item.kind === "agent" ? item.text : "")).join("\n");
}

function choiceText(choice: StoredChoice | undefined): string {
  return choice === undefined
    ? "nothing"
    : `${choice.model ?? "the default model"} at ${choice.thinkingLevel ?? "the default level"}`;
}

function sameChoice(a: StoredChoice | undefined, b: StoredChoice): boolean {
  return a !== undefined && a.model === b.model && a.thinkingLevel === b.thinkingLevel;
}

export interface ModelSwitchObservation {
  startedWith: StoredChoice;
  switchedTo: StoredChoice;
  storedAtStart: StoredChoice | undefined;
  storedAfterSwitch: StoredChoice | undefined;
  first: TurnObservation;
  second: TurnObservation;
}

export function checkModelSwitch(seen: ModelSwitchObservation): CheckResult {
  const problems: string[] = [];
  for (const [label, turn] of [
    ["first", seen.first],
    ["second", seen.second],
  ] as const) {
    if (!/\bok\b/i.test(agentTexts(turn.items))) {
      problems.push(`no agent item holding the word ok in the ${label} reply`);
    }
    if (turn.state !== "done") problems.push(describeFailure(turn.items, turn.state));
  }
  if (!sameChoice(seen.storedAtStart, seen.startedWith)) {
    problems.push(
      `the session started on ${choiceText(seen.storedAtStart)}, not ${choiceText(seen.startedWith)}`,
    );
  }
  if (!sameChoice(seen.storedAfterSwitch, seen.switchedTo)) {
    problems.push(
      `the session held ${choiceText(seen.storedAfterSwitch)} after the switch, not ${choiceText(seen.switchedTo)}`,
    );
  }
  const before = namedModels(seen.first.items);
  const after = namedModels(seen.second.items);
  if (before.length > 0 && after.length > 0 && after.every((name) => before.includes(name))) {
    problems.push(`both replies name ${before.join(", ")}`);
  }
  return result(
    names.switch,
    problems,
    `started on ${choiceText(seen.startedWith)}, switched to ${choiceText(seen.switchedTo)}, and both replies said ok`,
  );
}

export function modelNameLines(first: TurnObservation, second: TurnObservation): string[] {
  const list = (turn: TurnObservation) => namedModels(turn.items).join(", ") || "no model";
  return [`the first reply names: ${list(first)}`, `the second reply names: ${list(second)}`];
}

function toolsAround(items: readonly TimelineItem[], index: number) {
  return {
    before: items.slice(0, index).some((item) => item.kind === "tool"),
    after: items.slice(index + 1).some((item) => item.kind === "tool"),
  };
}

export function checkSteer(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const at = items.findIndex((item) => item.kind === "user" && item.text === steerText);
  if (at === -1) problems.push("no user item holds the steer");
  else {
    const around = toolsAround(items, at);
    if (!around.before) problems.push("no tool item before the steer's user item");
    if (!around.after) problems.push("no tool item after the steer's user item");
    if (!items.slice(at + 1).some((item) => item.kind === "agent" && /blue/i.test(item.text))) {
      problems.push("no agent item holding blue after the steer");
    }
  }
  if (items.some((item) => item.kind === "turn-end"))
    problems.push("the turn did not end normally");
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    names.steer,
    problems,
    "a user item between tool items, a reply holding blue, and one turn that ended normally",
  );
}

export function checkLateSteer(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const at = items.findIndex((item) => item.kind === "user" && item.text === steerText);
  if (at === -1) problems.push("no user item holds the steer");
  else if (!items.slice(at + 1).some((item) => item.kind === "agent" && /blue/i.test(item.text))) {
    problems.push("no agent item holding blue after the steer");
  }
  const command = items.findIndex((item) => item.kind === "user" && item.text === localCommand);
  if (command === -1) problems.push(`no user item holds ${localCommand}`);
  else if (!items.slice(command + 1).some((item) => item.kind === "agent")) {
    problems.push(`no agent item after ${localCommand}`);
  }
  if (items.some((item) => item.kind === "turn-end"))
    problems.push("the turn did not end normally");
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    names.lateSteer,
    problems,
    `a reply holding blue and the output of ${localCommand}, each after its user item, and one turn that ended normally`,
  );
}

export interface StopWithSteerObservation {
  items: readonly TimelineItem[];
  state: SessionState | undefined;
  queue: readonly QueueEntry[];
  quiet: { newItems: number; active: boolean };
}

export function checkStopWithSteer(seen: StopWithSteerObservation): CheckResult {
  const problems: string[] = [];
  if (!seen.items.some((item) => item.kind === "turn-end" && item.outcome === "stopped")) {
    problems.push("no turn end with the outcome stopped");
  }
  if (seen.state !== "stopped") problems.push(describeFailure(seen.items, seen.state));
  const entry = seen.queue.find((held) => held.text === steerText);
  if (entry === undefined) problems.push("the steer is not in the queue");
  else if (entry.kind !== "follow-up")
    problems.push(`the steer is a ${entry.kind} entry, not a follow-up`);
  if (seen.items.some((item) => item.kind === "user" && item.text === steerText)) {
    problems.push("a user item holds the steer");
  }
  if (seen.quiet.newItems > 0) problems.push(`${seen.quiet.newItems} new item(s) after the stop`);
  if (seen.quiet.active) problems.push("the session worked again after the stop");
  return result(
    names.stopWithSteer,
    problems,
    "a stopped turn, the steer back in the queue as a follow-up, and nothing running after the stop",
  );
}

export function checkCommandList(
  list: { commands: readonly AgentCommand[]; known: boolean } | undefined,
): CheckResult {
  const problems: string[] = [];
  if (list === undefined || !list.known) problems.push("the agent reported no list of commands");
  else if (!list.commands.some((command) => command.name === "compact")) {
    problems.push(`${list.commands.length} command(s) listed, and none is compact`);
  }
  return result(names.commands, problems, `compact is among ${list?.commands.length} command(s)`);
}

export interface CompactionObservation {
  items: readonly TimelineItem[];
  state: SessionState | undefined;
  contextBefore: SessionContext | null | undefined;
  contextAfter: SessionContext | null | undefined;
}

export function checkCompaction(seen: CompactionObservation): CheckResult {
  const problems: string[] = [];
  const compaction = seen.items.findLast((item) => item.kind === "compaction");
  let tokens = "";
  if (compaction === undefined || compaction.kind !== "compaction") {
    problems.push("no compaction item");
  } else {
    if (compaction.status !== "done") {
      problems.push(
        `the compaction item is ${compaction.status}${compaction.error === undefined ? "" : `: ${cut(compaction.error, 100)}`}`,
      );
    }
    if (compaction.trigger !== "manual")
      problems.push(`the compaction's trigger is ${compaction.trigger}`);
    if (compaction.tokensBefore === null) problems.push("the compaction item has no tokensBefore");
    if (compaction.tokensAfter === null) problems.push("the compaction item has no tokensAfter");
    tokens = `${compaction.tokensBefore} to ${compaction.tokensAfter} tokens`;
  }
  const { contextBefore: before, contextAfter: after } = seen;
  if (!before) problems.push("no context figure before the compaction");
  if (!after) problems.push("no context figure after the compaction");
  if (before && after && after.used >= before.used) {
    problems.push(`the context figure did not shrink: ${before.used} then ${after.used}`);
  }
  if (seen.state !== "done") problems.push(describeFailure(seen.items, seen.state));
  return result(
    names.compaction,
    problems,
    `a manual compaction, done, ${tokens}, and the context figure from ${before?.used} to ${after?.used}`,
  );
}

export function checkAttachments(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
): CheckResult {
  const problems: string[] = [];
  const text = agentTexts(items);
  for (const [label, pattern] of [
    ["the colour red", /\bred\b/i],
    [attachedWord, new RegExp(attachedWord, "i")],
    [mentionedWord, new RegExp(mentionedWord, "i")],
  ] as const) {
    if (!pattern.test(text)) problems.push(`the reply does not hold ${label}`);
  }
  if (state !== "done") problems.push(describeFailure(items, state));
  return result(
    names.attachments,
    problems,
    `a reply holding red, ${attachedWord} and ${mentionedWord}`,
  );
}

export function checkImageSize(
  items: readonly TimelineItem[],
  state: SessionState | undefined,
  bytes: number,
): CheckResult {
  const problems: string[] = [];
  if (!/\bok\b/i.test(agentTexts(items))) problems.push("no agent item holding the word ok");
  if (state !== "done") problems.push(describeFailure(items, state));
  const size = `${(bytes / mebibyte).toFixed(2)} MiB`;
  return result(
    imageSizeName(bytes),
    problems,
    `an image of ${bytes} bytes (${size}) was accepted, and the reply was ok`,
  );
}

/**
 * Watches the view for the time given and reports what it saw: the items added after `baseline`,
 * and whether the session was working or needing the user at any change.
 */
export async function observeQuiet(
  view: CheckView,
  ms: number,
  baseline: number,
): Promise<{ newItems: number; active: boolean }> {
  let active = false;
  try {
    await view.waitFor("the session to stay quiet", ms, () => {
      active ||= view.state !== undefined && activeStates.includes(view.state);
      return active || view.highestSeq > baseline;
    });
  } catch (error) {
    if (view.aborted) throw error;
  }
  return { newItems: view.itemsAfter(baseline).length, active };
}

export interface ConversationFixture {
  /** A folder the check made, holding `conversationProjectFiles()`. */
  project: string;
}

export interface ConversationProbes {
  sessionFiles: () => Promise<SessionFileCount>;
}

export interface ConversationOptions {
  timing?: Partial<ConversationTiming>;
  announce?: (name: string) => void;
}

export interface ConversationRun {
  results: CheckResult[];
  notes: string[];
}

type Client = Pick<ClientConnection, "call" | "upload">;

interface Opened {
  sessionId: string;
  tools: ReturnType<typeof turnTools>;
}

const names = {
  models: "models: listed with no new session file",
  switch: "model switch: a reply on each model",
  steer: "steer: taken into the running turn",
  lateSteer: "late steers: run as steps of their own, in one turn",
  stopWithSteer: "stop with a steer: the steer is queued again",
  commands: "commands: compact is listed",
  compaction: "compaction: manual, done, with a smaller context",
  attachments: "attachments and a mention: an image, a file and a mentioned file",
  imageSize: "image size",
} as const;

export function imageSizeName(bytes: number): string {
  return `${names.imageSize}: ${(bytes / mebibyte).toFixed(2)} MiB`;
}

function storedChoice(view: CheckView): StoredChoice | undefined {
  const data = view.session?.data;
  return data === undefined
    ? undefined
    : { model: data.model ?? null, thinkingLevel: data.thinkingLevel ?? null };
}

function sameContext(a: SessionContext | null | undefined, b: SessionContext | null | undefined) {
  return a?.used === b?.used && a?.limit === b?.limit;
}

/**
 * Runs the steps of the issue on the real Claude Code, through the client: the model list, a
 * model switch, a steer, a stop with a steer, the command list and a compaction, attachments with
 * a mention, and the largest image. A step that fails or times out fails its check, and the next
 * step still runs. An abort of the view rejects.
 */
export async function runConversationChecks(
  client: Client,
  view: CheckView,
  fixture: ConversationFixture,
  probes: ConversationProbes,
  options: ConversationOptions = {},
): Promise<ConversationRun> {
  const timing = conversationTiming(options.timing);
  const results: CheckResult[] = [];
  const notes: string[] = [];
  const { project } = await client.call("projects.add", { path: fixture.project });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });

  const step = async (name: string, body: () => Promise<void>) => {
    try {
      await body();
    } catch (error) {
      if (view.aborted) throw error;
      results.push(failedCheck(name, error));
    }
  };
  const open = async (choice: ModelChoice = {}): Promise<Opened> => {
    const sessionId = await openSession(client, view, project.id, "full-access", timing, choice);
    return { sessionId, tools: turnTools(client, view, sessionId, timing, options.announce) };
  };
  const rethrowAbort = (error: unknown) => {
    if (view.aborted) throw error;
  };

  let models: readonly AgentModel[] = [];
  await step(names.models, async () => {
    options.announce?.(names.models);
    const before = await probes.sessionFiles();
    models = (await client.call("agents.models", { agent: claudeCodeAgent })).models;
    const after = await probes.sessionFiles();
    results.push(checkModels({ models, before, after }));
    notes.push(...modelLines(models));
  });

  const picked = pickModels(models);
  const cheap: ModelChoice = picked.cheap === undefined ? {} : { model: picked.cheap.id };
  notes.push(
    picked.cheap === undefined
      ? "no listed model matches haiku: the steps start on Claude Code's default model"
      : `the cheapest model: ${picked.cheap.id}${picked.level === undefined ? "" : ` at ${picked.level}`}`,
  );

  await step(names.switch, async () => {
    if (picked.other === undefined) {
      results.push({
        name: names.switch,
        passed: false,
        reason: "no other model is listed to switch to",
      });
      return;
    }
    const startedWith: StoredChoice = {
      model: picked.cheap?.id ?? null,
      thinkingLevel: picked.level ?? null,
    };
    const switchedTo: StoredChoice = { model: picked.other.id, thinkingLevel: null };
    const { sessionId, tools } = await open({
      ...cheap,
      ...(picked.level === undefined ? {} : { thinkingLevel: picked.level }),
    });
    const storedAtStart = storedChoice(view);
    const first = await tools.observed(`${names.switch}, first reply`, prompts.reply);
    if ("failure" in first) return void results.push(first.failure);
    await client.call("sessions.setModel", {
      session: sessionId,
      model: switchedTo.model,
      thinkingLevel: switchedTo.thinkingLevel,
    });
    await view
      .waitFor("the switch in the directory", timing.stopMs, () =>
        sameChoice(storedChoice(view), switchedTo),
      )
      .catch(rethrowAbort);
    const second = await tools.observed(`${names.switch}, second reply`, prompts.reply);
    if ("failure" in second) return void results.push(second.failure);
    results.push(
      checkModelSwitch({
        startedWith,
        switchedTo,
        storedAtStart,
        storedAfterSwitch: storedChoice(view),
        first,
        second,
      }),
    );
    notes.push(...modelNameLines(first, second));
  });

  let steered: Opened | undefined;
  await step(names.steer, async () => {
    steered = await open(cheap);
    const { sessionId, tools } = steered;
    const { since, seq } = await tools.begin(names.steer, sleepPrompt);
    const settled = tools.settledAfter(seq);
    try {
      await view.waitFor(
        "a command item",
        timing.turnMs,
        () =>
          settled() ||
          view
            .itemsAfter(since)
            .some((item) => item.kind === "tool" && item.tool.kind === "command"),
      );
      if (!settled()) {
        await client.call("sessions.send", {
          session: sessionId,
          text: steerText,
          delivery: "steer",
        });
      }
      await view.waitFor("the turn to end", timing.turnMs, settled);
    } catch (error) {
      if (view.aborted) throw error;
      await tools.recover(seq);
      return void results.push(failedCheck(names.steer, error));
    }
    results.push(checkSteer(view.itemsAfter(since), view.state));
  });

  await step(names.lateSteer, async () => {
    if (steered === undefined) throw new Error("the steer step opened no session");
    const { sessionId, tools } = steered;
    const { since, seq } = await tools.begin(names.lateSteer, countPrompt);
    const settled = tools.settledAfter(seq);
    try {
      await view.waitFor(
        "a reply to start",
        timing.turnMs,
        () => settled() || view.itemsAfter(since).some((item) => item.kind === "agent"),
      );
      for (const text of settled() ? [] : [steerText, localCommand]) {
        await client.call("sessions.send", { session: sessionId, text, delivery: "steer" });
      }
      await view.waitFor("the turn to end", timing.turnMs, settled);
    } catch (error) {
      if (view.aborted) throw error;
      await tools.recover(seq);
      return void results.push(failedCheck(names.lateSteer, error));
    }
    results.push(checkLateSteer(view.itemsAfter(since), view.state));
  });

  await step(names.commands, async () => {
    if (steered === undefined) throw new Error("the steer step opened no session");
    options.announce?.(names.commands);
    results.push(
      checkCommandList(await client.call("sessions.commands", { session: steered.sessionId })),
    );
  });

  await step(names.compaction, async () => {
    if (steered === undefined) throw new Error("the steer step opened no session");
    const { sessionId, tools } = steered;
    await view.waitFor(
      "a context figure",
      timing.contextMs,
      () => view.session?.data.context != null,
    );
    const contextBefore = view.session?.data.context;
    const { since, seq } = await tools.begun(names.compaction, () =>
      client.call("sessions.compact", { session: sessionId }),
    );
    try {
      await view.waitFor("the compaction to end", timing.turnMs, tools.settledAfter(seq));
      await view.waitFor(
        "a new context figure",
        timing.contextMs,
        () =>
          view.session?.data.context != null &&
          !sameContext(view.session.data.context, contextBefore),
      );
    } catch (error) {
      if (view.aborted) throw error;
      await tools.recover(seq);
      return void results.push(failedCheck(names.compaction, error));
    }
    results.push(
      checkCompaction({
        items: view.itemsAfter(since),
        state: view.state,
        contextBefore,
        contextAfter: view.session?.data.context,
      }),
    );
  });

  await step(names.stopWithSteer, async () => {
    const { sessionId, tools } = await open(cheap);
    const { since, seq } = await tools.begin(names.stopWithSteer, sleepPrompt);
    try {
      await view.waitFor("a command item", timing.turnMs, () =>
        view.itemsAfter(since).some((item) => item.kind === "tool" && item.tool.kind === "command"),
      );
      await client.call("sessions.send", {
        session: sessionId,
        text: steerText,
        delivery: "steer",
      });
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
      await view
        .waitFor(
          "the queue to hold the steer",
          timing.stopMs,
          () => (view.session?.data.queue?.count ?? 0) > 0,
        )
        .catch(rethrowAbort);
    } catch (error) {
      if (view.aborted) throw error;
      await tools.recover(seq);
      return void results.push(failedCheck(names.stopWithSteer, error));
    }
    const { entries } = await client.call("sessions.queue", { session: sessionId });
    const quiet = await observeQuiet(view, timing.quietMs, view.highestSeq);
    results.push(
      checkStopWithSteer({
        items: view.itemsAfter(since),
        state: view.state,
        queue: entries,
        quiet,
      }),
    );
  });

  let attached: Opened | undefined;
  await step(names.attachments, async () => {
    attached = await open(cheap);
    const image = await client.upload({ name: "red-square.png", bytes: redPng() });
    const file = await client.upload({
      name: attachedFileName,
      bytes: Buffer.from(attachedFileText),
    });
    const turn = await attached.tools.observed(
      names.attachments,
      `${attachmentsPrompt} ${mentionOf(mentionedFileName)}`,
      [image.attachment.id, file.attachment.id],
    );
    results.push("failure" in turn ? turn.failure : checkAttachments(turn.items, turn.state));
  });

  await step(names.imageSize, async () => {
    if (attached === undefined) throw new Error("the attachments step opened no session");
    const large = noisePng();
    const name = imageSizeName(large.length);
    const upload = await client.upload({ name: "noise.png", bytes: large });
    const turn = await attached.tools.observed(name, prompts.reply, [upload.attachment.id]);
    results.push(
      "failure" in turn ? turn.failure : checkImageSize(turn.items, turn.state, large.length),
    );
  });

  return { results, notes };
}
