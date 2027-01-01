import { floodWriter } from "./test-load.ts";
import { createHash } from "node:crypto";
import { maxItemBytes } from "@whaleshark/protocol/timeline-limits";
import type { FakeTools } from "./fake-tool-scripts.ts";

export interface StandInStart {
  mode: string;
  settingSources: readonly string[];
  allowDangerouslySkipPermissions: boolean;
  permissionPromptTool: string | undefined;
  permissionPrompts: string | undefined;
  askWhenAutoModeCannotCheck: boolean;
  capabilities: readonly string[];
}

export interface StandInMessage {
  text: string;
  content: unknown;
  uuid: string | undefined;
}

export interface StandInPrompt {
  tool: string;
  input: Record<string, unknown>;
  toolUseId: string;
  mcpServer?: { name: string; source: string };
  suggestions?: unknown[];
  agentId?: string;
  autoModeUnchecked?: boolean;
  title?: string;
  description?: string;
  decisionReason?: string;
}

export type StandInResponse =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] }
  | { behavior: "deny"; message: string };

export interface StandInTask {
  type: "local_bash" | "local_agent";
  description: string;
  /** The tool call that started it. */
  tool: string;
  /** How long it runs. */
  ms: number;
  /** It goes on when the host stops it. */
  keeps?: boolean;
}

export interface StandInAsked {
  id: string;
  /** Settles with the host's answer, and rejects as `sleep` does when the turn is interrupted. */
  answer: Promise<StandInResponse>;
}

export interface StandInPlayer {
  /** Writes one stream message, as one JSON line. */
  write(message: unknown): Promise<void>;
  writeLine(line: string): Promise<void>;
  /** It throws when the turn is interrupted, unless the script ignores interrupts. */
  sleep(ms: number): Promise<void>;
  /** Ends the program with an exit code, once what was written is out. */
  exit(code: number): Promise<never>;
  /** An id no other of the program has, such as `msg_3` for the prefix `msg`. */
  next(prefix: string): string;
  /** A UUID no other of the program has. */
  uuid(): string;
  /** Every message the conversation knows, the running one last. */
  told(): readonly string[];
  /** Waits for the test to remove the named file from `.git`, by default `hold`. */
  released(gate?: string): Promise<void>;
  /** Writes a file itself, as a tool of a real agent does. */
  saveFile(path: string, text: string): void;
  readonly version: string;
  readonly folder: string;
  readonly conversation: string;
  readonly resumed: string | undefined;
  readonly environmentNames: readonly string[];
  readonly started: StandInStart;
  readonly mcpServers: readonly { name: string; source: string; status: string }[];
  tools(): Promise<FakeTools>;
  readonly signal: AbortSignal;
  mode(): string;
  /** Writes a prompt to the host. The prompt is cancelled when the turn is interrupted. */
  ask(prompt: StandInPrompt): Promise<StandInAsked>;
  /** As `ask`, for something in the background, which a turn's end does not cancel. */
  askLater(prompt: StandInPrompt): Promise<StandInAsked>;
  /** What ends while no turn runs makes the program begin one by itself. */
  runInBackground(id: string, task: StandInTask): Promise<void>;
  cancel(id: string): Promise<void>;
  prompts(): readonly { tool: string; state: string }[];
  consumed(): readonly string[];
  takeSteers(): readonly StandInMessage[];
  startSteeredTurn(): readonly StandInMessage[];
  readonly stamped: Set<string>;
  /** Throws as `sleep` does. */
  waitForSteer(): Promise<void>;
  waitForTaskStop(): Promise<void>;
  readonly content: unknown;
  model(): string;
  effort(): string | undefined;
  ultracode(): boolean;
  fastMode(): boolean;
  /** Whether the host asked for prompt suggestions in its `initialize` request. */
  promptSuggestions(): boolean;
  contextTokens(): number;
  /** Claude Code 2.1.345 starts a `/compact` before it writes that run's `init`. */
  readonly compactsAfterInit: boolean;
  compacted(tokens: number): void;
}

export type StandInScript = (player: StandInPlayer) => Promise<void>;

export const standInModel = "claude-stand-in";
const usage = { input_tokens: 1, output_tokens: 1 };

export const defaultThinking = [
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

export const failedText = "I started on it, but something went wrong.";
export const failureError = "The stand-in failed on purpose";
export const loginText = "Not logged in · Please run /login";
export const unstartedError = "The turn ended before it started";
export const startupError =
  "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons";
export const crashText = "Starting the build";
export const exitText = "Done for now.";
export const subagentIntroText = "I will ask a subagent to look around.";
export const subagentReportText = "The subagent found nothing odd.";
export const subagentClosingText = "The subagent finished.";
export const subagentSecretText = "Text only the subagent should say.";
export const malformedText = "Only this message is valid.";
export const backgroundStartedText = "It runs in the background.";
export const backgroundEndedText = "The command in the background ended.";
export const askAllowedText = "The command ran.";
export const askDeniedText = "The command did not run.";
export const askEditText = "The edits are done.";
export const askMcpText = "The note lookup is done.";
export const askReadPaths = ["/etc/hosts", "/etc/hostname", "notes.md"];
export const askTwiceText = "Both commands are done.";
export const askSessionText = "The session command is done.";
export const askAbandonedText = "The turn ended with a prompt still open.";
export const withdrawText = "The question went away.";
export const subagentAskText = "The subagent asked and finished.";
export const checkRefusedText = "The auto mode classifier refused this action.";
export const checkRefusedClosingText = "I stopped, because the push was refused.";
export const autoRefusedText = "Auto mode could not check this action, and nobody was asked.";
export const withdrawnResultText = "The permission request was cancelled.";
export const modeRefusedText = "This turn runs in a mode nobody chose.";
export const modeErrorText = "Claude Code cannot change its permission mode now.";
export const modeErrorClosingText = "Every mode switch from now on is answered with an error.";
export const mcpTitle = "Claude wants to use lookup from notes";
export const mcpDescription = "Looks a note up";
export const mcpReason = "The notes server asks every time";
export const askToolInput = { command: "echo ok", description: "Print ok" };
export const mcpInput = { query: "stand-in", filters: { limit: 3, tags: ["a", "b"] } };
export const sessionSuggestions = [
  {
    type: "addRules",
    rules: [{ toolName: "Bash", ruleContent: "echo:*" }],
    behavior: "allow",
    destination: "localSettings",
  },
  {
    type: "addRules",
    rules: [{ toolName: "Bash", ruleContent: "ls:*" }],
    behavior: "allow",
    destination: "session",
  },
];
export const questions = [
  {
    question: "Which colour?",
    header: "Colour",
    multiSelect: false,
    options: [
      { label: "Red", description: "A warm colour", preview: "<b>red</b>" },
      { label: "Blue", description: "" },
    ],
  },
  {
    question: "Which sizes?",
    header: "Size",
    multiSelect: true,
    options: [
      { label: "Small", description: "Fits in a pocket" },
      { label: "Large", description: "Fits in a bag" },
      { label: "Huge", description: "Fits in a van" },
    ],
  },
];

/** The text `slow` and `deaf` start with, and the piece they add every 100 ms. */
export const slowStart = "Working";
export const slowPiece = " and working";
export const slowPieces = 600;

export const floodBytes = 64 * 1024 * 1024;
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

export const bashStdout = "✓ 10 tests passed\n";
export const bashStderr = "warning: one test was slow\n";

export const grepContent =
  "src/a.ts:3:// TODO one\nsrc/a.ts:9:// TODO two\nsrc/b.ts:8:// TODO three";
export const globFiles = ["src/a.ts", "src/b.ts", "src/names.ts"];
export const webFetchText = "Example Domain. This domain is for use in examples.";
export const webSearchText = 'Links: "Whaleshark" (https://example.com/whaleshark)';
export const editPatchLines = [
  " export function names(listing) {",
  "-  return listing;",
  "+  return listing.map(trim);",
  " }",
];
export const mcpText = "Found one note about the stand-in.";
export const todoText = "Todos have been modified successfully.";

export const startFoldersFile = ".claude-stand-in-starts";

export const cancelQueuedCapabilities = ["interrupt_receipt_v1", "interrupt_cancel_queued_v1"];
export const plainCapabilities = ["interrupt_receipt_v1"];

export const standInModels = [
  {
    value: "default",
    resolvedModel: "stand-in-large-1[1m]",
    displayName: "Default (recommended)",
    description: "The stand-in's own choice",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    value: "stand-in-large",
    resolvedModel: "stand-in-large-1",
    displayName: "Stand-in large",
    description: "The stand-in's largest model",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    value: "stand-in-small",
    resolvedModel: "stand-in-small-1",
    displayName: "Stand-in small",
    description: "",
    supportsEffort: false,
  },
  {
    value: "stand-in-refused",
    resolvedModel: "stand-in-refused-1",
    displayName: "Stand-in refused",
    description: "A model the stand-in will not switch to",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "ultra"],
  },
];
/** What the person saved, for a stand-in that states its settings. */
export const savedModel = "stand-in-refused";
export const savedEfforts: Readonly<Record<string, { effortLevel: string }>> = {
  "stand-in-refused-1": { effortLevel: "low" },
  "stand-in-small-1": { effortLevel: "max" },
};
/** A saved model that can be switched to, and a level for the models without their own. */
export const generalSettings = { model: "stand-in-small-1", effortLevel: "medium" };
export const refusedModel = "stand-in-refused";
export const refusedModelText = "The model stand-in-refused is not available to this account.";

export const standInCommands = [
  {
    name: "compact",
    description: "Clear the conversation but keep a summary in context",
    argumentHint: "<optional instructions>",
  },
  { name: "review", description: "Review a pull request", argumentHint: "" },
  { name: "statusline", description: "Set up the status line", argumentHint: "" },
];
export const terminalCommandNames = ["statusline"];
export const changedCommands = [
  ...standInCommands,
  { name: "deploy", description: "", argumentHint: "<target>" },
];
export const localOutputText = "Deployed to the stand-in's own target.";

export const contextTokensBeforeCompaction = 50_000;
export const contextTokensAfterCompaction = 8_000;
export const contextWindow = 200_000;
export const compactErrorText = "The stand-in could not summarise the conversation.";
export const compactedText = "Compacted.";
export const autoCompactText = ["Reading a long file.", "The file is read."];

export const steerStepCommand = (step: number) => `sleep 1 # step ${step}`;
export const steerSteps = 4;
export const steerReply = (text: string) => `Taking in: ${text}`;
export const steerClosingText = "The four commands are done.";
export const steerLateText = "Done before the message came.";

interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  text: string;
  structured?: unknown;
  isError?: boolean;
}

const bashCall: ToolCall = {
  name: "Bash",
  input: { command: "pnpm test", description: "Run the tests" },
  text: `${bashStdout}${bashStderr}`,
  structured: { stdout: bashStdout, stderr: bashStderr, interrupted: false },
};

const toolCalls: ToolCall[] = [
  {
    name: "Read",
    input: { file_path: "src/names.ts", offset: 10, limit: 33 },
    text: "10\texport function names() {}",
    structured: {
      type: "text",
      file: {
        filePath: "src/names.ts",
        content: "export function names() {}",
        numLines: 33,
        startLine: 10,
        totalLines: 120,
      },
    },
  },
  {
    name: "Grep",
    input: { pattern: "TODO", path: "src", output_mode: "content" },
    text: grepContent,
    structured: {
      mode: "content",
      numFiles: 2,
      filenames: ["src/a.ts", "src/b.ts"],
      content: grepContent,
      numLines: 3,
      numMatches: 3,
    },
  },
  {
    name: "Glob",
    input: { pattern: "src/**/*.ts" },
    text: globFiles.join("\n"),
    structured: { durationMs: 5, numFiles: 3, filenames: globFiles, truncated: false },
  },
  {
    name: "WebFetch",
    input: { url: "https://example.com/docs", prompt: "Summarise the page" },
    text: webFetchText,
    structured: {
      bytes: 1256,
      code: 200,
      codeText: "OK",
      result: webFetchText,
      durationMs: 40,
      url: "https://example.com/docs",
    },
  },
  {
    name: "WebSearch",
    input: { query: "whaleshark" },
    text: webSearchText,
    structured: {
      query: "whaleshark",
      results: [webSearchText],
      durationSeconds: 0.5,
    },
  },
  {
    name: "Edit",
    input: {
      file_path: "src/names.ts",
      old_string: "return listing;",
      new_string: "return listing.map(trim);",
    },
    text: "The file src/names.ts has been updated.",
    structured: {
      filePath: "src/names.ts",
      oldString: "return listing;",
      newString: "return listing.map(trim);",
      originalFile: null,
      structuredPatch: [
        { oldStart: 3, oldLines: 3, newStart: 3, newLines: 3, lines: editPatchLines },
      ],
      userModified: false,
      replaceAll: false,
    },
  },
  {
    name: "Write",
    input: { file_path: "src/new.ts", content: "export const created = true;\n" },
    text: "File created successfully at: src/new.ts",
    structured: {
      type: "create",
      filePath: "src/new.ts",
      content: "export const created = true;\n",
      structuredPatch: [],
      originalFile: null,
    },
  },
  {
    name: "mcp__notes__lookup",
    input: { query: "stand-in" },
    text: mcpText,
    structured: [{ type: "text", text: mcpText }],
  },
  {
    name: "TodoWrite",
    input: { todos: [{ content: "Read", status: "completed", activeForm: "Reading" }] },
    text: todoText,
    structured: {
      oldTodos: [],
      newTodos: [{ content: "Read", status: "completed", activeForm: "Reading" }],
    },
  },
];

function envelope(player: StandInPlayer) {
  return { uuid: player.uuid(), session_id: player.conversation };
}

function echo(player: StandInPlayer) {
  const consumed = player.consumed();
  if (consumed.length === 0) return {};
  return { user_message_uuid: consumed.at(-1), user_message_uuids: [...consumed] };
}

/** Claude Code stamps only a turn's first main-thread message of each of these types. */
function firstEcho(
  player: StandInPlayer,
  type: "stream_event" | "assistant",
  parent: string | null = null,
) {
  if (parent !== null || player.stamped.has(type)) return {};
  player.stamped.add(type);
  return echo(player);
}

function subagentEnvelope(player: StandInPlayer, parent: string | null) {
  return { parent_tool_use_id: parent, ...envelope(player) };
}

export const modeRefusingScripts: ReadonlySet<string> = new Set(["mode-refused"]);

export const modeErroringScripts: ReadonlySet<string> = new Set(["mode-error"]);

/** The `system` `init` message that starts every turn. */
export function init(player: StandInPlayer, script = "default") {
  return {
    type: "system",
    subtype: "init",
    apiKeySource: "none",
    claude_code_version: player.version,
    cwd: player.folder,
    tools: ["Bash", "Read", "Edit", "Write", "Grep", "Glob", "WebFetch", "WebSearch", "TodoWrite"],
    mcp_servers: player.mcpServers,
    model: standInModel,
    permissionMode: modeRefusingScripts.has(script) ? "default" : player.mode(),
    slash_commands: standInCommands.map((command) => command.name),
    terminal_slash_commands: terminalCommandNames,
    capabilities: player.started.capabilities,
    output_style: "default",
    skills: [],
    plugins: [],
    ...envelope(player),
    ...echo(player),
  };
}

interface AssistantOptions {
  partial: boolean;
  parent?: string | null;
  model?: string;
  error?: string;
}

/** Claude Code 2.1.345 sends a text block's complete message before the block's stop. */
class Assistant {
  readonly id: string;
  #player: StandInPlayer;
  #options: AssistantOptions;
  #requested = false;
  #started = false;
  #index = 0;

  constructor(player: StandInPlayer, options: AssistantOptions) {
    this.#player = player;
    this.#options = options;
    this.id = player.next("msg");
  }

  async #request(): Promise<void> {
    if (this.#requested) return;
    this.#requested = true;
    if ((this.#options.parent ?? null) !== null) return;
    await this.#player.write({
      type: "system",
      subtype: "status",
      status: "requesting",
      ...envelope(this.#player),
      ...echo(this.#player),
    });
  }

  async #stream(event: Record<string, unknown>): Promise<void> {
    await this.#request();
    if (!this.#options.partial) return;
    if (!this.#started) {
      this.#started = true;
      await this.#event(
        {
          type: "message_start",
          message: {
            id: this.id,
            type: "message",
            role: "assistant",
            model: this.#model(),
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage,
          },
        },
        firstEcho(this.#player, "stream_event", this.#options.parent),
      );
    }
    await this.#event(event);
  }

  #model(): string {
    return this.#options.model ?? standInModel;
  }

  #event(event: Record<string, unknown>, echoed = {}): Promise<void> {
    return this.#player.write({
      type: "stream_event",
      event,
      ...subagentEnvelope(this.#player, this.#options.parent ?? null),
      ...echoed,
    });
  }

  async #complete(block: Record<string, unknown>): Promise<void> {
    await this.#request();
    await this.#player.write({
      type: "assistant",
      message: {
        id: this.id,
        type: "message",
        role: "assistant",
        model: this.#model(),
        content: [block],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
      ...(this.#options.error === undefined ? {} : { error: this.#options.error }),
      ...subagentEnvelope(this.#player, this.#options.parent ?? null),
      ...firstEcho(this.#player, "assistant", this.#options.parent),
    });
  }

  async beginText(): Promise<number> {
    const index = this.#index++;
    await this.#stream({
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    });
    return index;
  }

  async textDelta(index: number, text: string): Promise<void> {
    await this.#stream({
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text },
    });
  }

  async endText(index: number): Promise<void> {
    await this.#stream({ type: "content_block_stop", index });
  }

  async text(pieces: readonly string[], final = true): Promise<void> {
    const index = await this.beginText();
    for (const piece of pieces) await this.textDelta(index, piece);
    if (final) await this.complete(pieces.join(""));
    await this.endText(index);
  }

  complete(text: string): Promise<void> {
    return this.#complete({ type: "text", text });
  }

  async thinking(pieces: readonly string[]): Promise<void> {
    const index = this.#index++;
    await this.#stream({
      type: "content_block_start",
      index,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
    for (const piece of pieces) {
      await this.#stream({
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: piece },
      });
    }
    await this.#stream({
      type: "content_block_delta",
      index,
      delta: { type: "signature_delta", signature: "stand-in-signature" },
    });
    await this.#complete({
      type: "thinking",
      thinking: pieces.join(""),
      signature: "stand-in-signature",
    });
    await this.#stream({ type: "content_block_stop", index });
  }

  async startTool(
    name: string,
    input: Record<string, unknown>,
    id = this.#player.next("toolu"),
  ): Promise<number> {
    const index = this.#index++;
    await this.#stream({
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name, input: {} },
    });
    await this.#stream({
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    });
    return index;
  }

  async tool(
    name: string,
    input: Record<string, unknown>,
    id = this.#player.next("toolu"),
  ): Promise<string> {
    const index = await this.startTool(name, input, id);
    await this.#complete({ type: "tool_use", id, name, input });
    await this.#stream({ type: "content_block_stop", index });
    return id;
  }

  block(block: Record<string, unknown>): Promise<void> {
    return this.#complete(block);
  }

  async end(): Promise<void> {
    if (!this.#started) return;
    await this.#event({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    await this.#event({ type: "message_stop" });
  }
}

async function toolResult(
  player: StandInPlayer,
  id: string,
  call: Pick<ToolCall, "text" | "structured" | "isError">,
  parent: string | null = null,
): Promise<void> {
  await player.write({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: call.text,
          ...(call.isError === undefined ? {} : { is_error: call.isError }),
        },
      ],
    },
    ...(call.structured === undefined ? {} : { tool_use_result: call.structured }),
    ...subagentEnvelope(player, parent),
  });
}

async function runTool(
  player: StandInPlayer,
  options: AssistantOptions,
  call: ToolCall,
  within?: Assistant,
): Promise<string> {
  const message = within ?? new Assistant(player, options);
  const id = await message.tool(call.name, call.input);
  await message.end();
  await toolResult(player, id, call, options.parent ?? null);
  return id;
}

async function success(
  player: StandInPlayer,
  text: string,
  isError = false,
  totals = { total_cost_usd: 0, modelUsage: {} },
): Promise<void> {
  await player.write({
    type: "result",
    subtype: "success",
    is_error: isError,
    result: text,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: "end_turn",
    ...totals,
    usage,
    permission_denials: [],
    ...envelope(player),
    ...echo(player),
  });
}

async function failure(
  player: StandInPlayer,
  errors: string[],
  startupFailureReason?: string,
): Promise<void> {
  await player.write({
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage,
    modelUsage: {},
    permission_denials: [],
    ...(startupFailureReason === undefined ? {} : { startup_failure_reason: startupFailureReason }),
    ...envelope(player),
    ...echo(player),
  });
}

/** What Claude Code writes when its turn was interrupted. */
export function interruptedResult(player: StandInPlayer): Promise<void> {
  return failure(player, ["The turn was interrupted"]);
}

async function playDefault(player: StandInPlayer, partial: boolean): Promise<void> {
  const first = new Assistant(player, { partial });
  await first.thinking(defaultThinking);
  await first.text(defaultText);
  await runTool(player, { partial }, bashCall, first);
  for (const call of toolCalls) await runTool(player, { partial }, call);
  const last = new Assistant(player, { partial });
  await last.text([closingText]);
  await last.end();
  await success(player, closingText);
}

async function playSlow(player: StandInPlayer): Promise<void> {
  const message = new Assistant(player, { partial: true });
  const index = await message.beginText();
  await message.textDelta(index, slowStart);
  let text = slowStart;
  try {
    for (let piece = 0; piece < slowPieces; piece++) {
      await player.sleep(100);
      await message.textDelta(index, slowPiece);
      text += slowPiece;
    }
  } catch (error) {
    await message.complete(text);
    await message.endText(index);
    await message.end();
    throw error;
  }
  await message.complete(text);
  await message.endText(index);
  await message.end();
  await success(player, text);
}

type Free = readonly string[];

const bypass: Free = ["bypassPermissions"];
const editsFree: Free = ["bypassPermissions", "acceptEdits"];

type Outcome = { kind: "ran" } | { kind: "refused" } | { kind: "asked"; answer: StandInResponse };

async function settleCall(
  player: StandInPlayer,
  id: string,
  call: ToolCall,
  free: Free,
  prompt: Partial<StandInPrompt> = {},
  parent: string | null = null,
): Promise<Outcome> {
  const mode = player.mode();
  if (free.includes(mode)) {
    await toolResult(player, id, call, parent);
    return { kind: "ran" };
  }
  if (mode === "auto" && !player.started.askWhenAutoModeCannotCheck) {
    await player.write({
      type: "system",
      subtype: "permission_denied",
      tool_name: call.name,
      tool_use_id: id,
      message: autoRefusedText,
      ...envelope(player),
    });
    await toolResult(player, id, { text: autoRefusedText, isError: true }, parent);
    return { kind: "refused" };
  }
  const { answer } = await asked(player, id, call, mode === "auto", prompt);
  const response = await answer;
  if (response.behavior === "allow") await toolResult(player, id, call, parent);
  else await toolResult(player, id, { text: response.message, isError: true }, parent);
  return { kind: "asked", answer: response };
}

async function asked(
  player: StandInPlayer,
  id: string,
  call: ToolCall,
  unchecked: boolean,
  prompt: Partial<StandInPrompt>,
): Promise<StandInAsked> {
  return player.ask({
    tool: call.name,
    input: call.input,
    toolUseId: id,
    ...(unchecked ? { autoModeUnchecked: true } : {}),
    ...prompt,
  });
}

async function closeWith(player: StandInPlayer, text: string): Promise<void> {
  const last = new Assistant(player, { partial: true });
  await last.text([text]);
  await last.end();
  await success(player, text);
}

async function playWrite(player: StandInPlayer, tool: "Write" | "Bash"): Promise<void> {
  const [, name = "", ...words] = (player.told().at(-1) ?? "").trim().split(" ");
  const content = words.join(" ") + "\n";
  const path = `${player.folder}/${name}`;
  await player.released();
  const message = new Assistant(player, { partial: true });
  const id = await message.tool(
    tool,
    tool === "Write" ? { file_path: path, content } : { command: `printf ${name}` },
  );
  await message.end();
  player.saveFile(path, content);
  await toolResult(player, id, { text: "Done", structured: {} });
  await player.released("finish");
  await closeWith(player, `Wrote ${name}`);
}

async function playToolInput(player: StandInPlayer): Promise<void> {
  const message = new Assistant(player, { partial: true });
  await message.startTool(askCall.name, askCall.input);
  await player.waitForSteer();
}

async function playOneCall(
  player: StandInPlayer,
  call: ToolCall,
  free: Free,
  closing: (outcome: Outcome) => string,
  prompt: Partial<StandInPrompt> = {},
): Promise<void> {
  const message = new Assistant(player, { partial: true });
  const id = await message.tool(call.name, call.input);
  await message.end();
  await closeWith(player, closing(await settleCall(player, id, call, free, prompt)));
}

const askCall: ToolCall = {
  name: "Bash",
  input: askToolInput,
  text: "ok\n",
  structured: { stdout: "ok\n", stderr: "", interrupted: false },
};

const allowed = (outcome: Outcome): boolean =>
  outcome.kind === "ran" || (outcome.kind === "asked" && outcome.answer.behavior === "allow");

const askEditCalls = toolCalls.filter((call) => call.name === "Edit" || call.name === "Write");
const mcpCall: ToolCall = {
  ...(toolCalls.find((call) => call.name === "mcp__notes__lookup") as ToolCall),
  input: mcpInput,
};

const questionCall: ToolCall = {
  name: "AskUserQuestion",
  input: { questions },
  text: "The user answered your questions.",
};

async function callWhaleshark(
  player: StandInPlayer,
  name: string,
  input: Record<string, unknown>,
): Promise<string> {
  const tool = `mcp__whaleshark__${name}`;
  const message = new Assistant(player, { partial: true });
  const id = await message.tool(tool, input);
  await message.end();
  if (!bypass.includes(player.mode())) {
    const { answer } = await player.ask({
      tool,
      input,
      toolUseId: id,
      mcpServer: { name: "whaleshark", source: "dynamic" },
    });
    const response = await answer;
    if (response.behavior === "deny") {
      await toolResult(player, id, { text: response.message, isError: true });
      return response.message;
    }
  }
  const tools = await player.tools();
  player.signal.throwIfAborted();
  const result = await Promise.race([
    tools.call(name, input, { redacted: name === "ask_for_secret" }),
    new Promise<never>((_, reject) =>
      player.signal.addEventListener("abort", () => reject(player.signal.reason), { once: true }),
    ),
  ]);
  if (result.kind === "failed") throw new Error("The stand-in could not call a tool");
  await toolResult(player, id, result);
  return result.text;
}

async function loadTool(player: StandInPlayer, name: string): Promise<void> {
  const tools = await player.tools();
  const changed = (await tools.names()).includes(name) ? undefined : tools.listChanged();
  await callWhaleshark(player, "find_tools", { query: name });
  await changed;
  if (!(await tools.names()).includes(name)) throw new Error("The tool was not loaded");
}

function usageResult(
  total_cost_usd: number,
  input: number,
  output: number,
  a?: number,
  b?: number,
  secondOutput = output + 1,
): StandInScript {
  const modelUsage = {
    first: {
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: input,
      cacheCreationInputTokens: input,
      thinkingTokens: output - 1,
      costUSD: a,
    },
    second: {
      inputTokens: input,
      outputTokens: secondOutput,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUSD: b,
    },
  };
  return (player) => success(player, "ok", false, { total_cost_usd, modelUsage });
}

function singleUsage(input: number, total_cost_usd: number, thinkingTokens = input): StandInScript {
  const modelUsage = {
    m: {
      inputTokens: input,
      outputTokens: input,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      thinkingTokens,
      costUSD: total_cost_usd,
    },
  };
  return (player) => success(player, "ok", false, { total_cost_usd, modelUsage });
}

function task(
  player: StandInPlayer,
  subtype: string,
  task_id: string,
  fields: Record<string, unknown> = {},
) {
  return player.write({
    type: "system",
    subtype,
    task_id,
    uuid: player.uuid(),
    session_id: player.conversation,
    ...fields,
  });
}

/** Runs `sleep <ms>` in the background, and with `then` goes on in the turn after it started. */
function backgroundCommand(
  ms: number,
  then?: (player: StandInPlayer) => Promise<void>,
  keeps = false,
): StandInScript {
  return async (player) => {
    const main = new Assistant(player, { partial: true });
    const id = player.next("toolu");
    const input = { command: `sleep ${ms}`, run_in_background: true };
    await main.tool("Bash", input, id);
    await main.end();
    const task = { type: "local_bash", description: "Wait", tool: id, ms, keeps } as const;
    await player.runInBackground(player.next("shell"), task);
    await toolResult(player, id, { text: "Command running in background" });
    await then?.(player);
    await closeWith(player, backgroundStartedText);
  };
}

function stoppableTask(id: string): StandInScript {
  return async (player) => {
    const token = id === "refuse-task" ? (await player.tools()).token : "review";
    await task(player, "task_started", id, {
      task_type: "local_agent",
      subagent_type: token,
      description: token,
    });
    await task(player, "task_progress", id, {
      usage: { total_tokens: 50, tool_uses: 1, duration_ms: 100 },
      last_tool_name: token,
      summary: token,
    });
    if (id === "refuse-task") {
      const message = new Assistant(player, { partial: true });
      await message.text([token.slice(0, 21), token.slice(21)]);
      await message.end();
    }
    await player.waitForTaskStop();
    await task(player, "task_notification", id, {
      status: "stopped",
      summary: "Stopped",
      output_file: "private-output",
    });
    await closeWith(player, "The main turn continued.");
  };
}

function startTask(
  player: StandInPlayer,
  id: string,
  run_id: string,
  fields: Record<string, unknown> = {},
) {
  return task(player, "task_started", id, {
    task_type: "local_agent",
    description: "Review",
    run_id,
    ...fields,
  });
}

function finishTask(player: StandInPlayer, id: string, run_id: string, summary = "Finished") {
  return task(player, "task_notification", id, {
    run_id,
    summary,
    status: "completed",
    output_file: "unused",
  });
}

async function agentCall(player: StandInPlayer, id: string, parent?: string) {
  const assistant = new Assistant(player, { partial: true, parent });
  await assistant.tool("Agent", { description: "Review" }, id);
  await assistant.end();
}

function fullTurn(replace: boolean): StandInScript {
  return async (player) => {
    for (let i = 0; i < 64; i++) {
      const id = i === 0 && !replace ? "stop-task" : "review-" + i;
      await startTask(player, id, "a", { is_backgrounded: true });
      if (!replace || i !== 0) await finishTask(player, id, "a");
    }
    if (replace) {
      await startTask(player, "review-0", "b");
      await finishTask(player, "review-0", "b");
    }
    await success(player, "ok");
  };
}

export const standInScripts: Record<string, StandInScript> = {
  "task-full": fullTurn(false),
  "task-replace-full": fullTurn(true),
  async "task-resume-first"(player) {
    await startTask(player, "review-63", "b");
    await finishTask(player, "review-63", "b");
    await success(player, "ok");
    await startTask(player, "stop-task", "b", { is_backgrounded: true });
    await startTask(player, "review-63", "c");
    await finishTask(player, "review-63", "c", "Resumed");
    await player.waitForTaskStop();
    await task(player, "task_notification", "stop-task", {
      run_id: "b",
      status: "stopped",
      summary: "Stopped",
      output_file: "unused",
    });
  },
  async "task-idle-runs"(player) {
    await startTask(player, "review", "a");
    await finishTask(player, "review", "a");
    await success(player, "ok");
    for (let i = 1; i <= 64; i++) {
      const run = "b" + String(100 + i);
      await startTask(player, "review", run);
      await finishTask(player, "review", run, "Run " + i);
    }
  },
  async "task-next"(player) {
    await startTask(player, "another", "a");
    await finishTask(player, "another", "a", "Next");
    await success(player, "ok");
  },
  async "task-reuse"(player) {
    const tool = player.next("toolu");
    await agentCall(player, tool);
    await startTask(player, "same-task", "a", { tool_use_id: tool });
    await task(player, "task_updated", "same-task", {
      run_id: "a",
      patch: { status: "completed" },
    });
    await toolResult(player, tool, { text: "First report" });
    await startTask(player, "same-task", "b");
    await finishTask(player, "same-task", "b", "Second report");
    await success(player, "ok");
  },
  async "task-late-pair"(player) {
    const first = player.next("toolu");
    await agentCall(player, first);
    await startTask(player, "first-task", "a");
    await task(player, "task_progress", "first-task", {
      tool_use_id: first,
      usage: { total_tokens: 1, tool_uses: 1 },
    });
    await toolResult(player, first, { text: "From the tool" });
    const second = player.next("toolu");
    await startTask(player, "second-task", "a");
    await task(player, "task_notification", "second-task", {
      tool_use_id: second,
      status: "completed",
      summary: "From the agent",
      output_file: "unused",
    });
    await agentCall(player, second);
    await toolResult(player, second, { text: "Other result" });
    await success(player, "ok");
  },
  async "task-tool-identity"(player) {
    const first = player.next("toolu");
    const second = player.next("toolu");
    await startTask(player, "repeat", "a", { tool_use_id: first });
    await finishTask(player, "repeat", "a");
    await startTask(player, "repeat", "b", { tool_use_id: second, is_backgrounded: true });
    for (const tool_use_id of [first, second])
      await task(player, "task_notification", "repeat", {
        tool_use_id,
        status: "completed",
        summary: tool_use_id === first ? "Stale" : "Current",
        output_file: "unused",
      });
    await success(player, "ok");
  },
  async "task-steps"(player) {
    const first = player.next("toolu");
    const second = player.next("toolu");
    const main = new Assistant(player, { partial: true });
    await main.tool("Agent", { prompt: "Check the guide", description: "Review" }, first);
    await main.tool("Agent", { prompt: "Check examples", description: "Examples" }, second);
    await main.end();
    const child = new Assistant(player, { partial: true, parent: first });
    const list = player.next("toolu");
    const read = player.next("toolu");
    await child.tool("Bash", { command: "ls docs", description: "List folder docs" }, list);
    await startTask(player, "guide-task", "one", { tool_use_id: first });
    await startTask(player, "other-task", "two", { tool_use_id: second });
    const other = new Assistant(player, { partial: false, parent: second });
    await other.tool("Read", { file_path: "examples.txt", extra: "private input" }, read);
    await other.end();
    await child.tool("Read", { file_path: "docs/guide.md" }, read);
    await child.end();
    await toolResult(player, read, { text: "private output" }, first);
    await task(player, "task_notification", "other-task", {
      status: "stopped",
      summary: "Stopped",
      output_file: "private-output",
    });
    await toolResult(player, list, { text: "private listing" }, first);
    await task(player, "task_updated", "guide-task", { patch: { status: "completed" } });
    await toolResult(player, first, {
      text: "<task-notification><task-id>guide-task</task-id><output-file>/private/log</output-file><result>**Passed**\n\nKeep <em>this</em>.</result></task-notification>",
    });
    await success(player, "ok");
  },
  async "task-details"(player) {
    const id = "local-review-125";
    const output_file = "/work/results/" + id + ".txt";
    await startTask(player, id, "a", {
      description: "Check\nnotes",
      subagent_type: "code\treview",
    });
    await task(player, "task_progress", id, {
      usage: { total_tokens: 4, tool_uses: 1 },
      last_tool_name: "Read\rfile",
      summary: "Reading\u0000" + id,
    });
    await task(player, "task_notification", id, {
      status: "failed",
      output_file,
      summary: "No\nreport for " + id + " at " + output_file,
    });
    await success(player, "ok");
  },
  async "task-results"(player) {
    const inner = player.next("toolu");
    await agentCall(player, inner, "parent");
    await startTask(player, "child", "a", { tool_use_id: inner, spawn_depth: 2 });
    await toolResult(player, inner, { text: "Nested" }, "parent");
    const early = player.next("toolu");
    await startTask(player, "early", "a", { tool_use_id: early });
    await toolResult(player, early, { text: "Early" });
    await agentCall(player, early);
    const unmatched = player.next("toolu");
    await startTask(player, "unmatched", "a", { tool_use_id: unmatched });
    await agentCall(player, unmatched);
    await toolResult(player, "different", { text: "Unrelated" });
    await task(player, "task_updated", "unmatched", { patch: { status: "completed" } });
    await success(player, "ok");
  },
  async "task-open"(player) {
    await task(player, "task_progress", "orphan-progress", {
      usage: { total_tokens: 4, tool_uses: 1 },
    });
    await startTask(player, "background", "a", { is_backgrounded: true });
    await success(player, "ok");
  },
  "task-stop": stoppableTask("stop-task"),
  "task-refuse": stoppableTask("refuse-task"),
  "task-timeout": stoppableTask("timeout-task"),
  async "task-late"(player) {
    const id = "late";
    await task(player, "task_started", id, {
      description: "Check",
      task_type: "local_agent",
      run_id: "a",
      is_backgrounded: true,
    });
    await task(player, "task_progress", id, {
      usage: { total_tokens: 500, tool_uses: 2, duration_ms: 2 },
    });
    await singleUsage(2, 0.000002)(player);
    await task(player, "task_notification", id, {
      status: "completed",
      summary: "First",
      run_id: "a",
      output_file: "unused",
    });
    await task(player, "task_started", id, {
      description: "Again",
      task_type: "local_agent",
      run_id: "b",
      is_backgrounded: true,
    });
    await task(player, "task_notification", id, {
      status: "failed",
      summary: "Stale",
      run_id: "a",
      output_file: "unused",
    });
    await task(player, "task_progress", id, {
      run_id: "b",
      usage: { total_tokens: -1, tool_uses: 3 },
    });
    await task(player, "task_notification", id, {
      status: "completed",
      summary: "Second",
      run_id: "b",
      output_file: "unused",
      usage: { total_tokens: 999, tool_uses: 3, duration_ms: 10 },
    });
  },
  async "task-nested"(player) {
    const main = new Assistant(player, { partial: true });
    const id = player.next("toolu");
    await task(player, "task_started", "outer", {
      task_type: "local_agent",
      tool_use_id: id,
      spawn_depth: 1,
      description: "Check",
    });
    await main.tool("Agent", { description: "Check" }, id);
    await main.end();
    await task(player, "task_started", "shell", { task_type: "local_bash", description: "Shell" });
    await task(player, "task_started", "inner", {
      subagent_type: "reviewer",
      spawn_depth: 2,
      description: "Inspect",
      parent_task_id: "outer",
    });
    await task(player, "task_progress", "inner", {
      usage: { total_tokens: 100, tool_uses: 3, duration_ms: 20 },
      last_tool_name: "Read",
    });
    await task(player, "task_updated", "inner", {
      patch: { status: "failed", error: "Missing file" },
    });
    await task(player, "task_notification", "inner", {
      status: "failed",
      summary: "No report",
      output_file: "private-output",
    });
    await task(player, "task_updated", "outer", { patch: { status: "completed" } });
    await toolResult(player, id, { text: "Complete" });
    await singleUsage(2, 0.000002)(player);
  },
  background: backgroundCommand(300),
  async "write-background"(player) {
    await player.released();
    await backgroundCommand(3_600_000)(player);
    void player.released("background").then(() => player.saveFile("app.ts", "background\n"));
  },
  "background-long": backgroundCommand(3_600_000),
  "background-in-turn": backgroundCommand(50, (player) => player.sleep(400)),
  "background-interrupt": backgroundCommand(3_600_000, (player) => player.sleep(60_000)),
  "background-keeps": backgroundCommand(3_600_000, (player) => player.sleep(60_000), true),
  async "background-ended"(player) {
    const main = new Assistant(player, { partial: true });
    await main.text([backgroundEndedText]);
    await main.end();
    await player.sleep(400);
    await player.write({
      type: "result",
      subtype: "success",
      is_error: false,
      result: backgroundEndedText,
      usage,
      total_cost_usd: 0,
      modelUsage: {},
      origin: { kind: "task-notification" },
      ...envelope(player),
      ...echo(player),
    });
  },
  async "background-ask"(player) {
    const main = new Assistant(player, { partial: true });
    const id = player.next("toolu");
    await main.tool("Agent", { description: "Review", run_in_background: true }, id);
    await main.end();
    const agent = player.next("agent");
    const task = { type: "local_agent", description: "Review", tool: id, ms: 3_600_000 } as const;
    await player.runInBackground(agent, task);
    await toolResult(player, id, { text: "Started" });
    await closeWith(player, backgroundStartedText);
    await player.askLater({
      tool: "Bash",
      input: { command: "make review" },
      toolUseId: player.next("toolu"),
      agentId: agent,
    });
  },
  async "task-interrupt"(player) {
    for (const id of ["a", "b"])
      await task(player, "task_started", id, { task_type: "local_agent", description: "Check" });
    await player.waitForTaskStop();
  },
  async "limit-stop"(player) {
    for (const [status, resetsAt] of [
      ["allowed_warning", 1800000000],
      ["rejected", 1800000010],
    ])
      await player.write({
        type: "rate_limit_event",
        uuid: player.uuid(),
        session_id: player.conversation,
        rate_limit_info: { rateLimitType: "five_hour", status, resetsAt, utilization: 0.7 },
      });
    await failure(player, [failureError]);
  },
  async "limit-assistant"(player) {
    await new Assistant(player, {
      partial: false,
      model: "<synthetic>",
      error: "rate_limit",
    }).complete(failureError);
    await failure(player, [failureError]);
  },
  "usage-2": singleUsage(2, 0.000002),
  "usage-3": singleUsage(3, 0.000003),
  "usage-10": singleUsage(10, 0.00001),
  "usage-12": singleUsage(12, 0.000012),
  "usage-13": singleUsage(13, 0.000013),
  "usage-15": singleUsage(15, 0.000015),
  "usage-less-cost": singleUsage(11, 0.000005),
  "usage-too-much": singleUsage(12, 2000000),
  "usage-bad-thinking": singleUsage(12, 0.000012, 13),
  "usage-fractions": usageResult(0.0000032, 1, 1, 0.0000016, 0.0000016),
  "usage-fractions-next": usageResult(0.0000057, 1, 2, 0.0000041, 0.0000016, 2),
  "usage-one": usageResult(0.0000105, 10, 4, 0.000007, 0.000003),
  "usage-resumed": usageResult(0.000015, 10, 4, 0.000007, 0.000008, 7),
  "usage-two": usageResult(0.000018, 20, 6, 0.000009, 0.000008),
  "usage-three": usageResult(0.000023, 35, 9, 0.000012, 0.00001),
  "usage-reset": usageResult(0.000004, 1, 2),
  "usage-zero": (player) => success(player, "zero"),
  async "mcp-relayed"(player) {
    const tool = "mcp__notes__show_message";
    const input = { text: "test" };
    const { answer } = await player.ask({
      tool,
      input,
      toolUseId: player.next("tool"),
      mcpServer: { name: "notes", source: "dynamic" },
    });
    await closeWith(player, (await answer).behavior);
  },
  async "mcp-message"(player) {
    await closeWith(player, await callWhaleshark(player, "show_message", { text: "tools check" }));
  },

  async "mcp-find-secret"(player) {
    await loadTool(player, "ask_for_secret");
    const value = await callWhaleshark(player, "ask_for_secret", { label: "check" });
    await closeWith(player, createHash("sha256").update(value).digest("hex"));
  },

  async "mcp-hold"(player) {
    await closeWith(
      player,
      await callWhaleshark(player, "keep_working", { reason: "check", minutes: 1 }),
    );
  },

  "mcp-pending": (player) => closeWith(player, "Waiting for tools."),
  async "mcp-stream"(player) {
    const { token } = await player.tools();
    const message = new Assistant(player, { partial: true });
    await message.thinking(["thinking ", ...Array.from(token), "."]);
    const index = await message.beginText();
    await message.textDelta(index, "reply " + token.slice(0, 21));
    await message.textDelta(index, token.slice(21) + ".");
    await player.waitForSteer();
  },
  async "mcp-output"(player) {
    const { token } = await player.tools();
    process.stderr.write(`diagnostic ${token}\n`);
    await runTool(
      player,
      { partial: true },
      {
        name: "mcp__notes__lookup",
        input: { query: token },
        text: "output " + token,
      },
    );
    await failure(player, ["error " + token]);
  },
  "mcp-failed": (player) => closeWith(player, "Continuing without tools."),
  "mcp-not-applied": (player) => closeWith(player, "Continuing without tools."),
  "mcp-user-server": (player) =>
    playOneCall(
      player,
      { name: "mcp__whaleshark__show_message", input: { text: "user server" }, text: "Shown." },
      bypass,
      (outcome) => (allowed(outcome) ? askAllowedText : askDeniedText),
      { mcpServer: { name: "whaleshark", source: "user" } },
    ),

  default: (player) => playDefault(player, true),

  nopartial: (player) => playDefault(player, false),

  async errors(player) {
    const first = new Assistant(player, { partial: true });
    await runTool(
      player,
      { partial: true },
      {
        name: "Bash",
        input: { command: "make" },
        text: "Exit code 2\nmake: *** No rule to make target 'all'.  Stop.",
        isError: true,
      },
      first,
    );
    await runTool(
      player,
      { partial: true },
      {
        name: "Edit",
        input: { file_path: "src/names.ts", old_string: "missing", new_string: "found" },
        text: "String to replace not found in file.",
        isError: true,
      },
    );
    const refused = new Assistant(player, { partial: true });
    const id = await refused.tool("Bash", { command: "sudo systemctl stop sshd" });
    await refused.end();
    await player.write({
      type: "system",
      subtype: "permission_denied",
      tool_name: "Bash",
      tool_use_id: id,
      message: "Permission to use Bash has been denied: nobody can approve it.",
      ...envelope(player),
    });
    await toolResult(player, id, {
      text: "Permission to use Bash has been denied.",
      isError: true,
    });
    await success(player, "Three tools failed.");
  },

  async "auto-refused"(player) {
    const message = new Assistant(player, { partial: true });
    const id = await message.tool("Bash", { command: "git push --force origin main" });
    await message.end();
    await player.write({
      type: "system",
      subtype: "permission_denied",
      tool_name: "Bash",
      tool_use_id: id,
      decision_reason_type: "classifier",
      message: checkRefusedText,
      ...envelope(player),
    });
    await toolResult(player, id, { text: checkRefusedText, isError: true });
    await closeWith(player, checkRefusedClosingText);
  },

  async subagent(player) {
    const main = new Assistant(player, { partial: true });
    await main.text([subagentIntroText]);
    const parent = await main.tool("Agent", {
      description: "Look around",
      prompt: "Look around the folder",
      subagent_type: "general-purpose",
    });
    await main.end();
    const inner: AssistantOptions = { partial: true, parent };
    const speaking = new Assistant(player, inner);
    await speaking.thinking(["The subagent thinks."]);
    await speaking.text([subagentSecretText]);
    await runTool(
      player,
      inner,
      {
        name: "Bash",
        input: { command: "ls" },
        text: "subagent-only-output",
        structured: { stdout: "subagent-only-output", stderr: "", interrupted: false },
      },
      speaking,
    );
    await toolResult(player, parent, {
      text: subagentReportText,
      structured: { status: "completed", content: [{ type: "text", text: subagentReportText }] },
    });
    const closing = new Assistant(player, { partial: true });
    await closing.text([subagentClosingText]);
    await closing.end();
    await success(player, subagentClosingText);
  },

  async suggest(player) {
    const asked = player.promptSuggestions();
    const text = asked ? "Suggestions asked." : "Suggestions not asked.";
    const message = new Assistant(player, { partial: true });
    await message.text([text]);
    await message.end();
    await success(player, text);
    if (asked)
      await player.write({
        type: "prompt_suggestion",
        suggestion: "Run the tests",
        ...envelope(player),
      });
  },

  async fail(player) {
    const message = new Assistant(player, { partial: true });
    await message.text([failedText], false);
    await failure(player, [failureError]);
  },

  async auth(player) {
    const message = new Assistant(player, {
      partial: false,
      model: "<synthetic>",
      error: "authentication_failed",
    });
    await message.complete(loginText);
    await success(player, loginText, true);
  },

  async unstarted(player) {
    await failure(player, [unstartedError]);
  },

  async startup(player) {
    await failure(player, [startupError], "bypass_root");
    await player.exit(1);
  },

  async subagentfirst(player) {
    const speaking = new Assistant(player, {
      partial: true,
      parent: "toolu_without_a_parent_call",
    });
    await speaking.text([subagentSecretText]);
    await speaking.end();
    await player.exit(1);
  },

  async "after-stop"(player) {
    await player.sleep(4000);
    await success(player, "Done");
  },

  slow: playSlow,

  deaf: playSlow,

  linger: playSlow,

  async recall(player) {
    const text = `Asked to resume ${player.resumed ?? "none"}`;
    const message = new Assistant(player, { partial: true });
    await message.text([text]);
    await message.end();
    await success(player, text);
  },

  async crash(player) {
    const message = new Assistant(player, { partial: true });
    await message.text([crashText], false);
    await message.tool("Bash", { command: "make build" });
    await player.exit(1);
  },

  async exit(player) {
    const message = new Assistant(player, { partial: true });
    await message.text([exitText]);
    await message.end();
    await success(player, exitText);
    await player.exit(0);
  },

  async malformed(player) {
    await player.writeLine("this line is not JSON {");
    await player.writeLine("null");
    await player.write({ type: "banana", uuid: player.uuid() });
    await player.write({
      type: "assistant",
      message: { id: 7, content: "not a list" },
      ...subagentEnvelope(player, null),
    });
    await toolResult(player, "toolu_unknown", { text: "A result for a call never made." });
    const message = new Assistant(player, { partial: false });
    await message.block({ type: "hologram", data: "?" });
    await message.complete(malformedText);
    await success(player, malformedText);
  },

  async flood(player) {
    const message = new Assistant(player, { partial: true });
    const index = await message.beginText();
    const wrotePayload = await floodWriter(floodBytes);
    const piece = "y".repeat(floodDeltaChars);
    for (let written = 0; written < floodBytes; written += piece.length) {
      if (written % (64 * piece.length) === 0) await player.sleep(0);
      await message.textDelta(index, piece);
      wrotePayload(piece.length);
    }
    await message.endText(index);
    const output = floodOutput();
    await runTool(
      player,
      { partial: true },
      {
        name: "Bash",
        input: { command: "yes" },
        text: output,
        structured: { stdout: output, stderr: "", interrupted: false },
      },
      message,
    );
    await success(player, "Flooded.");
  },

  ask: (player) =>
    playOneCall(player, askCall, bypass, (outcome) =>
      allowed(outcome) ? askAllowedText : askDeniedText,
    ),

  async "steer-before-tool"(player) {
    await player.waitForSteer();
    player.takeSteers();
    await playToolInput(player);
  },

  "tool-input": playToolInput,

  async "ask-edit"(player) {
    for (const call of askEditCalls) {
      const message = new Assistant(player, { partial: true });
      const id = await message.tool(call.name, call.input);
      await message.end();
      await settleCall(player, id, call, editsFree);
    }
    await closeWith(player, askEditText);
  },

  "ask-mcp": (player) =>
    playOneCall(player, mcpCall, bypass, () => askMcpText, {
      title: mcpTitle,
      description: mcpDescription,
      decisionReason: mcpReason,
    }),

  async "ask-twice"(player) {
    const calls: ToolCall[] = [
      { ...askCall, input: { command: "echo one" } },
      { ...askCall, input: { command: "echo two" } },
    ];
    const message = new Assistant(player, { partial: true });
    const ids = [
      await message.tool(calls[0]!.name, calls[0]!.input),
      await message.tool(calls[1]!.name, calls[1]!.input),
    ];
    await message.end();
    await Promise.all(calls.map((call, index) => settleCall(player, ids[index]!, call, bypass)));
    await closeWith(player, askTwiceText);
  },

  async "ask-reads"(player) {
    const calls = askReadPaths.map((path): ToolCall => ({
      name: "Read",
      input: { file_path: path },
      text: "1\tok\n",
    }));
    const message = new Assistant(player, { partial: true });
    const ids: string[] = [];
    for (const call of calls) ids.push(await message.tool(call.name, call.input));
    await message.end();
    await Promise.all(calls.map((call, index) => settleCall(player, ids[index]!, call, bypass)));
    await closeWith(player, askTwiceText);
  },

  async "ask-abandoned"(player) {
    const message = new Assistant(player, { partial: true });
    const id = await message.tool(askCall.name, askCall.input);
    await message.end();
    await asked(player, id, askCall, false, {});
    await closeWith(player, askAbandonedText);
  },

  async "ask-session"(player) {
    const message = new Assistant(player, { partial: true });
    const id = await message.tool(askCall.name, askCall.input);
    await message.end();
    const outcome = await settleCall(player, id, askCall, bypass, {
      suggestions: sessionSuggestions,
    });
    const updates =
      outcome.kind === "asked" && outcome.answer.behavior === "allow"
        ? (outcome.answer.updatedPermissions ?? [])
        : [];
    await closeWith(player, `${askSessionText}\nUpdates: ${JSON.stringify(updates)}`);
  },

  async "ask-duplicate"(player) {
    const message = new Assistant(player, { partial: true });
    const id = await message.tool(askCall.name, askCall.input);
    await message.end();
    const first = await player.ask({ tool: askCall.name, input: askCall.input, toolUseId: id });
    const second = await player.ask({ tool: askCall.name, input: askCall.input, toolUseId: id });
    const refused = await second.answer;
    process.stderr.write(`The second prompt was answered: ${refused.behavior}\n`);
    const response = await first.answer;
    if (response.behavior === "allow") await toolResult(player, id, askCall);
    else await toolResult(player, id, { text: response.message, isError: true });
    const states = player.prompts().map(({ state }) => state);
    await closeWith(
      player,
      `Second prompt: ${refused.behavior === "deny" ? "refused" : "allowed"}\nStates: ${states.join(", ")}`,
    );
  },

  async question(player) {
    const message = new Assistant(player, { partial: true });
    const id = await message.tool(questionCall.name, questionCall.input);
    await message.end();
    const { answer } = await player.ask({
      tool: questionCall.name,
      input: questionCall.input,
      toolUseId: id,
    });
    const response = await answer;
    if (response.behavior === "allow") {
      await toolResult(player, id, questionCall);
      await closeWith(player, `Answers: ${JSON.stringify(response.updatedInput?.answers ?? null)}`);
    } else {
      await toolResult(player, id, { text: response.message, isError: true });
      await closeWith(player, `Denied: ${response.message}`);
    }
  },

  async withdraw(player) {
    const message = new Assistant(player, { partial: true });
    const id = await message.tool(askCall.name, askCall.input);
    await message.end();
    const { id: request } = await asked(player, id, askCall, false, {});
    await player.sleep(100);
    await player.cancel(request);
    await toolResult(player, id, { text: withdrawnResultText, isError: true });
    await closeWith(player, withdrawText);
  },

  async "subagent-ask"(player) {
    const main = new Assistant(player, { partial: true });
    await main.text([subagentIntroText]);
    const parent = await main.tool("Agent", {
      description: "Look around",
      prompt: "Look around the folder",
      subagent_type: "general-purpose",
    });
    await task(player, "task_started", "asking", {
      task_type: "local_agent",
      description: "Look around",
      tool_use_id: parent,
    });
    await main.end();
    const inner: AssistantOptions = { partial: true, parent };
    const speaking = new Assistant(player, inner);
    const id = await speaking.tool(askCall.name, askCall.input);
    await speaking.end();
    await settleCall(player, id, askCall, [], { agentId: "agent_sub" }, parent);
    await toolResult(player, parent, {
      text: subagentReportText,
      structured: { status: "completed", content: [{ type: "text", text: subagentReportText }] },
    });
    await closeWith(player, subagentAskText);
  },

  /** `write NAME TEXT` makes a file as a real agent would, and says so. */
  write: (player) => playWrite(player, "Write"),

  /** As `write`, but with a command, which does not say what it changed. */
  shell: (player) => playWrite(player, "Bash"),

  /** Says every message that the conversation knows, one on each line. */
  async remember(player) {
    await closeWith(player, `I know: ${player.told().join(" | ")}`);
  },

  async mode(player) {
    const { started } = player;
    const options = [
      `allowDangerouslySkipPermissions=${started.allowDangerouslySkipPermissions}`,
      `permissionPrompts=${started.permissionPrompts}`,
      `permissionPromptTool=${started.permissionPromptTool}`,
      `askWhenAutoModeCannotCheck=${started.askWhenAutoModeCannotCheck}`,
    ];
    await closeWith(
      player,
      [
        `started: ${started.mode}`,
        `sources: ${started.settingSources.join(", ")}`,
        `options: ${options.join(" ")}`,
        `now: ${player.mode()}`,
        `resumed: ${player.resumed ?? "none"}`,
      ].join("\n"),
    );
  },

  async "mode-refused"(player) {
    await closeWith(player, modeRefusedText);
  },

  async "mode-error"(player) {
    await closeWith(player, modeErrorClosingText);
  },

  async history(player) {
    const lines = player.prompts().map(({ tool, state }) => `${tool}: ${state}`);
    await closeWith(player, lines.length === 0 ? "no prompts" : lines.join("\n"));
  },

  async env(player) {
    const message = new Assistant(player, { partial: true });
    const sources = player.started.settingSources.join(", ");
    const text = `${player.environmentNames.join("\n")}\ncwd: ${player.folder}\nsources: ${sources}`;
    await message.text([text]);
    await message.end();
    await success(player, text);
  },

  async steer(player) {
    for (let step = 1; step <= steerSteps; step++) {
      const message = new Assistant(player, { partial: true });
      for (const steered of player.takeSteers()) await message.text([steerReply(steered.text)]);
      const command = steerStepCommand(step);
      const call: ToolCall = {
        name: "Bash",
        input: { command },
        text: "",
        structured: { stdout: "", stderr: "", interrupted: false },
      };
      const id = await message.tool(call.name, call.input);
      await message.end();
      await settleCall(player, id, call, bypass);
      await player.sleep(200);
    }
    const replies = player.takeSteers().map((steered) => steerReply(steered.text));
    await closeWith(player, [...replies, steerClosingText].join("\n"));
  },

  async "steer-late"(player) {
    const first = new Assistant(player, { partial: true });
    await first.text([steerLateText]);
    await first.end();
    await player.waitForSteer();
    await success(player, steerLateText);
    const replies = player.startSteeredTurn().map((steered) => steerReply(steered.text));
    await player.write(init(player, "steer-late"));
    await closeWith(player, replies.join("\n"));
  },

  async models(player) {
    await closeWith(
      player,
      `model: ${player.model()}\neffort: ${player.effort() ?? "default"}${player.ultracode() ? " + Ultracode" : ""}${player.fastMode() ? " + Fast" : ""}`,
    );
  },

  async compact(player) {
    const initFirst = player.compactsAfterInit;
    if (initFirst) await player.write(init(player));
    if (player.content === failingCompactCommand) {
      await failedCompaction(player);
      if (!initFirst) await player.write(init(player));
      return success(player, compactErrorText);
    }
    await compactingStatus(player);
    if (player.content === slowCompactCommand) await player.sleep(60_000);
    await player.write({
      type: "system",
      subtype: "status",
      status: null,
      compact_result: "success",
      ...envelope(player),
    });
    if (!initFirst) await player.write(init(player));
    await compactBoundary(player, "manual");
    await success(player, compactedText);
  },

  async "compact-auto"(player) {
    const first = new Assistant(player, { partial: true });
    await first.text([autoCompactText[0]!]);
    await first.end();
    await compactingStatus(player);
    await compactBoundary(player, "auto");
    await closeWith(player, autoCompactText[1]!);
  },

  async "compact-fail"(player) {
    await failedCompaction(player);
    await success(player, compactErrorText);
  },

  async commands(player) {
    await player.write({
      type: "system",
      subtype: "commands_changed",
      commands: changedCommands,
      ...envelope(player),
    });
    await player.write({
      type: "system",
      subtype: "local_command_output",
      content: localOutputText,
      ...envelope(player),
    });
    await success(player, localOutputText);
  },

  async look(player) {
    await closeWith(player, imageAndFileLines(player.content).join("\n") || "Nothing attached.");
  },
};

function compactingStatus(player: StandInPlayer): Promise<void> {
  return player.write({
    type: "system",
    subtype: "status",
    status: "compacting",
    ...envelope(player),
  });
}

async function failedCompaction(player: StandInPlayer): Promise<void> {
  await compactingStatus(player);
  await player.write({
    type: "system",
    subtype: "status",
    status: null,
    compact_result: "failed",
    compact_error: compactErrorText,
    ...envelope(player),
  });
}

async function compactBoundary(player: StandInPlayer, trigger: "manual" | "auto"): Promise<void> {
  const before = player.contextTokens();
  player.compacted(contextTokensAfterCompaction);
  await player.write({
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: { trigger, pre_tokens: before, post_tokens: contextTokensAfterCompaction },
    ...envelope(player),
  });
}

export function imageAndFileLines(content: unknown): string[] {
  if (typeof content === "string") return fileLines(content);
  if (!Array.isArray(content)) return [];
  return content.flatMap(
    (block: {
      type?: unknown;
      text?: unknown;
      source?: { media_type?: unknown; data?: unknown };
    }) => {
      if (block.type === "text" && typeof block.text === "string") return fileLines(block.text);
      if (block.type !== "image" || typeof block.source?.data !== "string") return [];
      const bytes = Buffer.from(block.source.data, "base64");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      return [`${String(block.source.media_type)} ${bytes.length} bytes sha256 ${sha256}`];
    },
  );
}

function fileLines(text: string): string[] {
  return text.split("\n").filter((line) => line.startsWith("Attached file: "));
}

export const failingCompactCommand = "/compact fail";
export const slowCompactCommand = "/compact slowly";

export const scriptsWithoutInit: ReadonlySet<string> = new Set(["startup", "unstarted"]);

export const scriptsThatWriteInit: ReadonlySet<string> = new Set(["compact"]);

export const deafScripts: ReadonlySet<string> = new Set(["deaf"]);

export const lingerScripts: ReadonlySet<string> = new Set(["linger"]);

/** Only the words of these messages are kept, so that a test finds no others in the agent's home. */
export const rememberingScripts: readonly string[] = ["remember", "write", "shell"];

export function standInScriptName(text: string): string {
  text = text.replace(/^\[From Whaleshark[^\]]*\]\n\n/, "");
  const [word = ""] = text.trim().split(/\s+/u);
  const first = word === "/compact" ? "compact" : word;
  return Object.hasOwn(standInScripts, first) ? first : "default";
}
