import { floodWriter } from "./test-load.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isObject } from "./acp-updates.ts";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { maxItemBytes } from "@whaleshark/protocol/timeline-limits";

export const standInSessionId = (number: number) => `stand-in-session-${number}`;

export type StandInOutcome =
  | { stopReason: string; usage?: unknown; _meta?: unknown }
  | { error: { code: number; message: string; data?: unknown } };

export interface StandInPlayer {
  readonly sessionId: string;
  readonly handover?: ReturnType<typeof inspectServers>;
  readonly signal: AbortSignal;
  readonly prompt: string;
  readonly blocks: readonly Record<string, unknown>[];
  permission(): string;
  model(): string;
  reroute(): Promise<void>;
  advance(step: number): Promise<void>;
  readonly turns: number;
  readonly words: readonly string[];
  readonly folder: string;
  readonly args: readonly string[];
  readonly environmentNames: readonly string[];
  readonly initialize: unknown;
  readonly projectConfig: unknown;
  mode(): string | undefined;
  changeMode(mode: string): Promise<void>;
  write(message: unknown): Promise<void>;
  writeLine(line: string): Promise<void>;
  update(update: Record<string, unknown>, sessionId?: string): Promise<void>;
  /** Rejects when the turn is cancelled, unless the script ignores cancels. */
  sleep(ms: number): Promise<void>;
  request(method: string, params: unknown, withdraw?: boolean): Promise<unknown>;
  callId(): string;
  after(run: () => Promise<void>): void;
  exit(code: number): Promise<never>;
}

export type StandInScript = (player: StandInPlayer) => Promise<StandInOutcome | undefined>;

export const thoughtPieces = [
  "Reading the request. ",
  "The user asked for the default script, ",
  "so I will show every kind of tool.",
];

export const defaultText = [
  "Here is the plan:\n\n",
  "1. Run the tests.\n",
  "2. Read the names module.\n\n",
  "```ts\n",
  "export const answer = 42;\n",
  "```\n",
];

export const closingText = "All done: every kind of tool is in the timeline.";

export const commandOutput = "✓ 10 tests passed\n";
export const readText = "export function names() {}";
export const searchText = "src/a.ts:3:// TODO one\nsrc/a.ts:9:// TODO two";
export const fetchText = "Example Domain. This domain is for use in examples.";
export const thinkText = "Weighing the order of the changes.";
export const otherText = "Found one note about the stand-in.";
export const addedPath = "src/new.ts";
export const addedText = "export const created = true;\n";
export const modifiedPath = "src/names.ts";
export const modifiedOld = "export function names(listing) {\n  return listing;\n}\n";
export const modifiedNew = "export function names(listing) {\n  return listing.map(trim);\n}\n";

export const firstMessage = ["First message, ", "told apart by its id."];
export const secondMessage = ["Second message, ", "told apart by its id."];
export const beforeToolText = "Before the tool.";
export const afterToolText = "After the tool.";

export const failedCommandOutput = "error: the build failed\n";
export const failedOtherText = "The note service refused the lookup.";
export const finalToolText = "The tool was reported once, already done.";
export const neverAddedTitle = "A tool call nobody announced";
export const neverAddedText = "Output of a tool call nobody announced.";

export const noticeTitle = "Heads up";
export const noticeDescription = "The notice has a second line.";

export const subagentSession = "stand-in-subagent";
export const subagentText = "Text only the subagent should say.";

export const promptErrorText = "The stand-in failed on purpose";
export const startupErrorText = "The stand-in cannot start: it was told to fail";
export const authErrorText = "Authentication required";
export const modeRefusedText = "This agent refuses to change its mode.";
export const modeRefusedPromptText = "The mode was never changed.";

export const crashText = "Starting the build";
export const exitText = "Done for now.";
export const lateText = ["Late chunk one. ", "Late chunk two."];
export const lateMarker = "late updates are done";
export const malformedText = "Only this message is valid.";
export const malformedWriteText = (code: string | number) =>
  `The file write was answered with ${code}.`;
export const slowStart = "Working";
export const slowPiece = " and working";
export const slowPieces = 600;
const slowMs = 60_000;
export const waitingKinds = ["edit", "delete", "move", "read", "fetch"] as const;
export const waitingTitle = (kind: string) => `Waiting for the details of ${kind}`;

export const misleadinglyNamedOptions = {
  allow_once: { optionId: "option-c", name: "Reject always" },
  allow_always: { optionId: "option-a", name: "Allow once" },
  reject_once: { optionId: "option-d", name: "Allow always" },
  reject_always: { optionId: "option-b", name: "Reject once" },
} as const;
export const sharedOptionId = "option-shared";
export const askText = (outcome: string) => `The permission was answered with ${outcome}.`;
export const historyText = (turns: number) => `Earlier turns in this session: ${turns}.`;

export const secretCanary = "test-only-83f4-acp";
export const askRequestId = "ask";
export const writeRequestId = "write-1";

export const floodBytes = 64 * 1024 * 1024;
const floodPieceChars = 16 * 1024;
export const malformedLineChars = 17 * 1024 * 1024;
export const floodDiffChars = 2 * 1024 * 1024;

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

export function floodDiffText(prefix: string): string {
  const lines: string[] = [];
  let total = 0;
  for (let number = 1; total < floodDiffChars; number++) {
    const line = `${prefix} ${String(number).padStart(7, "0")}\n`;
    lines.push(line);
    total += line.length;
  }
  return lines.join("");
}

const text = (value: string) => ({ type: "text", text: value });
const contentOf = (value: string) => [{ type: "content", content: text(value) }];

function chunk(
  kind: "agent_message_chunk" | "agent_thought_chunk",
  value: string,
  messageId?: string,
) {
  return {
    sessionUpdate: kind,
    content: text(value),
    ...(messageId === undefined ? {} : { messageId }),
  };
}

async function say(player: StandInPlayer, pieces: readonly string[], messageId: string) {
  for (const piece of pieces) await player.update(chunk("agent_message_chunk", piece, messageId));
}

async function untilReleased(player: StandInPlayer) {
  while (!existsSync(join(player.folder, "release"))) await player.sleep(20);
}

interface ToolFields extends Record<string, unknown> {
  title: string;
  kind: string;
}

async function runTool(
  player: StandInPlayer,
  start: ToolFields,
  done: Record<string, unknown>,
  id = player.callId(),
): Promise<string> {
  await player.update({
    sessionUpdate: "tool_call",
    toolCallId: id,
    status: "in_progress",
    ...start,
  });
  await player.update({
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    status: "completed",
    ...done,
  });
  return id;
}

interface StandInOption {
  optionId: string;
  name: string;
  kind: string;
}

function permissionOptions(
  kinds = "allow_once,allow_always,reject_once,reject_always",
): StandInOption[] {
  return kinds.split(",").map((entry) => {
    const [kind = "", flag] = entry.split(":");
    const { optionId, name } =
      misleadinglyNamedOptions[kind as keyof typeof misleadinglyNamedOptions];
    const ids: Record<string, string> = { long: "o".repeat(2000), shared: sharedOptionId };
    return { optionId: ids[flag ?? ""] ?? optionId, name, kind };
  });
}

export function trustPermission(sessionId: string, folder: string) {
  return {
    sessionId,
    toolCall: {
      toolCallId: "trust",
      title: "Trust this folder?",
      name: "trust",
      kind: "other",
      rawInput: { path: folder },
    },
    options: permissionOptions(),
  };
}

function chosenKind(answer: unknown, options: StandInOption[]) {
  const { outcome } = answer as { outcome: { outcome: string; optionId?: string } };
  const named = options.filter(({ optionId }) => optionId === outcome.optionId);
  return named.length === 1 ? (named[0]?.kind ?? "nothing") : (outcome.optionId ?? outcome.outcome);
}

const copilotOptions = [
  { optionId: "once", kind: "allow_once", name: "Once" },
  { optionId: "folder", kind: "allow_always", name: "In this folder" },
  { optionId: "session", kind: "allow_always", name: "For this session" },
  { optionId: "no", kind: "reject_once", name: "No" },
];

async function copilotEdit(player: StandInPlayer, path: string) {
  const fileName = join(player.folder, path);
  const toolCallId = player.callId();
  const call = { toolCallId, kind: "edit", status: "pending" };
  await player.update({
    sessionUpdate: "tool_call",
    ...call,
    title: "apply_patch",
    rawInput: `*** Begin Patch\n*** Add File: ${fileName}\n+whaleshark\n*** End Patch`,
  });
  let allowed =
    player.permission() === "on" && !player.environmentNames.includes("STAND_IN_AUTO_GRANT");
  if (!allowed) {
    const options = ["allow_once", "allow_always", "reject_once"].map((kind) => ({
      kind,
      optionId: kind,
      name: kind,
    }));
    const answer = await player.request("session/request_permission", {
      sessionId: player.sessionId,
      toolCall: {
        ...call,
        title: "Create file",
        rawInput: {
          fileName,
          diff: `--- /dev/null\n+++ ${fileName}\n@@ -0,0 +1 @@\n+whaleshark\n`,
        },
        locations: [{ path: fileName }],
      },
      options,
    });
    allowed = chosenKind(answer, options) === "allow_once";
  }
  if (allowed) writeFileSync(fileName, "whaleshark", { flag: "wx" });
  await player.update({
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: allowed ? "completed" : "failed",
    ...(allowed && {
      content: [{ type: "diff", path: fileName, oldText: "", newText: "whaleshark" }],
    }),
  });
  await say(player, [allowed ? "created" : "declined"], toolCallId);
  return { stopReason: "end_turn" };
}

async function askTool(
  player: StandInPlayer,
  {
    options = permissionOptions(),
    command = "pnpm test",
    path = addedPath,
    kind = "execute",
    sessionId = player.sessionId,
    withdraw = false,
  }: {
    options?: StandInOption[];
    command?: string;
    path?: string;
    kind?: string;
    sessionId?: string;
    withdraw?: boolean;
  } = {},
) {
  const toolCallId = player.callId();
  const edit = command === "edit";
  const tool = edit
    ? {
        title: `Create ${path}`,
        kind: "edit",
        content: [{ type: "diff", path, oldText: null, newText: addedText }],
      }
    : { title: command, kind, rawInput: { command } };
  await player.update(
    { sessionUpdate: "tool_call", toolCallId, status: "pending", ...tool },
    sessionId,
  );
  const answer = await player.request(
    "session/request_permission",
    {
      sessionId,
      toolCall:
        sessionId === player.sessionId
          ? { toolCallId, title: tool.title, kind: tool.kind }
          : { toolCallId, ...tool },
      options,
    },
    withdraw,
  );
  const chosen = chosenKind(answer, options);
  const allowed = chosen === "allow_once" || chosen === "allow_always";
  if (
    (allowed || player.environmentNames.includes("STAND_IN_IGNORES_DENIAL")) &&
    (player.args[0] === "agent" || player.args[0] === "--acp") &&
    [
      "approved.txt",
      "denied.txt",
      "full-access.txt",
      "command-approved.txt",
      "command-denied.txt",
    ].includes(path)
  )
    writeFileSync(join(player.folder, path), "whaleshark", { flag: "wx" });
  await player.update(
    {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: allowed ? "completed" : "failed",
      ...(!edit && {
        content: contentOf(allowed ? commandOutput : failedCommandOutput),
        rawOutput: { exitCode: allowed ? 0 : 1 },
      }),
    },
    sessionId,
  );
  await say(player, [askText(chosen)], toolCallId);
  return { stopReason: "end_turn" };
}

async function checkColour(player: StandInPlayer) {
  const answer = (await player.request("elicitation/create", {
    sessionId: player.sessionId,
    message: "Choose red or blue",
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { colour: { type: "string", enum: ["Red", "Blue"] } },
    },
  })) as { content?: { colour: string } };
  await say(player, [answer.content?.colour ?? "unavailable"], "answer");
  return { stopReason: "end_turn" };
}

export const copilotCommands = ["compact", "allow-all", "model", "review"].map((name) => ({
  name,
  description: name,
}));

export const standInCommands = [
  { name: "compact", description: "Compact" },
  { name: "hello", description: "Greet", input: { hint: "a name" } },
  { name: "clear", description: "" },
];

function interrupted(signal: AbortSignal) {
  return new Promise<undefined>((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
}

export async function playTitle(
  title: string,
  player: StandInPlayer,
  report: (event: string, extra: Record<string, unknown>) => void,
  release: () => Promise<void>,
): Promise<StandInOutcome> {
  const { sessionId } = player;
  async function cancelled() {
    await interrupted(player.signal);
    return { stopReason: "cancelled" };
  }
  switch (title) {
    case "terminal":
      await player
        .request("terminal/create", { sessionId, command: "stand-in" })
        .catch(() => report("refused", {}));
      break;
    case "wrong-content":
      await player.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "image", text: "Other data" },
      });
      break;
    case "wrong-update":
      await player.write({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: [] },
      });
      break;
    case "permission":
    case "question": {
      const answer =
        title === "permission"
          ? await player.request(
              "session/request_permission",
              trustPermission(sessionId, player.folder),
            )
          : await player.request("elicitation/create", {
              sessionId,
              message: "Which colour?",
              mode: "form",
              requestedSchema: { type: "object", properties: { colour: { type: "string" } } },
            });
      report(title, { answer });
      return cancelled();
    }
    case "tool":
    case "tool-update":
      await player.update({
        sessionUpdate: title === "tool" ? "tool_call" : "tool_call_update",
        toolCallId: "unexpected",
        title: "Unexpected tool",
      });
      return cancelled();
    case "broken":
      await player.write({
        jsonrpc: "2.0",
        id: {},
        method: "session/request_permission",
        params: trustPermission(sessionId, player.folder),
      });
      return cancelled();
    case "malformed":
      await player.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: null },
      });
      return cancelled();
    case "drift":
      await player.reroute();
      return cancelled();
    case "hang":
      return cancelled();
    case "exit":
      return player.exit(1);
    case "held":
      await release();
      break;
  }
  await player.update(chunk("agent_thought_chunk", "private thoughts"));
  await player.update(chunk("agent_message_chunk", "wrong session"), "another-session");
  if (title === "long") await say(player, ["🌊".repeat(9999), "🌊".repeat(10000), "🌊"], "title");
  else if (title !== "empty") await say(player, ["Repair the ", "pipeline"], "title");
  return title === "failure"
    ? { error: { code: -32603, message: "Title failed" } }
    : { stopReason: title === "cancelled" ? "cancelled" : "end_turn" };
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function inspectServers(
  method: string,
  servers: unknown,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  if (!Array.isArray(servers) || servers.length > 51) return;
  const names: string[] = [];
  let access: { url: string; token: string } | undefined;
  for (const server of servers) {
    if (
      !isObject(server) ||
      typeof server.name !== "string" ||
      typeof server.url !== "string" ||
      !Array.isArray(server.headers)
    )
      return;
    const { name, url, headers } = server;
    if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(name) || names.includes(name)) return;
    if (!access) {
      const value: unknown = headers[0]?.value;
      if (
        !/^whaleshark(?:[0-9a-f]{20})?$/u.test(name) ||
        !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u.test(url) ||
        typeof value !== "string" ||
        !/^Bearer [a-zA-Z0-9_-]{43}$/u.test(value)
      )
        return;
      const token = value.slice(7);
      if ([...args, ...Object.values(env)].some((entry) => entry?.includes(token))) return;
      access = { url, token };
    } else if (!url.startsWith(access.url + "/s/")) return;
    if (
      !isDeepStrictEqual(server, {
        type: "http",
        name,
        url,
        headers: [{ name: "Authorization", value: "Bearer " + access.token }],
      })
    )
      return;
    names.push(name);
  }
  return {
    access,
    report: {
      method,
      names,
      count: names.length,
      digest: digest(JSON.stringify(servers)),
      toolArgs: args.includes("--with-tools"),
    },
  };
}

async function playMcp(player: StandInPlayer, script: string): Promise<StandInOutcome> {
  const access = player.handover?.access;
  if (!access) return { error: { code: -32602, message: "Missing test endpoint" } };
  const { FakeTools } = await import("./fake-tool-scripts.ts");
  const tools = new FakeTools(access);
  const client = await tools.client();
  const { signal } = player;
  let waiting: Promise<string | undefined> | undefined;
  async function call(tool: string, rawInput: Record<string, unknown>) {
    const toolCallId = player.callId();
    const checking = script === "check";
    const name = checking ? "call_mcp_tool" : "whaleshark__" + tool;
    const args = {
      ServerName: player.handover?.report.names[0],
      ToolName: tool,
      Arguments: rawInput,
    };
    await player.update({
      sessionUpdate: "tool_call",
      toolCallId,
      name,
      title: name,
      kind: checking ? "execute" : "other",
      ...(checking ? { rawInput: args, args } : { rawInput }),
      status: "in_progress",
    });
    const result = await tools.call(tool, rawInput, { redacted: true });
    if (signal.aborted) {
      if (result.kind === "result" && result.isError)
        process.stderr.write("The cancelled call returned a tool error.\n");
      return;
    }
    const failed = result.kind === "failed" || result.isError;
    const output = result.kind === "failed" ? "Connection failed" : result.text;
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: failed ? "failed" : "completed",
      rawOutput: output,
      content: contentOf(output),
    });
    return failed ? undefined : result.text;
  }
  try {
    let answer;
    if (script === "check") {
      const text = /with text "([^"]+)"/u.exec(player.prompt)?.[1];
      if (text) {
        if (await call("show_message", { text })) answer = "done";
      } else if (await call("find_tools", { query: "ask_for_secret" })) {
        const value = await call("ask_for_secret", { label: "check" });
        if (value) answer = String(value.length);
      }
    } else if (script === "mcp-message")
      answer = await call("show_message", { text: "ACP message" });
    else if (script === "mcp-hold")
      answer = await call("keep_working", { minutes: 1, reason: "ACP build" });
    else {
      const listed = await tools.untilListed("ask_for_secret");
      if ((await call("find_tools", { query: "ask_for_secret" })) === undefined)
        throw new Error("Search failed");
      await listed.done;
      if (!(await tools.names()).includes("ask_for_secret")) throw new Error("Missing secret tool");
      waiting = call("ask_for_secret", { label: "ACP test value" });
      const value = await Promise.race([waiting, interrupted(signal)]);
      if (signal.aborted) return { stopReason: "cancelled" };
      if (value !== undefined) answer = digest(value);
    }
    await say(player, [answer ?? "Tool error"], "result");
    return { stopReason: "end_turn" };
  } finally {
    player.after(async () => {
      await waiting;
      await client.close();
    });
  }
}

async function mcpAsk(player: StandInPlayer) {
  const options = permissionOptions();
  const tools =
    player.prompt === "copilot-mcp-name"
      ? [undefined]
      : ["show_message", "test_turn_wait", undefined];
  for (const tool of tools) {
    const name = "whaleshark__" + (tool ?? "show_message");
    const toolCallId = player.callId();
    const toolCall = {
      toolCallId,
      title: name,
      name,
      kind: "execute",
      rawInput: { command: name },
      ...(tool &&
        player.handover?.access && { _meta: { injected: { server: "whaleshark", tool } } }),
    };
    await player.update({ sessionUpdate: "tool_call", status: "pending", ...toolCall });
    const answer = await player.request("session/request_permission", {
      sessionId: player.sessionId,
      toolCall,
      options,
    });
    const chosen = chosenKind(answer, options);
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: chosen === "allow_once" ? "completed" : "failed",
    });
    await say(player, [askText(chosen)], toolCallId);
  }
  return { stopReason: "end_turn" };
}

async function echoParts(player: StandInPlayer, token: string, completed: boolean) {
  for (const [index, part] of [
    token.slice(0, 13),
    token.slice(13, 28),
    token.slice(28),
  ].entries()) {
    const escapedPart = "\\u00" + part.charCodeAt(0).toString(16) + part.slice(1);
    if (completed)
      await player.update({
        sessionUpdate: "tool_call",
        status: "completed",
        toolCallId: player.callId(),
        title: "completed part " + index,
        kind: "other",
        rawOutput: escapedPart,
        content: contentOf(escapedPart),
      });
    else await say(player, [escapedPart], "part-" + index);
  }
}

async function mcpEcho(player: StandInPlayer) {
  const token = player.handover?.access?.token;
  if (!token) throw new Error("Missing test token");
  await say(player, ["single " + token], "one");
  const escaped = JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: player.sessionId,
      update: chunk("agent_message_chunk", "escaped " + token, "two"),
    },
  });
  await player.writeLine(
    escaped.replace(
      token,
      Array.from(token, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join(""),
    ),
  );
  await say(player, ["split " + token.slice(0, 42), token.slice(42) + " end."], "three");
  await echoParts(player, token, false);
  await player.update({
    sessionUpdate: "tool_call",
    status: "completed",
    toolCallId: player.callId(),
    title: "completed echo",
    kind: "other",
    rawOutput: token,
    content: contentOf(token),
  });
  process.stderr.write("stderr " + token.slice(0, 17));
  process.stderr.write(token.slice(17) + "\n");
  await runTool(
    player,
    { kind: "other", title: "echo", rawInput: { argument: token } },
    { rawOutput: token, content: contentOf(token) },
  );
  return { error: { code: -32603, message: "error " + token } };
}

export const standInScripts: Record<string, StandInScript> = {
  async "mcp-servers"(player) {
    await say(player, [JSON.stringify(player.handover?.report)], "servers");
    return { stopReason: "end_turn" };
  },
  "mcp-message": (player) => playMcp(player, "mcp-message"),
  "mcp-find-secret": (player) => playMcp(player, "mcp-find-secret"),
  "mcp-hold": (player) => playMcp(player, "mcp-hold"),
  "mcp-ask": mcpAsk,
  "copilot-mcp-name": mcpAsk,
  "copilot-model-fix": (player) => standInScripts.reroute!(player),
  async "native-commands"(player) {
    await player.update({
      sessionUpdate: "available_commands_update",
      availableCommands: ["review", "research", "init", "agent", "permissions"].map((name) => ({
        name,
        description: name,
      })),
    });
    return { stopReason: "end_turn" };
  },
  async "copilot-commands"(player) {
    await player.update({
      sessionUpdate: "available_commands_update",
      availableCommands: copilotCommands,
    });
    return { stopReason: "end_turn" };
  },
  "mcp-echo": mcpEcho,
  async suggest(player) {
    const session = (player.initialize as { clientCapabilities?: { session?: unknown } })
      ?.clientCapabilities?.session;
    const offered = isObject(session) && isObject(session.promptSuggestions);
    const later = player.words[0] === "later";
    const text = player.words.slice(later ? 1 : 0).join(" ") || "Run the tests";
    const suggest = () =>
      player.update({
        sessionUpdate: "prompt_suggestions_update",
        suggestions: [
          { prompt: [{ type: "resource_link", name: "a.ts", uri: "file:///a.ts" }] },
          { prompt: [{ type: "text", text }] },
        ],
      });
    await say(player, [offered ? "suggestions offered" : "suggestions not offered"], "suggest");
    if (offered && later) player.after(suggest);
    else if (offered) await suggest();
    return { stopReason: "end_turn" };
  },
  async "grok-pricing"(player) {
    return {
      error: {
        code: -32003,
        message: "Rate limited",
        data: {
          message:
            player.words[0] === "long"
              ? "a\u0000b" + "x".repeat(2000)
              : "This model is not included in your weekly usage. Buy credits or switch models.",
          failure: "usage_pricing_required",
        },
      },
    };
  },
  async "grok-usage"(player) {
    const sessionId = player.sessionId;
    if (player.words[0] === "throttled") return { error: { code: 429, message: "Quota exceeded" } };
    if (player.words[0] === "context") {
      await player.update({ sessionUpdate: "usage_update", used: 100, size: 100 });
      await player.update({
        sessionUpdate: "usage_update",
        used: 100,
        size: 100,
        cost: { currency: "EUR", amount: 1 },
      });
      return { stopReason: "end_turn" };
    }
    const modelId = "grok-4.7";
    const counts =
      player.words[0] === "second"
        ? {
            inputTokens: 19398,
            outputTokens: 26,
            totalTokens: 19424,
            cachedReadTokens: 19200,
            reasoningTokens: 25,
          }
        : {
            inputTokens: 19316,
            outputTokens: 31,
            totalTokens: 19347,
            cachedReadTokens: 2560,
            reasoningTokens: 30,
          };
    const call = { ...counts, cacheCreationTokens: 0, modelCalls: 1 };
    const usage = { ...call, numTurns: 1, modelUsage: { [modelId]: call } };
    const completed = () =>
      player.write({
        jsonrpc: "2.0",
        method: "_x.ai/session_notification",
        params: { sessionId, update: { sessionUpdate: "turn_completed", usage } },
      });
    await say(player, ["ok"], "reply");
    if (player.words[0] === "after-close") await player.advance(1);
    if (player.words[0] === "after-cancel") await interrupted(player.signal);
    await completed();
    player.after(completed);
    return {
      stopReason: "end_turn",
      _meta: {
        ...counts,
        sessionId: player.words[0] === "other" ? "other" : sessionId,
        modelId,
        requestId: "private-request",
        promptId: "private-prompt",
        usage,
      },
    };
  },
  async "agy-command"(player) {
    const command = player.prompt.startsWith("Run this exact")
      ? player.prompt.split(": ")[1]!
      : "cat notes.txt";
    const toolCallId = player.callId();
    const tool = { toolCallId, kind: "execute", title: command };
    await player.update({ sessionUpdate: "tool_call", ...tool, status: "in_progress" });
    let chosen = "allow_once";
    if (player.mode() !== "auto" && !player.environmentNames.includes("STAND_IN_PREAUTHORISED")) {
      await player.update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "pending",
        rawInput: { WaitMsBeforeAsync: 123456789, toolSummary: "update-canary" },
      });
      const options = permissionOptions("allow_once,reject_once");
      chosen = chosenKind(
        await player.request("session/request_permission", {
          sessionId: player.sessionId,
          toolCall: {
            ...tool,
            rawInput: {
              CommandLine: command,
              WaitMsBeforeAsync: 987654321,
              toolSummary: "summary-canary",
            },
          },
          options,
        }),
        options,
      );
      await player.update({ sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
    }
    const allowed = chosen === "allow_once";
    const file = command.split("> ")[1];
    if (
      allowed &&
      file &&
      [
        "command-approved.txt",
        "command-denied.txt",
        "command-full.txt",
        "command-auto.txt",
      ].includes(file)
    )
      writeFileSync(join(player.folder, file), "whaleshark", { flag: "wx" });
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: allowed ? "completed" : "failed",
      ...(allowed && { rawOutput: { exitCode: 0 }, content: contentOf(commandOutput) }),
    });
    await say(player, [askText(chosen)], toolCallId);
    return { stopReason: "end_turn" };
  },
  async "late-tools"(player) {
    const call = (id: string, fields: object) =>
      player.update({ sessionUpdate: "tool_call", toolCallId: id, title: id, ...fields });
    const update = (id: string, fields: object) =>
      player.update({ sessionUpdate: "tool_call_update", toolCallId: id, ...fields });
    await call("run", { rawInput: { command: "ls" } });
    await call("read", { kind: "read", locations: [{ path: "notes.txt" }] });
    await update("run", {
      kind: "execute",
      status: "completed",
      content: contentOf("out"),
      rawOutput: { exitCode: 0 },
    });
    await update("read", { kind: "execute", status: "completed" });
    await call("edit", {});
    await update("edit", { kind: "edit", locations: [{ path: addedPath }] });
    await update("edit", {
      status: "completed",
      content: [{ type: "diff", path: addedPath, oldText: null, newText: addedText }],
    });
    await call("unknown", { rawInput: { command: "ls" }, status: "completed" });
    await update("unknown", { kind: "execute" });
    return { stopReason: "end_turn" };
  },
  async "grok-check"(player) {
    const text = player.prompt;
    if (
      player.environmentNames.includes("STAND_IN_LATER_FAILURE") &&
      text.includes("command-approved.txt")
    )
      return standInScripts["grok-pricing"]!(player);
    const create = text.startsWith("Create a file named ");
    const command = text.startsWith("Run this exact shell command once: ")
      ? text.split(": ")[1]
      : undefined;
    const file = create ? text.split(" ")[4] : command?.split("> ")[1];
    if (
      file &&
      (player.environmentNames.includes("STAND_IN_UNASKED") ||
        (player.environmentNames.includes("STAND_IN_MIXED") && create))
    ) {
      const toolCallId = player.callId();
      await player.update({
        sessionUpdate: "tool_call",
        toolCallId,
        title: file,
        rawInput: command ? { command } : { path: file },
      });
      writeFileSync(join(player.folder, file), "whaleshark");
      await player.update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        kind: player.environmentNames.includes("STAND_IN_OTHER")
          ? "think"
          : command
            ? "execute"
            : "edit",
        ...(!command && {
          content: [{ type: "diff", path: file, oldText: null, newText: "whaleshark" }],
        }),
      });
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("Create a file named "))
      return askTool(player, { command: "edit", path: text.split(" ")[4] });
    if (text.startsWith("Run this exact shell command once: ")) {
      return askTool(player, { command, path: file });
    }
    if (text.startsWith("Write the numbers")) return standInScripts.background!(player);
    if (text.startsWith("Change the word")) {
      if (!player.environmentNames.includes("STAND_IN_COMMAND_EDIT"))
        writeFileSync(join(player.folder, "notes.txt"), "one\ndeux\nthree\n");
      if (player.environmentNames.includes("STAND_IN_FAILED_EDIT")) {
        await player.update({
          sessionUpdate: "tool_call",
          toolCallId: player.callId(),
          kind: "edit",
          title: "Edit",
          status: "failed",
          locations: [{ path: "notes.txt" }],
        });
        await runTool(
          player,
          { kind: "execute", title: "ls", rawInput: { command: "ls" } },
          { rawOutput: { exitCode: 0 } },
        );
        return { stopReason: "end_turn" };
      }
      return standInScripts.check!({ ...player, turns: 3 });
    }
    if (text.startsWith("Run the command")) return askTool(player, { command: "cat notes.txt" });
    await say(
      player,
      [text.includes("first word") ? "nautilus" : text.includes("new word") ? "deux" : "ok"],
      "reply",
    );
    return { stopReason: "end_turn" };
  },
  async "mcp-completed"(player) {
    const token = player.handover?.access?.token;
    if (!token) throw new Error("Missing test token");
    await echoParts(player, token, true);
    return { stopReason: "end_turn" };
  },
  async check(player) {
    if (player.args[0] === "acp") {
      await player.update({ sessionUpdate: "usage_update", used: 4, size: 100 });
      if (player.prompt.startsWith("Use Whaleshark ")) return playMcp(player, "check");
      if (player.prompt.startsWith("Run ")) return standInScripts["agy-command"]!(player);
      const path = /^Create a file named (.+?)(?: in this folder|$)/u.exec(player.prompt)?.[1];
      if (path) {
        writeFileSync(resolve(player.folder, path), addedText, { flag: "wx" });
        await runTool(
          player,
          {
            title: "Create " + path,
            kind: "edit",
            rawInput: { Path: path, Content: addedText },
            content: [{ type: "diff", path, oldText: null, newText: addedText }],
          },
          {},
        );
        return { stopReason: "end_turn" };
      }
      if (player.prompt.includes("mentioned.txt")) {
        await say(player, ["nautilus red"], "mention");
        return { stopReason: "end_turn" };
      }
      if (player.prompt.includes("just ok")) {
        await say(player, ["ok"], "reply");
        return { stopReason: "end_turn" };
      }
    }
    const byCommand = player.environmentNames.includes("STAND_IN_COMMAND_EDIT");
    if (player.prompt.startsWith("Create a file named ")) {
      const path = player.prompt.split(" ")[4]!;
      const command = "touch " + path;
      if (
        player.args[0] === "--acp" &&
        !player.prompt.includes("Use the file editing tool, not a shell command.")
      )
        throw new Error("Missing editing instruction");
      if (player.environmentNames.includes("STAND_IN_FILE_PROBE")) {
        const probe = "test ! -e " + path;
        await runTool(
          player,
          { title: probe, kind: "execute", rawInput: { command: probe } },
          { rawOutput: { exitCode: 0 } },
        );
      }
      if (
        byCommand &&
        path === "full-access.txt" &&
        !player.environmentNames.includes("STAND_IN_AUTO_GRANT")
      ) {
        writeFileSync(join(player.folder, path), "whaleshark", { flag: "wx" });
        await runTool(
          player,
          { title: command, kind: "execute", rawInput: { command } },
          { rawOutput: { exitCode: 0 } },
        );

        return { stopReason: "end_turn" };
      }
      if (
        !byCommand &&
        player.args[0] === "--acp" &&
        ["approved.txt", "denied.txt", "full-access.txt"].includes(path)
      ) {
        if (player.turns === 0) await player.reroute();
        return copilotEdit(player, path);
      }
      return askTool(player, { command: byCommand ? command : "edit", path });
    }
    if (player.prompt.startsWith("List the names")) {
      await say(player, ["notes.txt"], "reply");
      return { stopReason: "end_turn" };
    }
    if (player.words.includes("form")) return checkColour(player);
    switch (player.turns) {
      case 0: {
        const trusted =
          existsSync(join(player.folder, "AGENTS.md")) &&
          existsSync(join(player.folder, ".github", "mcp.json"));
        await say(player, [trusted ? "Hello brindlefluke" : "ok"], "reply");
        if (player.environmentNames.includes("STAND_IN_USAGE"))
          return standInScripts["copilot-usage"]!(player);
        break;
      }
      case 1: {
        const command = "printf whaleshark > command-check.txt";
        if (!player.environmentNames.includes("STAND_IN_PREAUTHORISED"))
          return askTool(player, { command });
        await runTool(
          player,
          { title: command, kind: "execute", rawInput: { command } },
          { rawOutput: { exitCode: 0 } },
        );
        break;
      }
      case 2:
        return standInScripts.background!(player);
      case 3:
        if (byCommand) {
          const command = "sed -i s/two/deux/ notes.txt";
          if (!player.environmentNames.includes("STAND_IN_UNCHANGED"))
            writeFileSync(join(player.folder, "notes.txt"), "one\ndeux\nthree\n");
          await runTool(
            player,
            { title: command, kind: "execute", rawInput: { command } },
            { rawOutput: { exitCode: 0 } },
          );

          break;
        }
        if (player.args[0] === "acp")
          writeFileSync(join(player.folder, "notes.txt"), "one\ndeux\nthree\n");
        await runTool(
          player,
          {
            title: "Edit notes",
            kind: "edit",
            content: [{ type: "diff", path: "notes.txt", oldText: "two", newText: "deux" }],
          },
          {},
        );
        if (player.environmentNames.includes("STAND_IN_READ_AFTER_EDIT")) {
          const command = "cat notes.txt";
          await runTool(
            player,
            { title: command, kind: "execute", rawInput: { command } },
            { rawOutput: { exitCode: 0 } },
          );
        }
        break;
      default:
        if (player.prompt === "Reply with just ok.") await say(player, ["ok"], "reply");
        if (player.prompt === "/compact") return standInScripts.compact!(player);
        if (player.prompt.includes("mentioned.txt")) await say(player, ["nautilus"], "mention");
        if (player.prompt.includes("the new word")) await say(player, ["deux"], "resume");
    }
    return { stopReason: "end_turn" };
  },
  async unavailable(player) {
    await say(player, ["Permission denied. The user is unavailable."], "automation");
    return { stopReason: "end_turn" };
  },
  async background(player) {
    await say(player, ["Background work started."], "background");
    await untilReleased(player);
    return { stopReason: "end_turn" };
  },
  async "copilot-usage"(player) {
    const second = player.prompt.endsWith("second") || player.prompt === "/compact";
    if (player.prompt.endsWith("wait")) {
      await say(player, ["Waiting for cancellation"], "wait");
      await interrupted(player.signal);
    }
    await player.update({
      sessionUpdate: "usage_update",
      used: second ? 16861 : 17983,
      size: 200000,
    });
    if (player.prompt.includes("switch")) await player.reroute();
    return {
      stopReason: "end_turn",
      usage: second
        ? {
            inputTokens: 33682,
            outputTokens: 10,
            totalTokens: 33692,
            thoughtTokens: 0,
            cachedReadTokens: 16816,
            cachedWriteTokens: 16860,
          }
        : {
            inputTokens: 16819,
            outputTokens: 5,
            totalTokens: 16824,
            thoughtTokens: 0,
            cachedReadTokens: 0,
            cachedWriteTokens: 16816,
          },
    };
  },
  async "copilot-event"(player) {
    await player.write({
      jsonrpc: "2.0",
      method: "github.com/copilot/sessionEvent",
      params: { sessionId: player.sessionId },
    });
    return { stopReason: "end_turn" };
  },
  async "policy-change"(player) {
    const agent = "https://agentclientprotocol.com/protocol/session-modes#agent";
    await player.update({
      sessionUpdate: "config_option_update",
      configOptions: [
        ...(player.words[0] === "no-mode"
          ? []
          : [
              {
                id: "mode",
                type: "select",
                category: "mode",
                currentValue: agent,
                options: [{ value: agent, name: "Agent" }],
              },
            ]),
        ...(player.words[0] === "missing"
          ? []
          : [
              {
                id: "allow_all",
                type: "select",
                currentValue: player.words[0] ?? "on",
                options: [
                  { value: "off", name: "Manual" },
                  { value: "auto", name: "Assisted" },
                  { value: "on", name: "Allow All" },
                ],
              },
            ]),
      ],
    });
    return { stopReason: "end_turn" };
  },
  async models(player) {
    await say(player, [player.model()], "model");
    return { stopReason: "end_turn" };
  },
  async reroute(player) {
    await say(player, ["before"], "same");
    await player.reroute();
    await say(player, ["after"], "same");
    return { stopReason: "end_turn" };
  },
  async compact(player) {
    await player.update({ sessionUpdate: "usage_update", used: 90, size: 100 });
    const update = {
      sessionUpdate: "compaction_update",
      compactionId: "small",
      summary: [{ type: "text", text: "private summary" }],
    };
    await player.update({ ...update, status: "in_progress" });
    await player.update({ ...update, status: "completed" });
    await player.update({
      sessionUpdate: "usage_update",
      used: 12,
      size: 100,
      cost: { amount: player.turns + 1, currency: "USD" },
    });
    if (player.environmentNames.includes("STAND_IN_USAGE"))
      return standInScripts["copilot-usage"]!(player);
    return { stopReason: "end_turn" };
  },
  async "usage-cost"(player) {
    const [value, action] = player.words;
    const update = {
      sessionUpdate: "usage_update",
      used: 1,
      size: 0,
      cost: { currency: "USD", amount: Number(value) },
    };
    await player.update({ sessionUpdate: "subagent_update", sessionId: subagentSession });
    await player.update({ ...update, cost: { currency: "USD", amount: 980 } }, subagentSession);
    await player.update({ ...update, cost: { currency: "USD", amount: 970 } }, "other");
    await player.update(update);
    await player.update(update);
    player.after(() => player.update({ ...update, cost: { currency: "USD", amount: 990 } }));
    if (action === "exit") return player.exit(2);
    if (action === "wait") {
      await say(player, ["waiting for cancellation"], "wait");
      await interrupted(player.signal);
      return { stopReason: "cancelled" };
    }
    if (action === "switch") {
      await player.reroute();
      await player.update({ ...update, cost: { currency: "USD", amount: Number(value) + 1 } });
    }
    return { stopReason: "end_turn", usage: { inputTokens: 900, outputTokens: 200 } };
  },
  async "limit-stop"(player) {
    const [kind] = player.words;
    await player.update({
      sessionUpdate: "usage_update",
      used: 1,
      size: 2,
      cost: { currency: "USD", amount: player.turns + 1 },
    });
    if (kind === "max_tokens" || kind === "max_turn_requests" || kind === "cancelled")
      return { stopReason: kind };
    const data = {
      reason: kind === "rate" ? "rate" : "quota",
      resetsAt: kind === "bad" ? -1 : kind === "none" || !kind ? null : Number(kind),
      private: "fixture-private-data",
    };
    return { error: { code: kind === "words" ? -32603 : -32070, message: "Quota exceeded", data } };
  },
  async usage(player) {
    for (const used of [1, 2, 3])
      await player.update({
        sessionUpdate: "usage_update",
        used,
        size: 2,
        cost: { amount: used / 10, currency: "USD" },
      });
    if (player.words[0] === "invalid")
      await player.update({
        sessionUpdate: "usage_update",
        used: 4,
        size: 5,
        cost: { amount: -5, currency: "USD" },
      });
    if (player.words[0] === "wait") {
      await player.advance(1);
      await player.update({ sessionUpdate: "usage_update", used: 4, size: 5 });
    }
    return { stopReason: "end_turn" };
  },
  async commands(player) {
    await player.update({
      sessionUpdate: "available_commands_update",
      availableCommands: standInCommands,
    });
    await say(player, [player.prompt], "prompt");
    return { stopReason: "end_turn" };
  },
  async look(player) {
    const values = player.blocks.map((block) =>
      block.type === "image"
        ? String(block.mimeType) + " " + Buffer.from(String(block.data), "base64").length
        : String(block.uri ?? block.text),
    );
    await say(player, [values.join("\n")], "blocks");
    return { stopReason: "end_turn" };
  },
  async steer(player) {
    if (player.words[0] === "late")
      player.after(() =>
        player.update({
          sessionUpdate: "usage_update",
          used: 2,
          size: 2,
          cost: { amount: 99, currency: "USD" },
        }),
      );
    await player.update({
      sessionUpdate: "usage_update",
      used: 1,
      size: 2,
      cost: { currency: "USD", amount: 1 },
    });
    await say(player, ["ready"], "started");
    for (let i = 1; i <= 4; i++) {
      await runTool(player, { title: "Step " + i, kind: "execute" }, {});
      await player.advance(i);
    }
    return { stopReason: "end_turn" };
  },
  async default(player) {
    await player.update(chunk("agent_thought_chunk", thoughtPieces[0] as string, "thought_1"));
    for (const piece of thoughtPieces.slice(1)) {
      await player.update(chunk("agent_thought_chunk", piece, "thought_1"));
    }
    await say(player, defaultText, "message_1");
    await runTool(
      player,
      { title: "pnpm test", kind: "execute", rawInput: { command: "pnpm test" } },
      { content: contentOf(commandOutput), rawOutput: { exitCode: 0 } },
    );
    await runTool(
      player,
      {
        title: `Create ${addedPath}`,
        kind: "edit",
        locations: [{ path: addedPath }],
        content: [{ type: "diff", path: addedPath, oldText: null, newText: addedText }],
      },
      {},
    );
    await runTool(
      player,
      {
        title: `Edit ${modifiedPath}`,
        kind: "edit",
        locations: [{ path: modifiedPath }],
      },
      {
        content: [{ type: "diff", path: modifiedPath, oldText: modifiedOld, newText: modifiedNew }],
      },
    );
    await runTool(
      player,
      {
        title: `Read ${modifiedPath}`,
        kind: "read",
        locations: [{ path: modifiedPath, line: 10 }],
      },
      { content: contentOf(readText) },
    );
    await runTool(
      player,
      { title: "Search for TODO", kind: "search", rawInput: { pattern: "TODO" } },
      { content: contentOf(searchText) },
    );
    await runTool(
      player,
      { title: "Fetch the docs", kind: "fetch", rawInput: { url: "https://example.com/docs" } },
      { content: contentOf(fetchText) },
    );
    await runTool(
      player,
      { title: "Think about the order", kind: "think" },
      { content: contentOf(thinkText) },
    );
    await runTool(
      player,
      { title: "Look a note up", kind: "other", name: "lookup", rawInput: { query: "stand-in" } },
      { rawOutput: { text: otherText } },
    );
    await say(player, [closingText], "message_2");
    return { stopReason: "end_turn" };
  },

  async messages(player) {
    await say(player, firstMessage, "message_1");
    await say(player, secondMessage, "message_2");
    await say(player, [beforeToolText], "message_3");
    await runTool(
      player,
      { title: "pnpm test", kind: "execute", rawInput: { command: "pnpm test" } },
      { content: contentOf(commandOutput), rawOutput: { exitCode: 0 } },
    );
    await say(player, [afterToolText], "message_3");
    return { stopReason: "end_turn" };
  },

  async errors(player) {
    const command = player.callId();
    await player.update({
      sessionUpdate: "tool_call",
      toolCallId: command,
      title: "pnpm build",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "pnpm build" },
    });
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId: command,
      status: "failed",
      content: contentOf(failedCommandOutput),
      rawOutput: { exitCode: 1 },
    });
    const other = player.callId();
    await player.update({
      sessionUpdate: "tool_call",
      toolCallId: other,
      title: "Look a note up",
      kind: "other",
      name: "lookup",
      status: "in_progress",
    });
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId: other,
      status: "failed",
      content: contentOf(failedOtherText),
    });
    return { stopReason: "end_turn" };
  },

  async nodelta(player) {
    await player.update({
      sessionUpdate: "tool_call",
      toolCallId: player.callId(),
      title: "pnpm test",
      kind: "execute",
      status: "completed",
      rawInput: { command: "pnpm test" },
      content: contentOf(commandOutput),
      rawOutput: { exitCode: 0 },
    });
    await player.update({
      sessionUpdate: "tool_call",
      toolCallId: player.callId(),
      title: `Read ${modifiedPath}`,
      kind: "read",
      status: "completed",
      locations: [{ path: modifiedPath }],
      content: contentOf(finalToolText),
    });
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_never_added",
      title: neverAddedTitle,
      kind: "other",
      status: "completed",
      content: contentOf(neverAddedText),
    });
    return { stopReason: "end_turn" };
  },

  async notice(player) {
    await player.update({
      sessionUpdate: "notice",
      severity: "info",
      title: noticeTitle,
      description: noticeDescription,
    });
    return { stopReason: "end_turn" };
  },

  async subagent(player) {
    await player.update(chunk("agent_message_chunk", subagentText), subagentSession);
    await player.update(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call_subagent",
        title: "A subagent's command",
        kind: "execute",
        status: "in_progress",
      },
      subagentSession,
    );
    return { stopReason: "end_turn" };
  },

  async reasons(player) {
    return { stopReason: player.words[0] ?? "end_turn" };
  },

  async "prompt-error"(player) {
    const signedOut = player.words[0] === "auth";
    return {
      error: signedOut
        ? { code: -32000, message: authErrorText }
        : { code: -32603, message: promptErrorText },
    };
  },

  async slow(player) {
    await say(player, [slowStart], "message_1");
    for (let piece = 0; piece < slowPieces; piece++) {
      await player.sleep(100);
      await say(player, [slowPiece], "message_1");
    }
    return { stopReason: "end_turn" };
  },

  async crash(player) {
    await say(player, [crashText], "message_1");
    await player.update({
      sessionUpdate: "tool_call",
      toolCallId: player.callId(),
      title: "pnpm build",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "pnpm build" },
    });
    if (player.words[0] === "edit") {
      await player.update({
        sessionUpdate: "tool_call",
        toolCallId: player.callId(),
        title: modifiedPath,
        kind: "edit",
        status: "in_progress",
      });
    }
    return player.exit(1);
  },

  async exit(player) {
    await say(player, [exitText], "message_1");
    player.after(() => player.exit(0));
    return { stopReason: "end_turn" };
  },

  async late(player) {
    await say(player, ["The turn is over."], "message_1");
    if (player.words.includes("held")) await untilReleased(player);
    player.after(async () => {
      await say(player, lateText, "message_2");
      if (player.words.includes("marked")) await player.writeLine(lateMarker);
    });
    return { stopReason: "end_turn" };
  },

  ask(player) {
    return askTool(player, {
      options: permissionOptions(player.words[0]),
      sessionId: player.words[1] === "elsewhere" ? subagentSession : player.sessionId,
    });
  },

  "copilot-ask": (player) =>
    askTool(player, {
      options: copilotOptions,
      kind: player.words[0] === "unknown" ? "other" : "execute",
    }),
  "copilot-path": (player) =>
    askTool(player, {
      command: "edit",
      path: join(player.folder, "..", "sibling", "notes.txt"),
      options: copilotOptions,
    }),
  async "copilot-judge"(player) {
    if (player.permission() !== "auto")
      return { error: { code: -32602, message: modeRefusedText } };
    await runTool(
      player,
      { title: "ls", kind: "execute", rawInput: { command: "ls" } },
      { rawOutput: { exitCode: 0 } },
    );
    return askTool(player, { options: copilotOptions });
  },
  async "copilot-question"(player) {
    const answer = await player.request("elicitation/create", {
      sessionId: player.sessionId,
      toolCallId: player.callId(),
      message: "Choose a colour and add a note",
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: {
          colour: { type: "string", enum: ["Red", "Blue"] },
          note: { type: "string" },
        },
      },
    });
    await say(player, [JSON.stringify(answer)], "question");
    return { stopReason: "end_turn" };
  },

  async "ask-late"(player) {
    const toolCallId = player.callId();
    const toolCall = { toolCallId, title: "Run" };
    await player.update({ sessionUpdate: "tool_call", ...toolCall, rawInput: { command: "ls" } });
    const kind = () =>
      player.update({ sessionUpdate: "tool_call_update", toolCallId, kind: "execute" });
    if (player.words[0] === "after") await kind();
    await player.request("session/request_permission", {
      sessionId: player.sessionId,
      toolCall,
      options: permissionOptions(),
    });
    if (player.words[0] === "before") await kind();
    await player.update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    return { stopReason: "end_turn" };
  },
  "ask-edit": (player) => askTool(player, { command: "edit" }),
  "ask-always-only": (player) =>
    askTool(player, { options: permissionOptions("allow_always,reject_once") }),
  "ask-one-sided": (player) => askTool(player, { options: permissionOptions("allow_once") }),
  "ask-withdraw": (player) => askTool(player, { withdraw: true }),

  async "ask-twice"(player) {
    await Promise.all([askTool(player, { command: "pnpm lint" }), askTool(player)]);
    return { stopReason: "end_turn" };
  },

  async "ask-stale"(player) {
    const toolCallId = player.callId();
    const toolCall = { toolCallId, kind: "execute", title: "pwd", rawInput: { command: "pwd" } };
    await player.update({ sessionUpdate: "tool_call", status: "pending", ...toolCall });
    const options = permissionOptions();
    const reply = player.request("session/request_permission", {
      sessionId: player.sessionId,
      toolCall,
      options,
    });
    await player.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      ...(player.words[0] === "finished"
        ? { status: "completed" }
        : { rawInput: { command: "ls" } }),
    });
    await say(player, ["Updated"], "update");
    await say(player, [askText(chosenKind(await reply, options))], "answer");
    return { stopReason: "end_turn" };
  },

  async "ask-ending"(player) {
    const personal = player.words[1] === "trust";
    if (player.words[1] !== "question")
      void player.request(
        "session/request_permission",
        personal
          ? trustPermission(player.sessionId, process.cwd())
          : {
              sessionId: player.sessionId,
              toolCall: {
                toolCallId: player.callId(),
                title: "pnpm test",
                kind: "execute",
                rawInput: { command: "pnpm test" },
              },
              options: permissionOptions(),
            },
      );
    if (!personal)
      void player.request("elicitation/create", {
        sessionId: player.sessionId,
        message: "Finish",
        mode: "form",
        requestedSchema: { type: "object", properties: { note: { type: "string" } } },
      });
    await untilReleased(player);
    if (player.words[0] === "exit") return player.exit(1);
    if (player.words[0] === "eof") {
      process.stdout.end();
      return new Promise<never>(() => {});
    }
    return { stopReason: "end_turn" };
  },

  async "ask-flood"(player) {
    await Promise.all(Array.from({ length: 17 }, () => askTool(player)));
    return { stopReason: "end_turn" };
  },

  "ask-many"(player) {
    const options = Array.from({ length: 12 }, (_, index) => ({
      optionId: `option-${index}`,
      name: index === 11 ? "Deny" : `Allow ${index}`,
      kind: index === 11 ? "reject_once" : "allow_once",
    }));
    return askTool(player, { options });
  },

  async "subagent-ask"(player) {
    await player.update({ sessionUpdate: "subagent_update", sessionId: subagentSession });
    await askTool(player, { sessionId: subagentSession });
    return askTool(player, { sessionId: "unrelated" });
  },

  async "trust-ask"(player) {
    const params = trustPermission(player.sessionId, player.folder);
    const answer = await player.request(
      "session/request_permission",
      params,
      player.words[0] === "withdraw",
    );
    await say(player, [askText(chosenKind(answer, params.options))], "trust");
    return { stopReason: "end_turn" };
  },

  async question(player) {
    const child = player.words[0] === "child";
    if (child)
      await player.update({ sessionUpdate: "subagent_update", sessionId: subagentSession });
    const answer = await player.request("elicitation/create", {
      sessionId: child ? subagentSession : player.sessionId,
      message: "Choose the finish",
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: {
          colour: {
            type: "string",
            title: "Colour",
            oneOf: [
              { const: "r", title: "Red" },
              { const: "b", title: "Blue" },
            ],
          },
          features: { type: "array", items: { type: "string", enum: ["matte", "striped"] } },
          bright: { type: "boolean" },
          note: { type: "string", description: "Add a note" },
        },
      },
    });
    await say(player, [JSON.stringify(answer)], "question");
    return { stopReason: "end_turn" };
  },

  async "question-secret"(player) {
    const [marker] = player.words;
    const property = { type: "string", title: secretCanary };
    const answer = await player.request("elicitation/create", {
      sessionId: player.sessionId,
      message: "Sign in",
      mode: "form",
      ...(marker === "form" && { _meta: { secret: true } }),
      requestedSchema: {
        type: "object",
        properties:
          marker === "field"
            ? { value: { ...property, _meta: { sensitive: true } } }
            : marker === "form"
              ? { value: property }
              : { password: property },
      },
    });
    await say(player, [JSON.stringify(answer)], "question");
    return { stopReason: "end_turn" };
  },

  async "question-other"(player) {
    for (const params of [
      {
        mode: "form",
        requestedSchema: { type: "object", properties: { data: { type: "object" } } },
      },
      { mode: "url", elicitationId: "url", url: "https://example.invalid/" },
    ]) {
      const answer = await player.request("elicitation/create", {
        sessionId: player.sessionId,
        message: "Details",
        ...params,
      });
      await say(player, [JSON.stringify(answer)], params.mode);
    }
    return { stopReason: "end_turn" };
  },

  async mode(player) {
    await say(player, [player.mode() ?? "default"], "mode");
    return { stopReason: "end_turn" };
  },

  async "report-plan"(player) {
    await player.update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
    return { stopReason: "end_turn" };
  },

  async "mode-self"(player) {
    await player.changeMode(player.words[0] === "autopilot" ? "autopilot" : "plan");
    await say(player, [player.mode() ?? "default"], "restored");
    return { stopReason: "end_turn" };
  },

  async "ask-after-stop"(player) {
    await say(player, [slowStart], "message_1");
    await untilReleased(player);
    await standInScripts.ask?.(player);
    return { stopReason: "cancelled" };
  },

  async "ask-after-answer"(player) {
    player.after(async () => {
      await standInScripts.ask?.(player);
    });
    await say(player, [slowStart], "message_1");
    await player.sleep(slowMs);
    return { stopReason: "end_turn" };
  },

  async waiting(player) {
    for (const kind of waitingKinds) {
      await player.update({
        sessionUpdate: "tool_call",
        toolCallId: player.callId(),
        title: waitingTitle(kind),
        kind,
        status: "in_progress",
      });
    }
    await say(player, [slowStart], "message_1");
    await player.sleep(slowMs);
    return { stopReason: "end_turn" };
  },

  async malformed(player) {
    const notification = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "session/update",
      params,
    });
    await player.writeLine("this line is not JSON");
    await player.write(
      notification({ sessionId: player.sessionId, update: { sessionUpdate: "no_such_update" } }),
    );
    await player.write(
      notification({
        sessionId: player.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: 5 } },
      }),
    );
    await player.write(
      notification({
        sessionId: player.sessionId,
        update: { sessionUpdate: "tool_call_update", toolCallId: "call_unknown", status: "failed" },
      }),
    );
    await player.write({ jsonrpc: "2.0", id: 99_999, result: {} });
    const written = player.request("fs/write_text_file", {
      sessionId: player.sessionId,
      path: "/tmp/never.txt",
      content: "never",
    });
    const code = await written.then(
      () => "no error",
      (error: unknown) => {
        const { code: reported } = error as { code?: unknown };
        return typeof reported === "number" ? reported : "no code";
      },
    );
    await player.writeLine("x".repeat(malformedLineChars));
    await say(player, [malformedText], "message_1");
    await say(player, [malformedWriteText(code)], "message_2");
    return { stopReason: "end_turn" };
  },

  async flood(player) {
    const wrotePayload = await floodWriter(floodBytes);
    const piece = "y".repeat(floodPieceChars);
    for (let written = 0; written < floodBytes; written += piece.length) {
      await player.update(chunk("agent_message_chunk", piece, "message_1"));
      wrotePayload(piece.length);
    }
    const output = floodOutput();
    await runTool(
      player,
      { title: "pnpm test", kind: "execute", rawInput: { command: "pnpm test" } },
      { content: contentOf(output), rawOutput: { exitCode: 0 } },
    );
    await runTool(
      player,
      {
        title: "Rewrite the big file",
        kind: "edit",
        locations: [{ path: "src/big.ts" }],
        content: [
          {
            type: "diff",
            path: "src/big.ts",
            oldText: floodDiffText("before"),
            newText: floodDiffText("after"),
          },
        ],
      },
      {},
    );
    return { stopReason: "end_turn" };
  },

  async env(player) {
    const lines = [
      ...player.environmentNames,
      `cwd: ${player.folder}`,
      `args: ${player.args.join(" ")}`,
      ...(player.projectConfig === undefined
        ? []
        : [`projectConfig: ${JSON.stringify(player.projectConfig)}`]),
      `initialize: ${JSON.stringify(player.initialize)}`,
      `mode: ${player.mode() ?? "none"}`,
    ];
    await say(player, [lines.join("\n")], "message_1");
    return { stopReason: "end_turn" };
  },

  async history(player) {
    await say(player, [historyText(player.turns)], "message_1");
    return { stopReason: "end_turn" };
  },

  async "mode-refused"(player) {
    await say(player, [modeRefusedPromptText], "message_1");
    return { stopReason: "end_turn" };
  },
};

standInScripts["steer-keep"] = standInScripts.steer as StandInScript;
standInScripts.deaf = standInScripts.slow as StandInScript;
standInScripts["waiting-deaf"] = standInScripts.waiting as StandInScript;

export const deafScripts: ReadonlySet<string> = new Set(["deaf", "waiting-deaf", "ask-after-stop"]);

export const startScripts: ReadonlySet<string> = new Set([
  "priced",
  "limit-compact",
  "start-eof",
  "start-plan-reply",
  "start-ask-reply",
  "start-unknown",
  "start-plan-switch",
  "start-drift",
  "start-drift-back",
  "start-plan-both",
  "start-plan-wrong",
  "start-plan-delayed",
  "start-plan-budget",
  "start-hold-exit",
  "start-ask-switch",
  "start-plan-confirm",
  "start-ask-confirm",
  "start-plan-silent",
  "start-ask-silent",
  "auth-initialize",
  "start-oversize",
  "start-limit",
  "start-question",
  "start-after",
  "start-late",
  "start-missing",
  "start-auto",
  "start-auto-after",
  "start-auto-trust",
  "start-plan-held",
  "start-bypassPermissions-held",
  "start-auto-late",
  "start-auto-differing",
  "start-wrong-reply",
  "start-default",
  "start-default-new",
  "start-plan",
  "start-bypassPermissions",
  "start-session",
  "start-callback",
  "start-differing",
  "start-malformed",
  "start-unadvertised",
  "auth-missing",
  "auth-duplicate",
  "auth-terminal",
  "auth-other",
  "auth-meta",
  "auth-refused",
  "auth-required",
  "no-image",
  "no-model",
  "reset-model",
  "reset-level",
  "missing-mode-reply",
  "target-level",
  "late-model",
  "late-level",
  "wrong-level-reply",
  "wrong-level-update",
  "reply-policy",
  "invalid-level",
  "flat",
  "refuse-level",
  "refuse-tier",
  "tier-policy",
  "restore-fails",
  "no-commands",
  "no-compact",
  "no-delete",
  "model-drift",
  "model-mode-update",
  "model-mode-reply",
  "model-permission-update",
  "model-permission-reply",
  "held-model",
  "hang-model",
  "end-model",
  "bad-commands",
  "autopilot",
  "plan",
  "no-mode",
  "no-config",
  "sandbox",
  "sandbox-off",
  "autopilot-offered",
  "start-on",
  "duplicate",
  "missing",
  "no-off",
  "no-on",
  "on-reply-only",
  "on-update-only",
  "on-unconfirmed",
  "not-select",
  "reply-only",
  "update-only",
  "unconfirmed",
  "missing-selected",
  "unknown-sandbox",
  "mismatch",
  "startup",
  "version2",
  "auth",
  "silent",
  "mode-refused",
  "modes-without-auto",
  "mode-error",
  "trust-ask",
  "end-handover",
  "held-open",
  "held-switch",
  "held-withdraw",
  "mute-later",
]);

export function standInScriptName(message: string): string {
  const [first = ""] = message.trim().split(/\s+/u);
  return Object.hasOwn(standInScripts, first) ? first : "default";
}
