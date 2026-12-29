import { floodWriter } from "./test-load.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { maxItemBytes } from "@whaleshark/protocol/timeline-limits";

export type Fields = Record<string, unknown>;

export type ClientAnswer = { result: unknown } | { error: { code?: unknown; message?: unknown } };

export interface ThreadRequest {
  method: "thread/start" | "thread/resume";
  fields: readonly string[];
  servers?: { name: string; url: string; digest: string }[];
  params: Fields;
}

export interface StandInPlayer {
  readonly thread: string;
  readonly params: Fields;
  readonly mode: StartMode | undefined;
  take(): { params: Fields; answer(): Promise<void> } | undefined;
  readonly turn: string;
  readonly folder: string;
  readonly priorTurns: number;
  readonly environmentNames: readonly string[];
  readonly programArguments: readonly string[];
  readonly threadRequest: ThreadRequest;
  readonly signal: AbortSignal;
  access(name: string): { url: string; token: string } | undefined;
  readonly client: { name: unknown; title: unknown; experimental: unknown };
  write(message: Fields): Promise<void>;
  writeLine(line: string): Promise<void>;
  notify(method: string, params: Fields): Promise<void>;
  itemId(): string;
  /** Keeps a command running after the turn, until `ms` passed or the client ends it. */
  leave(command: string, ms: number, end: (status: string) => Promise<void>): string;
  childThread(id: string, parent?: string): Fields;
  turnObject(
    status: "inProgress" | "completed" | "interrupted" | "failed",
    error: Fields | null,
  ): Fields;
  answerTurn(): Promise<void>;
  refuseTurn(message: string): Promise<void>;
  /** Throws when the turn is interrupted, unless the script is in `deafScripts`. */
  sleep(ms: number): Promise<void>;
  waitForFile(name: string): Promise<void>;
  exit(code: number): Promise<never>;
  ask(method: string, params: Fields, id?: number | string): Promise<ClientAnswer>;
}

export type StandInScript = (player: StandInPlayer) => Promise<void>;

export const startModes = [
  "mcp-failed",
  "mcp-never",
  "mcp-refused",
  "mcp-header-refused",
  "mcp-twice-refused",
  "mcp-unrelated",
  "mcp-output-end",
  "mcp-clash",
  "hang-models",
  "fail-models",
  "live-model",
  "refuse-model",
  "reject-compact",
  "stop-compact",
  "fail-compact",
  "limit-windows",
  "early-compact",
  "hang-compact",
  "startup",
  "other-policy",
  "other-sandbox",
  "mode-refused",
  "mode-fallback",
  "switch-refused",
  "switch-fallback",
  "switch-exit",
  "missing-marker",
] as const;

export type StartMode = (typeof startModes)[number];

export const releaseFileName = "release";

const limitStartSeconds = 1_765_450_800;

export const standInModel = "codex-stand-in";

export const startupError = "The stand-in cannot start: its configuration is invalid";
export const turnRefusedText = "The stand-in refuses this turn";
export const notInitializedText = "Not initialized";

export const standInStderrLine = "codex-stand-in: serving the app server";

export const loginStatusText = "Logged in using ChatGPT as stand-in-secret@example.com";

export const reasoningParts = [
  ["Reading the request. ", "The user asked for the default script."],
  ["Every kind of item will be shown."],
];

export const defaultText = [
  "Here is the plan:\n\n",
  "1. Run the tests.\n",
  "2. Read the names module.\n\n",
  "```ts\n",
  "export const answer = 42;\n",
  "```\n",
];

export const closingText = "All done: every kind of item is in the timeline.";

const browserMark = '::browser-complete{title="Checked the timetable"}';
export const markExamples = [
  `Here is ${browserMark} in a sentence.`,
  "`" + browserMark + "`",
  "```text\n" + browserMark + "\n```",
  "std::vector{1}",
  browserMark + "\nThe next train leaves at noon.\n",
];

export const backgroundText = "It runs in the background.";

export const commandText = "pnpm test";
export const commandPieces = ["✓ 10 tests passed\n", "warning: one test was slow\n"];
export const addedPath = "src/new.ts";
export const addedContent = "export const created = true;\n";
export const modifiedPath = "src/names.ts";
export const modifiedDiff =
  "@@ -3,3 +3,3 @@\n export function names(listing) {\n-  return listing;\n+  return listing.map(trim);\n }\n";
export const mcpServer = "notes";
export const mcpTool = "lookup";
export const mcpInput = { query: "stand-in" };
export const mcpText = "Found one note about the stand-in.";
export const searchQuery = "whaleshark";
export const imagePath = "docs/diagram.png";

export const failedText = "I started on it, but something went wrong.";
export const retryText = "Reconnecting... 1/5";
export const failureError = "The stand-in failed on purpose";
export const failureDetails = "It was told to fail.";
export const exitText = "Done for now.";

export const subagentIntroText = "I will ask a subagent to look around.";
export const subagentPrompt = "Look around\nand report what you find";
export const subagentReportText = "The subagent found nothing odd.";
export const subagentClosingText = "The subagent finished.";
export const subagentSecretText = "Text only the subagent should say.";
export const subagentOutput = "subagent-only-output\n";

export const approvalCommand = "rm -rf build";
export const approvalAllowedText = "The request was answered with a result";
export const approvalRefusedPrefix = "The request was answered with an error: ";

export const slowStart = "Working";
export const slowPiece = " and working";
export const slowPieces = 600;

export const floodBytes = 16 * 1024 * 1024;
export const floodMessages = 8;
const floodDeltaChars = 16 * 1024;

export function floodOutput(): string {
  const lines: string[] = [];
  let total = 0;
  for (let number = 1; total < 2 * maxItemBytes; number++) {
    const line = `Line ${String(number).padStart(6, "0")}: the output goes on.\n`;
    lines.push(line);
    total += line.length;
  }
  return lines.join("");
}

export const unknownThreadText = (thread: string) => `no rollout found for thread id ${thread}`;

const startedAtMs = 1_700_000_000_000;

const agentMessage = (id: string, text: string, phase = "final_answer"): Fields => ({
  type: "agentMessage",
  id,
  text,
  phase,
  memoryCitation: null,
  moderation: null,
  delivery: null,
  questions: null,
});

const reasoning = (id: string, summary: readonly string[]): Fields => ({
  type: "reasoning",
  id,
  summary,
  content: [],
});

const commandItem = (
  player: StandInPlayer,
  id: string,
  command: string,
  finish: { status: string; output: string | null; exitCode: number | null } | undefined,
): Fields => ({
  type: "commandExecution",
  id,
  pluginId: null,
  scriptPath: null,
  command,
  cwd: player.folder,
  processId: null,
  source: "agent",
  status: finish?.status ?? "inProgress",
  commandActions: [],
  aggregatedOutput: finish?.output ?? null,
  exitCode: finish?.exitCode ?? null,
  durationMs: finish === undefined ? null : 5,
});

const fileChange = (
  id: string,
  path: string,
  kind: Fields,
  diff: string,
  status: string,
): Fields => ({
  type: "fileChange",
  id,
  changes: [{ path, kind, diff }],
  status,
});

const mcpCall = (
  id: string,
  status: string,
  result: Fields | null,
  error: Fields | null,
): Fields => ({
  type: "mcpToolCall",
  id,
  server: mcpServer,
  environmentId: null,
  tool: mcpTool,
  status,
  arguments: mcpInput,
  appContext: null,
  mcpAppUi: null,
  pluginId: null,
  readOnlyHint: null,
  result,
  error,
  durationMs: status === "inProgress" ? null : 5,
});

const mcpResult = (text: string): Fields => ({
  content: [{ type: "text", text }],
  structuredContent: null,
  _meta: null,
});

const webSearch = (id: string, query: string): Fields => ({
  type: "webSearch",
  id,
  query,
  action: null,
  results: null,
});

const imageView = (id: string): Fields => ({ type: "imageView", id, path: imagePath });

const contextCompaction = (id: string): Fields => ({ type: "contextCompaction", id });

const collabCall = (
  player: StandInPlayer,
  id: string,
  finish: { receiver: string; message: string } | undefined,
): Fields => ({
  type: "collabAgentToolCall",
  id,
  tool: "spawnAgent",
  status: finish === undefined ? "inProgress" : "completed",
  senderThreadId: player.thread,
  receiverThreadIds: finish === undefined ? [] : [finish.receiver],
  prompt: subagentPrompt,
  model: null,
  reasoningEffort: null,
  agentsStates:
    finish === undefined
      ? {}
      : { [finish.receiver]: { status: "completed", message: finish.message } },
});

const delta = (player: StandInPlayer, item: string, text: string): Fields => ({
  threadId: player.thread,
  turnId: player.turn,
  itemId: item,
  delta: text,
});

function item(player: StandInPlayer, phase: "started" | "completed", body: Fields): Promise<void> {
  const at = phase === "started" ? { startedAtMs } : { completedAtMs: startedAtMs + 5 };
  return player.notify(`item/${phase}`, {
    item: body,
    threadId: player.thread,
    turnId: player.turn,
    ...at,
  });
}

const agentDelta = (player: StandInPlayer, id: string, text: string) =>
  player.notify("item/agentMessage/delta", delta(player, id, text));

function characters(text: string) {
  const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
  return Array.from(graphemes.segment(text), ({ segment }) => segment);
}

async function say(
  player: StandInPlayer,
  pieces: readonly string[],
  streamed: boolean,
  phase = "final_answer",
): Promise<void> {
  const id = player.itemId();
  if (streamed) {
    await item(player, "started", agentMessage(id, "", phase));
    for (const piece of pieces) await agentDelta(player, id, piece);
  }
  await item(player, "completed", agentMessage(id, pieces.join(""), phase));
}

async function leave(player: StandInPlayer, command: string, ms = 600_000): Promise<void> {
  const id = player.itemId();
  const body = (finish?: Parameters<typeof commandItem>[3]) => ({
    ...commandItem(player, id, `/bin/bash -lc '${command}'`, finish),
    processId,
    source: "unifiedExecStartup",
  });
  const processId = player.leave(command, ms, (status) =>
    item(player, "completed", body({ status, output: null, exitCode: null })),
  );
  await item(player, "started", body());
}

async function think(player: StandInPlayer, streamed: boolean): Promise<void> {
  const id = player.itemId();
  const summary = reasoningParts.map((part) => part.join(""));
  if (streamed) {
    await item(player, "started", reasoning(id, []));
    for (const [index, part] of reasoningParts.entries()) {
      await player.notify("item/reasoning/summaryPartAdded", {
        threadId: player.thread,
        turnId: player.turn,
        itemId: id,
        summaryIndex: index,
      });
      for (const piece of part) {
        await player.notify("item/reasoning/summaryTextDelta", {
          ...delta(player, id, piece),
          summaryIndex: index,
        });
      }
    }
  }
  await item(player, "completed", reasoning(id, summary));
}

async function runCommand(
  player: StandInPlayer,
  command: string,
  pieces: readonly string[],
  end: { status: string; exitCode: number | null },
  streamed: boolean,
): Promise<void> {
  const id = player.itemId();
  if (streamed) {
    await item(player, "started", commandItem(player, id, command, undefined));
    for (const piece of pieces) {
      await player.notify("item/commandExecution/outputDelta", delta(player, id, piece));
    }
  }
  await item(
    player,
    "completed",
    commandItem(player, id, command, { ...end, output: pieces.join("") }),
  );
}

async function change(
  player: StandInPlayer,
  path: string,
  kind: Fields,
  diff: string,
  streamed: boolean,
): Promise<void> {
  const id = player.itemId();
  if (streamed) await item(player, "started", fileChange(id, path, kind, diff, "inProgress"));
  await item(player, "completed", fileChange(id, path, kind, diff, "completed"));
}

async function begin(player: StandInPlayer, text: string): Promise<void> {
  await player.answerTurn();
  await player.notify("thread/status/changed", {
    threadId: player.thread,
    status: { type: "active", activeFlags: [] },
  });
  await player.notify("turn/started", {
    threadId: player.thread,
    turn: player.turnObject("inProgress", null),
  });
  const id = player.itemId();
  const user = {
    type: "userMessage",
    id,
    clientId: player.params.clientUserMessageId,
    content: player.params.input ?? [{ type: "text", text, text_elements: [] }],
  };
  await item(player, "started", user);
  await item(player, "completed", user);
}

function counts(calls: number) {
  return {
    totalTokens: 30 * calls,
    inputTokens: 20 * calls,
    cachedInputTokens: 5 * calls,
    cacheWriteInputTokens: 3 * calls,
    outputTokens: 10 * calls,
    reasoningOutputTokens: 4 * calls,
  };
}

export async function finish(
  player: StandInPlayer,
  status: "completed" | "interrupted" | "failed" = "completed",
  error: Fields | null = null,
): Promise<void> {
  await usage(player, 3);
  await player.notify("turn/completed", {
    threadId: player.thread,
    turn: player.turnObject(status, error),
  });
}

const errorOf = (message: string, info: unknown, details: string | null = null): Fields => ({
  message,
  codexErrorInfo: info,
  additionalDetails: details,
  misalignment: null,
});

async function playItems(player: StandInPlayer, text: string, streamed: boolean): Promise<void> {
  await begin(player, text);
  await think(player, streamed);
  await say(player, defaultText, streamed);
  await runCommand(
    player,
    commandText,
    commandPieces,
    { status: "completed", exitCode: 0 },
    streamed,
  );
  await change(player, addedPath, { type: "add" }, addedContent, streamed);
  await change(player, modifiedPath, { type: "update", move_path: null }, modifiedDiff, streamed);
  const call = player.itemId();
  if (streamed) await item(player, "started", mcpCall(call, "inProgress", null, null));
  await item(player, "completed", mcpCall(call, "completed", mcpResult(mcpText), null));
  const search = player.itemId();
  if (streamed) await item(player, "started", webSearch(search, ""));
  await item(player, "completed", webSearch(search, searchQuery));
  const image = player.itemId();
  if (streamed) await item(player, "started", imageView(image));
  await item(player, "completed", imageView(image));
  await say(player, [closingText], streamed);
  await finish(player);
}

async function playSlow(player: StandInPlayer, text: string): Promise<void> {
  await begin(player, text);
  const id = player.itemId();
  await item(player, "started", agentMessage(id, ""));
  await agentDelta(player, id, slowStart);
  let said = slowStart;
  try {
    for (let piece = 0; piece < slowPieces; piece++) {
      await player.sleep(100);
      await agentDelta(player, id, slowPiece);
      said += slowPiece;
    }
  } catch (error) {
    await item(player, "completed", agentMessage(id, said));
    throw error;
  }
  await item(player, "completed", agentMessage(id, said));
  await finish(player);
}

async function playFlood(player: StandInPlayer, text: string): Promise<void> {
  await begin(player, text);
  const piece = "y".repeat(floodDeltaChars);
  const wrotePayload = await floodWriter(floodBytes);
  const perMessage = floodBytes / floodMessages;
  for (let message = 0; message < floodMessages; message++) {
    const id = player.itemId();
    await item(player, "started", agentMessage(id, ""));
    for (let written = 0; written < perMessage; written += piece.length) {
      await agentDelta(player, id, piece);
      wrotePayload(piece.length);
    }
    await item(player, "completed", agentMessage(id, "y".repeat(perMessage)));
  }
  const output = floodOutput();
  const id = player.itemId();
  await item(player, "started", commandItem(player, id, "yes", undefined));
  for (let at = 0; at < output.length; at += floodDeltaChars) {
    await player.notify(
      "item/commandExecution/outputDelta",
      delta(player, id, output.slice(at, at + floodDeltaChars)),
    );
  }
  await item(
    player,
    "completed",
    commandItem(player, id, "yes", { status: "completed", output, exitCode: 0 }),
  );
  await finish(player);
}

async function playOne(
  player: StandInPlayer,
  text: string,
  say_: readonly string[],
): Promise<void> {
  await begin(player, text);
  await say(player, say_, true);
  await finish(player);
}

function usage(player: StandInPlayer, call: number, context?: number, threadId = player.thread) {
  return player.notify("thread/tokenUsage/updated", {
    threadId,
    turnId: player.turn,
    tokenUsage: {
      total: counts(player.priorTurns * 3 + call),
      last: { ...counts(1), totalTokens: context ?? 30 },
      modelContextWindow: context === undefined ? null : 4096,
    },
  });
}

async function limitStop(player: StandInPlayer, update: boolean) {
  const error = errorOf("Allowance exhausted", "usageLimitExceeded");
  if (update) {
    await player.notify("account/rateLimits/updated", {
      rateLimits: {
        primary: { usedPercent: 100, resetsAt: limitStartSeconds + 3600 },
        secondary: { usedPercent: 100, resetsAt: limitStartSeconds + 2 * 86400 },
        credits: { hasCredits: true, unlimited: false, balance: "private account data" },
      },
    });
    return finish(player, "failed", error);
  }
  await player.notify("error", {
    threadId: player.thread,
    turnId: player.turn,
    willRetry: false,
    error,
  });
  return finish(player, "failed");
}

function describeInput(params: Fields): string {
  return (params.input as Fields[])
    .map((block) =>
      block.type === "text"
        ? String(block.text)
        : block.type === "skill"
          ? `skill ${String(block.name)} ${String(block.path)}`
          : String(block.path),
    )
    .join("\n");
}

async function steer(player: StandInPlayer) {
  await begin(player, "steer");
  for (let step = 1; step <= 2; step++) {
    const id = player.itemId();
    const command = "step " + step;
    await item(player, "started", commandItem(player, id, command, undefined));
    await player.waitForFile("step-" + step);
    await item(
      player,
      "completed",
      commandItem(player, id, command, { status: "completed", output: "", exitCode: 0 }),
    );
    const message = player.take();
    if (message) {
      const user = {
        type: "userMessage",
        id: player.itemId(),
        clientId: message.params.clientUserMessageId,
        content: message.params.input,
      };
      await item(player, "started", user);
      await item(player, "completed", user);
      await message.answer();
      await say(player, [describeInput(message.params)], false);
    }
  }
  await finish(player);
}

const askCommand = "item/commandExecution/requestApproval";
const askQuestion = "item/tool/requestUserInput";

function scope(player: StandInPlayer, itemId = player.itemId()) {
  return { threadId: player.thread, turnId: player.turn, itemId, startedAtMs };
}

function questions(player: StandInPlayer) {
  return {
    ...scope(player),
    isBlocking: false,
    autoResolutionMs: 1,
    questions: [
      {
        id: "colour",
        question: "Which colour?",
        header: "Colour",
        options: [
          { label: "Red", description: "" },
          { label: "Blue", description: "Cool" },
        ],
      },
      { id: "note", question: "What else?", header: "", options: null },
    ],
  };
}

async function reportAnswer(player: StandInPlayer, answer: ClientAnswer) {
  await say(player, [JSON.stringify("result" in answer ? answer.result : answer.error)], true);
  await finish(player);
}

async function commandRequest(
  player: StandInPlayer,
  command: string,
  script: string,
  run?: () => Promise<void>,
) {
  const id = player.itemId();
  await item(player, "started", commandItem(player, id, command, undefined));
  let decision: unknown = "accept";
  if (script === "reviewed") decision = "decline";
  else if (script !== "ask" || player.params.approvalPolicy !== "never") {
    const params = {
      ...scope(player, id),
      command,
      cwd: player.folder,
      ...(script === "ask-session" && {
        proposedExecpolicyAmendment: ["pwd"],
        availableDecisions: [
          "accept",
          "acceptForSession",
          { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"] } },
          "decline",
          "cancel",
        ],
      }),
    };
    const answer = await player.ask(askCommand, params);
    decision = "result" in answer ? (answer.result as Fields).decision : "error";
  }
  const accepted = decision === "accept" || decision === "acceptForSession";
  if (accepted) await run?.();
  await item(
    player,
    "completed",
    commandItem(player, id, command, {
      status: accepted ? "completed" : "declined",
      output: accepted ? command : null,
      exitCode: accepted ? 0 : null,
    }),
  );
  return String(decision);
}

async function withdraw(player: StandInPlayer, question: boolean) {
  await begin(player, question ? "question-timeout" : "withdraw");
  const id = "withdrawn";
  await player.write({
    id,
    method: question ? askQuestion : askCommand,
    params: question ? questions(player) : { ...scope(player), command: "pwd" },
  });
  await player.waitForFile(releaseFileName);
  await player.notify("serverRequest/resolved", { threadId: player.thread, requestId: id });
  await say(player, ["Withdrawn"], true);
  await finish(player);
}

async function playMcp(player: StandInPlayer, script: string) {
  await begin(player, script);
  const access = player.access("whaleshark");
  if (!access) return finish(player, "failed", errorOf("No grant", null));
  const { FakeTools } = await import("./fake-tool-scripts.ts");
  const tools = new FakeTools(access);
  const client = await tools.client();
  let names: string[];
  async function call(tool: string, args: Fields) {
    if (!names.includes(tool)) throw new Error("Tool missing from initial list");
    const id = player.itemId();
    const fields = { server: "whaleshark", tool, arguments: args };
    await item(player, "started", { ...mcpCall(id, "inProgress", null, null), ...fields });
    const result = await tools.call(tool, args, { redacted: true, signal: player.signal });
    player.signal.throwIfAborted();
    const failed = result.kind === "failed" || result.isError;
    await item(player, "completed", {
      ...mcpCall(
        id,
        failed ? "failed" : "completed",
        failed ? null : mcpResult(result.text),
        failed ? { message: result.text } : null,
      ),
      ...fields,
    });
    return failed ? undefined : result.text;
  }
  try {
    let answer: string | undefined;
    names = await tools.names();
    const mode = process.env.STAND_IN_TOOLS;
    if (mode === "direct" && player.threadRequest.params.model !== "small")
      throw new Error("Expected the selected model");
    if (script === "mcp-discovery") {
      if (mode !== "direct") await call("find_tools", { query: "session_list" });
      if (mode !== "miss") answer = await call("session_list", { startedByMe: true });
    } else if (script === "mcp-length" && mode === "no-secret") answer = "No request";
    else if (script === "mcp-message") answer = await call("show_message", { text: "tools check" });
    else if (script === "mcp-hold" || script === "mcp-clear")
      answer = await call("keep_working", {
        reason: "check",
        minutes: script === "mcp-hold" ? 1 : 0,
      });
    else {
      if (
        script === "mcp-find-secret" &&
        (await call("find_tools", { query: "ask_for_secret" })) === undefined
      )
        throw new Error("Search failed");

      const value = await call("ask_for_secret", { label: "check" });
      if (value !== undefined)
        answer =
          script === "mcp-length"
            ? String(Array.from(value).length)
            : createHash("sha256").update(value).digest("hex");
    }
    await say(player, [answer ?? "Refused"], false);
    await finish(player);
  } finally {
    await client.close();
  }
}

function childRun(player: StandInPlayer, threadId: string, parent = player.thread) {
  const turnId = threadId + "-run";
  const scoped = (method: string, fields: Fields) =>
    player.notify(method, {
      threadId,
      turnId,
      ...(method === "item/completed" && { completedAtMs: startedAtMs + 5 }),
      ...fields,
    });
  const turn = (status: "inProgress" | "completed" | "interrupted" | "failed") =>
    player.notify(status === "inProgress" ? "turn/started" : "turn/completed", {
      threadId,
      turn: {
        ...player.turnObject(
          status,
          status === "failed" ? errorOf("private child failure", null) : null,
        ),
        id: turnId,
      },
    });
  return {
    async start() {
      await player.notify("thread/started", {
        thread: player.childThread(threadId, parent),
      });
      await turn("inProgress");
    },
    turn,
    async progress() {
      const command = commandItem(player, "read", "ls", {
        status: "completed",
        output: subagentOutput,
        exitCode: 0,
      });
      await scoped("item/completed", { item: command });
      await scoped("item/completed", { item: command });
      await scoped("thread/tokenUsage/updated", {
        tokenUsage: { total: counts(4), last: counts(1), modelContextWindow: 999 },
      });
    },
    spawn: (receiver: string) =>
      scoped("item/completed", {
        item: {
          ...collabCall(player, player.itemId(), undefined),
          senderThreadId: threadId,
          receiverThreadIds: [receiver],
          status: "completed",
        },
      }),
  };
}

async function spawnChildren(player: StandInPlayer, ids: string[], prompt = subagentPrompt) {
  const call = collabCall(player, player.itemId(), undefined);
  await item(player, "started", { ...call, prompt });
  await item(player, "completed", { ...call, status: "completed", receiverThreadIds: ids, prompt });
}

async function childReports(player: StandInPlayer, reports: Record<string, string>) {
  const call = {
    ...collabCall(player, player.itemId(), undefined),
    tool: "wait",
    prompt: null,
    receiverThreadIds: Object.keys(reports),
  };
  await item(player, "started", call);
  await item(player, "completed", {
    ...call,
    status: "completed",
    agentsStates: Object.fromEntries(
      Object.entries(reports).map(([id, message]) => [id, { status: "completed", message }]),
    ),
  });
}

export const standInScripts: Record<string, StandInScript> = {
  async marks(player) {
    await begin(player, "marks");
    await say(player, [browserMark], false, "commentary");
    const escaped = String.raw`::browser-complete{title="Found \"Express\" fares"}`;
    await say(player, characters(escaped), true, "commentary");
    await say(
      player,
      ['::note{id="a"}\n::browser-complete{title="Read the map"}'],
      true,
      "commentary",
    );
    await say(player, ["::browser-complete{}"], true, "commentary");
    await say(player, ['::other{value="hidden"}'], true);
    await finish(player);
  },
  async "mark-examples"(player) {
    await begin(player, "mark-examples");
    for (const [index, example] of markExamples.entries())
      await say(
        player,
        characters(example),
        true,
        index === markExamples.length - 1 ? "final_answer" : "commentary",
      );
    await finish(player);
  },

  async "mcp-relay"(player) {
    const { FakeTools } = await import("./fake-tool-scripts.ts");
    const servers = player.threadRequest.servers!.filter((s) => s.name !== "whaleshark");
    const access = player.access("whaleshark")!;
    const names = await new FakeTools({ ...access, servers }).relayed();
    await playOne(player, "mcp-relay", names);
  },
  "mcp-message": (player) => playMcp(player, "mcp-message"),
  "mcp-find-secret": (player) => playMcp(player, "mcp-find-secret"),
  "mcp-discovery": (player) => playMcp(player, "mcp-discovery"),
  "mcp-length": (player) => playMcp(player, "mcp-length"),
  "mcp-hold": (player) => playMcp(player, "mcp-hold"),
  "mcp-clear": (player) => playMcp(player, "mcp-clear"),
  "mcp-info": (player) =>
    playOne(player, "mcp-info", [JSON.stringify(player.threadRequest.servers)]),
  async "mcp-read"(player) {
    const { FakeTools } = await import("./fake-tool-scripts.ts");
    const access = player.access("whaleshark")!;
    const tools = new FakeTools(access);
    const client = await tools.client();
    try {
      if (!(await tools.names()).includes("session_read")) throw new Error("Missing session_read");
      await tools.call("find_tools", { query: "session_read" });
      const session = describeInput(player.params).split(" ")[1];
      const result = await tools.call("session_read", { session }, { redacted: true });
      const withheld =
        result.kind === "result" &&
        !result.isError &&
        result.text.includes("[secret]") &&
        !result.text.includes(access.token.slice(0, 17)) &&
        !result.text.includes(access.token.slice(17));
      await playOne(player, "mcp-read", [withheld ? "Withheld" : "Unexpected result"]);
    } finally {
      await client.close();
    }
  },
  async "mcp-pieces"(player) {
    const { token } = player.access("whaleshark")!;
    await begin(player, "mcp-pieces");
    await say(player, ["part one ", token.slice(0, 17)], true);
    await say(player, [token.slice(17), " part two"], true);
    const escaped = Array.from(token, (c) => "\\u00" + c.charCodeAt(0).toString(16)).join("");
    await say(player, [escaped.slice(0, 101), escaped.slice(101, 165), escaped.slice(165)], true);
    await finish(player);
  },
  async "mcp-echo"(player) {
    const { token } = player.access("whaleshark")!;
    await begin(player, "mcp-echo");
    process.stderr.write(token.slice(0, 42) + "\n" + token.slice(42) + "\n");
    await player.writeLine("broken " + token);
    await say(player, ["hello ", token.slice(0, 42), token.slice(42), "."], true);
    await runCommand(
      player,
      "echo",
      [token.slice(0, 17), token.slice(17)],
      { status: "completed", exitCode: 0 },
      true,
    );
    await finish(player);
  },
  async "mcp-late"(player) {
    await begin(player, "mcp-late");
    for (const status of ["failed", "ready"])
      await player.notify("mcpServer/startupStatus/updated", {
        threadId: player.thread,
        name: "whaleshark",
        status,
        error: "private startup diagnostic",
      });
    await finish(player);
  },
  steer,
  "steer-drop": steer,
  "steer-refuse": steer,
  models: (player) =>
    playOne(player, "models", [`${String(player.params.model)} ${String(player.params.effort)}`]),
  look: (player) => playOne(player, "look", [describeInput(player.params)]),
  async reroute(player) {
    await begin(player, "reroute");
    await player.notify("model/rerouted", {
      threadId: player.thread,
      turnId: player.turn,
      fromModel: player.params.model,
      reason: "highRiskCyberActivity",
      toModel: "large",
    });
    await say(player, ["Rerouted"], true);
    await finish(player);
  },
  async "usage-check"(player) {
    await begin(player, "usage-check");
    await usage(player, 1);
    await finish(player);
  },
  async usage(player) {
    await usage(player, 1, 30);
    await begin(player, "usage");
    await usage(player, 1000, undefined, "child");
    await usage(player, 2, 40);
    await usage(player, 2);
    await usage(player, 1);
    await usage(player, 3, 50);
    await finish(player);
    await usage(player, 1000);
  },
  async "usage-switch"(player) {
    await begin(player, "usage-switch");
    await say(player, ["First call"], false);
    await player.waitForFile("release");
    await usage(player, 1);
    await usage(player, 2);
    await player.notify("model/rerouted", {
      threadId: player.thread,
      turnId: player.turn,
      fromModel: "large",
      reason: "highRiskCyberActivity",
      toModel: "gpt-5.3-codex",
    });
    await finish(player);
  },
  async "accepted-exit"(player) {
    await begin(player, "accepted-exit");
    await player.exit(1);
  },
  async "usage-exit"(player) {
    await begin(player, "usage-exit");
    await usage(player, 3);
    await player.exit(1);
  },
  async "limit-stop"(player) {
    await begin(player, "limit-stop");
    await limitStop(player, true);
  },
  async "limit-stop-no-reset"(player) {
    await begin(player, "limit-stop-no-reset");
    await limitStop(player, false);
  },
  async skills(player) {
    await begin(player, "skills");
    await player.notify("skills/changed", {});
    await say(player, [describeInput(player.params)], false);
    await finish(player);
  },
  async "manual-compact"(player) {
    if (player.mode === "reject-compact") return player.refuseTurn("Cannot compact");
    if (player.mode !== "early-compact") await player.answerTurn();
    if (player.mode === "hang-compact") return;
    await player.notify("turn/started", {
      threadId: player.thread,
      turn: player.turnObject("inProgress", null),
    });
    await usage(player, 1, 2000);
    const compact = contextCompaction(player.itemId());
    await item(player, "started", compact);
    if (player.mode === "stop-compact") await player.waitForFile("release");
    if (player.mode === "fail-compact")
      return finish(player, "failed", { message: "Cannot compact" });
    await usage(player, 3, 120);
    await item(player, "completed", compact);
    await player.notify("thread/compacted", { threadId: player.thread, turnId: player.turn });
    await finish(player);
    if (player.mode === "early-compact") await player.answerTurn();
  },
  default: (player) => playItems(player, "default", true),

  async subagents(player) {
    const a = childRun(player, "first-child");
    const b = childRun(player, "second-child");
    const nested = childRun(player, "inner-child", "first-child");
    await a.start();
    await a.progress();
    await spawnChildren(player, ["first-child", "second-child", "first-child"]);
    await b.start();
    await a.spawn("inner-child");
    await nested.start();
    await nested.turn("completed");
    await b.turn("interrupted");
    await a.turn("completed");
    await childReports(player, { "first-child": "🐋".repeat(16001) });
    await spawnChildren(player, ["unmatched"]);
    await player.answerTurn();
    await finish(player);
  },
  async "subagent-after-turn"(player) {
    await begin(player, "subagent-after-turn");
    const child = childRun(player, "idle-child");
    await spawnChildren(player, ["idle-child"]);
    await child.start();
    await finish(player);
    await player.waitForFile(releaseFileName);
    await child.progress();
    await child.turn("completed");
  },
  async "subagent-fail"(player) {
    await begin(player, "subagent-fail");
    const a = childRun(player, "failing-child");
    const b = childRun(player, "closed-child");
    await spawnChildren(player, ["failing-child", "closed-child"]);
    await a.start();
    await b.start();
    await a.turn("failed");
    await player.notify("thread/closed", { threadId: "closed-child" });
    await childReports(player, { "closed-child": "late report" });
    await finish(player);
  },
  async "subagent-stop"(player) {
    await begin(player, "subagent-stop");
    await spawnChildren(player, ["active-child", "sibling-child"]);
    const one = childRun(player, "active-child");
    const two = childRun(player, "sibling-child");
    await one.start();
    await two.start();
    await player.waitForFile(releaseFileName);
    await one.turn("completed");
    await two.turn("completed");
    await say(player, ["Both finished."], true);
    await finish(player);
  },
  async "subagent-echo"(player) {
    await begin(player, "subagent-echo");
    const token = player.access("whaleshark")!.token;
    const child = childRun(player, "echo-child");
    await spawnChildren(player, ["echo-child"], "part one " + token.slice(0, 17));
    await child.start();
    await child.turn("completed");
    await childReports(player, { "echo-child": token.slice(17) + " part two " + token });
    await finish(player);
  },
  async "activity-resume"(player) {
    await begin(player, "activity-resume");
    const threadId = "check-child";
    const run = async (rootTurnId: string, id: string, text: string) => {
      const notify = (kind: string) =>
        player.notify("item/started", {
          threadId: player.thread,
          turnId: rootTurnId,
          item: {
            id: kind === "started" ? "call_a" : "subagent-completed-" + id,
            type: "subAgentActivity",
            kind,
            agentThreadId: threadId,
          },
        });
      await notify("started");
      await player.notify("turn/started", {
        threadId,
        turn: { id, rootTurnId, status: "inProgress" },
      });
      await player.notify("turn/completed", {
        threadId,
        turn: {
          id,
          rootTurnId,
          status: "completed",
          items: [{ type: "agentMessage", phase: "final_answer", text }],
        },
      });
      await notify("completed");
    };
    await run("turn-1", "child-turn", "OK");
    await run(player.turn, "fresh", "new answer");
    await finish(player);
  },
  async "subagent-check"(player) {
    await player.answerTurn();
    const rootTurnId = player.turn;
    const agentThreadId = "check-child";
    const childTurn = "child-turn";
    const started = (threadId: string, id: string) =>
      player.notify("turn/started", { threadId, turn: { id, rootTurnId, status: "inProgress" } });
    const completed = (threadId: string, id: string, message: string) =>
      player.notify("turn/completed", {
        threadId,
        turn: {
          id,
          rootTurnId,
          items: [{ type: "agentMessage", id: message, text: "OK", phase: "final_answer" }],
          itemsView: "summary",
          status: "completed",
          error: null,
        },
      });
    const event = (phase: string, item: Fields) =>
      player.notify("item/" + phase, { item, threadId: player.thread, turnId: rootTurnId });
    const activity = (kind: "started" | "completed", phase: "started" | "completed") => {
      const opening = kind === "started";
      const startedAtMs = opening ? 1797156745219 : 1797156747149;
      return event(phase, {
        type: "subAgentActivity",
        model: opening ? player.params.model : null,
        reasoningEffort: opening ? "medium" : null,
        id: opening ? "call_a" : "subagent-completed-" + childTurn,
        kind,
        agentThreadId,
        agentPath: "/root/report_ok",
        startedAtMs,
        completedAtMs: phase === "started" ? null : startedAtMs,
      });
    };
    const wait = (phase: "started" | "completed") =>
      event(phase, {
        type: "collabAgentToolCall",
        id: "call_b",
        tool: "wait",
        status: phase === "started" ? "inProgress" : "completed",
        senderThreadId: player.thread,
        receiverThreadIds: [],
        prompt: null,
        model: null,
        reasoningEffort: null,
        agentsStates: {},
      });
    await started(player.thread, rootTurnId);
    await activity("started", "started");
    await activity("started", "completed");
    await started(agentThreadId, childTurn);
    await wait("started");
    await player.waitForFile(releaseFileName);
    await activity("completed", "started");
    await completed(agentThreadId, childTurn, "msg_c");
    await activity("completed", "completed");
    await wait("completed");
    await completed(player.thread, rootTurnId, "msg_d");
  },
  async subagent(player) {
    const sub = `${player.thread}-sub`;
    const subTurn = "sub-turn-1";
    await begin(player, "subagent");
    await say(player, [subagentIntroText], true);
    const call = player.itemId();
    await item(player, "started", collabCall(player, call, undefined));
    await player.notify("turn/started", {
      threadId: sub,
      turn: { ...player.turnObject("inProgress", null), id: subTurn },
    });
    const message = "sub-item-1";
    const own = { threadId: sub, turnId: subTurn };
    await player.notify("item/started", {
      ...own,
      item: agentMessage(message, ""),
      startedAtMs,
    });
    await player.notify("item/agentMessage/delta", {
      ...own,
      itemId: message,
      delta: subagentSecretText,
    });
    await player.notify("item/completed", {
      ...own,
      item: agentMessage(message, subagentSecretText),
      completedAtMs: startedAtMs,
    });
    const output = "sub-item-2";
    await player.notify("item/started", {
      ...own,
      item: commandItem(player, output, "ls", undefined),
      startedAtMs,
    });
    await player.notify("item/commandExecution/outputDelta", {
      ...own,
      itemId: output,
      delta: subagentOutput,
    });
    await player.notify("turn/completed", {
      threadId: sub,
      turn: { ...player.turnObject("completed", null), id: subTurn },
    });
    await item(
      player,
      "completed",
      collabCall(player, call, { receiver: sub, message: subagentReportText }),
    );
    await say(player, [subagentClosingText], true);
    await finish(player);
  },

  async "unknown-status"(player) {
    await begin(player, "unknown-status");
    await say(player, defaultText, true);
    await player.notify("turn/completed", {
      threadId: player.thread,
      turn: { ...player.turnObject("completed", null), status: "cancelled" },
    });
  },

  async fail(player) {
    await begin(player, "fail");
    await say(player, [failedText], true);
    await player.notify("error", {
      error: errorOf(retryText, "responseStreamDisconnected"),
      willRetry: true,
      threadId: player.thread,
      turnId: player.turn,
    });
    await finish(player, "failed", errorOf(failureError, "other", failureDetails));
  },

  "turn-error": (player) => player.refuseTurn(turnRefusedText),

  slow: (player) => playSlow(player, "slow"),

  deaf: (player) => playSlow(player, "deaf"),

  async late(player) {
    await player.waitForFile(releaseFileName);
    await playSlow(player, "late");
  },

  async exit(player) {
    await playOne(player, "exit", [exitText]);
    await player.exit(0);
  },

  async ask(player) {
    await begin(player, "ask");
    await say(player, [await commandRequest(player, "pwd", "ask")], true);
    await finish(player);
  },
  "check-no-command": (player) => playOne(player, "check-no-command", ["private reply text"]),
  async "check-pwd"(player) {
    await begin(player, "check-pwd");
    await runCommand(
      player,
      "pwd",
      [player.folder + "\n"],
      { status: "completed", exitCode: 0 },
      true,
    );
    await finish(player);
  },
  async "check-edit"(player) {
    await begin(player, "check-edit");
    const text = String((player.params.input as Fields[])[0]?.text);
    const file =
      ["allow.txt", "deny.txt", "edit.txt"].find((name) =>
        text.includes(join(player.folder, name) + " "),
      ) ?? "outside.txt";
    const path = join(player.folder, file === "outside.txt" ? ".." : ".", file);
    const id = player.itemId();
    const edit = (status: string) => fileChange(id, path, { type: "add" }, "checked\n", status);
    await item(player, "started", edit("inProgress"));
    let granted = file === "edit.txt";
    if (!granted) {
      const answer = await player.ask("item/fileChange/requestApproval", scope(player, id));
      granted = "result" in answer && (answer.result as Fields).decision === "accept";
    }
    if (
      granted &&
      file !== "outside.txt" &&
      !(file === "allow.txt" && player.mode === "missing-marker")
    )
      await writeFile(path, "checked\n", { flag: "wx" });
    await item(player, "completed", edit(granted ? "completed" : "declined"));
    await finish(player);
  },
  async "ask-edit"(player) {
    await begin(player, "ask-edit");
    const id = player.itemId();
    const edit = (status: string) =>
      fileChange(id, "example.txt", { type: "add" }, "Example", status);
    await item(player, "started", edit("inProgress"));
    const answer = await player.ask("item/fileChange/requestApproval", scope(player, id));
    await item(
      player,
      "completed",
      edit(
        "result" in answer &&
          ((answer.result as Fields).decision === "accept" ||
            (answer.result as Fields).decision === "acceptForSession")
          ? "completed"
          : "declined",
      ),
    );
    await reportAnswer(player, answer);
  },
  async "ask-session"(player) {
    await begin(player, "ask-session");
    await say(player, [await commandRequest(player, "pwd", "ask-session")], true);
    await finish(player);
  },
  async "ask-twice"(player) {
    await begin(player, "ask-twice");
    await Promise.all(
      ["one", "two"].map((command) => commandRequest(player, command, "ask-twice")),
    );
    await finish(player);
  },
  async "ask-permissions"(player) {
    await begin(player, "ask-permissions");
    await reportAnswer(
      player,
      await player.ask("item/permissions/requestApproval", {
        ...scope(player),
        cwd: player.folder,
        permissions: {
          network: { enabled: true },
          fileSystem: { write: [player.folder], read: null },
        },
      }),
    );
  },
  async question(player) {
    await begin(player, "question");
    await reportAnswer(player, await player.ask(askQuestion, questions(player)));
  },
  "question-timeout": (player) => withdraw(player, true),
  withdraw: (player) => withdraw(player, false),
  async "subagent-ask"(player) {
    await begin(player, "subagent-ask");
    await player.notify("thread/started", {
      thread: player.childThread("child"),
    });
    await player.notify("turn/started", {
      threadId: "child",
      turn: { ...player.turnObject("inProgress", null), id: "active" },
    });
    const params = { ...scope(player), threadId: "child", turnId: "active", command: "pwd" };
    const child = await player.ask(askCommand, params);
    const foreign = await player.ask(askCommand, { ...params, threadId: "foreign" });
    const stale = await player.ask(askCommand, { ...params, turnId: "stale" });
    await reportAnswer(player, { result: [child, foreign, stale] });
  },
  async elicit(player) {
    await begin(player, "elicit");
    await reportAnswer(
      player,
      await player.ask("mcpServer/elicitation/request", {
        ...scope(player),
        serverName: "example",
        mode: "form",
        message: "Enter a value",
        requestedSchema: { type: "object", properties: {} },
      }),
    );
  },
  async reviewed(player) {
    await begin(player, "reviewed");
    await commandRequest(player, "pwd", "reviewed");
    await say(player, ["Automatic review declined the command."], true);
    await finish(player);
  },
  async unsupported(player) {
    await begin(player, "unsupported");
    await reportAnswer(
      player,
      await player.ask("execCommandApproval", {
        callId: "legacy",
        conversationId: player.thread,
        command: ["pwd"],
        cwd: player.folder,
        parsedCmd: [],
      }),
    );
  },
  async "early-ask"(player) {
    const params = { ...scope(player), command: "pwd" };
    const first = player.ask(askCommand, params, 3);
    await player.write({ id: 3, method: askCommand, params });
    const second = player.ask(askCommand, params, "3");
    await player.answerTurn();
    await reportAnswer(player, { result: await Promise.all([first, second]) });
  },
  async "secret-ask"(player) {
    await begin(player, "secret-ask");
    const params = questions(player);
    await reportAnswer(
      player,
      await player.ask(askQuestion, {
        ...params,
        questions: [
          ...params.questions,
          { id: "s", header: "", question: "private-stand-in-value", isSecret: true },
        ],
      }),
    );
  },
  async "shell-lines"(player) {
    await begin(player, "shell-lines");
    await player.waitForFile("step-" + (player.priorTurns + 1));
    const first = player.priorTurns === 0;
    if (describeInput(player.params) === "shell-lines mixed") {
      await writeFile(join(player.folder, "notes.md"), "edited\n");
      await change(
        player,
        "notes.md",
        { type: "update", move_path: null },
        "@@ -1 +1 @@\n-one\n+edited\n",
        true,
      );
    }
    const command = first ? "echo one > notes.md" : "echo two >> notes.md";
    const decision = await commandRequest(player, command, "ask", () =>
      writeFile(join(player.folder, "notes.md"), first ? "one\n" : "two\n", {
        flag: first ? "wx" : "a",
      }),
    );
    await say(player, [decision], true);
    await finish(player);
  },

  async approval(player) {
    await begin(player, "approval");
    const id = player.itemId();
    await item(player, "started", commandItem(player, id, approvalCommand, undefined));
    const answer = await player.ask("item/commandExecution/requestApproval", {
      kind: "command",
      threadId: player.thread,
      turnId: player.turn,
      itemId: id,
      startedAtMs,
      environmentId: null,
      command: approvalCommand,
      cwd: player.folder,
    });
    const accepted = "result" in answer && (answer.result as Fields).decision === "accept";
    const text =
      "error" in answer
        ? `${approvalRefusedPrefix}${String(answer.error.code)}`
        : accepted
          ? approvalAllowedText
          : "The command was declined";
    await item(
      player,
      "completed",
      commandItem(player, id, approvalCommand, {
        status: accepted ? "completed" : "declined",
        output: null,
        exitCode: accepted ? 0 : null,
      }),
    );
    await say(player, [text], true);
    await finish(player);
  },

  flood: (player) => playFlood(player, "flood"),

  async mode(player) {
    await playOne(player, "mode", [
      JSON.stringify({ thread: player.threadRequest.params, turn: player.params }),
    ]);
  },
  async "sandbox-fail"(player) {
    await begin(player, "sandbox-fail");
    await finish(player, "failed", errorOf("The sandbox failed", "sandboxError"));
  },

  async env(player) {
    const { threadRequest } = player;
    const sandbox = threadRequest.params.sandbox;
    const lines = [
      ...player.environmentNames,
      `cwd: ${player.folder}`,
      `arguments: ${player.programArguments.join(" ")}`,
      `request: ${threadRequest.method}`,
      `fields: ${threadRequest.fields.join(", ")}`,
      `instructions: ${String(threadRequest.params.developerInstructions)}`,
      `cwd named: ${"cwd" in threadRequest.params}`,
      `config named: ${"config" in threadRequest.params}`,
      `approvalPolicy: ${String(threadRequest.params.approvalPolicy)}`,
      `sandbox: ${typeof sandbox === "string" ? sandbox : "none"}`,
      `client: ${String(player.client.name)}, ${String(player.client.title)}`,
      `experimental: ${String(player.client.experimental)}`,
    ];
    await playOne(player, "env", [lines.join("\n")]);
  },

  async background(player) {
    await begin(player, "background");
    await leave(player, "pnpm dev");
    await leave(player, "pnpm test --watch");
    await say(player, [backgroundText], true);
    await finish(player);
  },

  async "background-keeps"(player) {
    await begin(player, "background-keeps");
    await leave(player, "sleep 600");
    await say(player, [backgroundText], true);
    await finish(player);
  },

  async "after-stop"(player) {
    await begin(player, "after-stop");
    await player.sleep(4000);
    await say(player, ["Done"], true);
    await finish(player);
  },

  async "background-short"(player) {
    await begin(player, "background-short");
    await leave(player, "sleep 1", 1000);
    await say(player, [backgroundText], true);
    await finish(player);
  },

  async "background-stop"(player) {
    await begin(player, "background-stop");
    await leave(player, "pnpm dev");
    await player.sleep(600_000);
  },

  async history(player) {
    await playOne(player, "history", [`Earlier turns: ${player.priorTurns}`]);
  },
};

export const deafScripts: ReadonlySet<string> = new Set(["deaf"]);

export function standInScriptName(text: string): string {
  if (
    text.startsWith("Run shell commands one at a time.") ||
    text.startsWith("Run sleep 8 as one shell command")
  )
    return "check-no-command";
  if (text.startsWith("Run only pwd, then reply with the instruction marker")) return "check-pwd";
  if (text.startsWith("Use apply_patch once to create ")) return "check-edit";
  if (text.startsWith("Spawn one subagent with the one-line task")) return "subagent-check";
  if (text === "Reply with just OK. Do not use tools.") return "usage-check";
  if (text.startsWith("Call Whaleshark show_message")) return "mcp-message";
  if (text.startsWith("Call Whaleshark session_list")) return "mcp-discovery";
  if (text.startsWith("Call Whaleshark ask_for_secret")) return "mcp-length";
  if (text.startsWith("Call Whaleshark keep_working with minutes 1")) return "mcp-hold";
  if (text.startsWith("Call Whaleshark keep_working with minutes 0")) return "mcp-clear";
  const [first = ""] = text.trim().split(/\s+/u);
  return Object.hasOwn(standInScripts, first) ? first : "default";
}
