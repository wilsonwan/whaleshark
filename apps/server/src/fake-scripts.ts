import { floodWriter } from "./test-load.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Answer, PermissionMode, QuestionAnswer } from "@whaleshark/protocol";
import { maxOpenRequests } from "./requests.ts";

export const fakeAuthor = "Fake agent";
export const fakeModel = "scripted";

export const fakeModes: readonly PermissionMode[] = ["ask", "accept-edits", "full-access"];

export const fakeModels = [
  {
    id: "fake-small",
    name: "Fake small",
    description: null,
    default: false,
    thinkingLevels: [],
    defaultThinkingLevel: null,
  },
  {
    id: "fake-large",
    name: "Fake large",
    description: "The larger of the fake agent's two models",
    default: true,
    thinkingLevels: [
      { id: "low", name: "Low" },
      { id: "medium", name: "Medium" },
      { id: "high", name: "High" },
    ],
    defaultThinkingLevel: "medium",
  },
] as const;

/** The fake refuses to switch to a model whose id starts with this. */
export const refusedModelPrefix = "refuse-";

export const contextLimit = 200_000;

/** The tokens the fake's conversation holds, after this many items. */
export function contextUsed(items: number): number {
  return 4000 + 3000 * items;
}

export function modelText(model: string | null, thinkingLevel: string | null): string {
  return `Running the model ${model ?? "default"} at the thinking level ${thinkingLevel ?? "default"}.`;
}

export const compactionError = "The fake agent could not compact the conversation.";

export interface Player {
  emit(event: Record<string, unknown>): Promise<void>;
  /** It throws when the turn is interrupted, unless the script ignores interrupts. */
  sleep(ms: number): Promise<void>;
  /** Throws when the turn is interrupted, unless the script ignores interrupts. */
  check(): void;
  /** Ends the program with an exit code, once what it reported has been written. */
  exit(code: number): Promise<never>;
  /** A key no other item or request of the session has. */
  key(): string;
  waitForStop(key: string): Promise<void>;
  /** Waits for a person's answer to the request with this key. It throws when the turn is interrupted. */
  answer(key: string): Promise<Answer>;
  /** Takes every steered message kept so far, in the order they arrived. */
  take(): Promise<void>;
  hasSteered(): boolean;
  reference: string | undefined;
  opened: { mode: string; trusted: boolean };
  mode(): string;
  model(): { model: string | null; thinkingLevel: string | null };
  contextTokens(): number;
  compacted(): void;
  /** The attachments of the message that started the turn. */
  attachments: readonly FakeAttachment[];
}

export interface FakeAttachment {
  kind: string;
  name: string;
  size: number;
  path: string;
}

export function attachmentLines(attachments: readonly FakeAttachment[]): string {
  return attachments
    .map(({ kind, name, size, path }) => {
      const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
      return `${kind} ${name} ${size} ${digest}`;
    })
    .join("\n");
}

export type Script = (player: Player) => Promise<void>;

const keptOutput = 2 * 1024 * 1024;

type Content = Record<string, unknown> & { kind: string };

class Item {
  readonly key: string;
  content: Content;
  #player: Player;

  private constructor(player: Player, content: Content) {
    this.#player = player;
    this.key = player.key();
    this.content = content;
  }

  static async add(player: Player, content: Content): Promise<Item> {
    const item = new Item(player, content);
    await player.emit({ type: "item-added", key: item.key, content });
    return item;
  }

  async append(text: string): Promise<void> {
    if (this.content.kind === "tool") {
      const tool = this.content.tool as Record<string, unknown>;
      let output = ((tool.output as string | null) ?? "") + text;
      let truncated = tool.outputTruncated as boolean;
      if (output.length > keptOutput) {
        output = output.slice(output.length - keptOutput);
        truncated = true;
      }
      this.content = { ...this.content, tool: { ...tool, output, outputTruncated: truncated } };
    } else {
      this.content = { ...this.content, text: `${String(this.content.text)}${text}` };
    }
    await this.#player.emit({ type: "text-appended", key: this.key, text });
  }

  async change(fields: Record<string, unknown>): Promise<void> {
    this.content = { ...this.content, ...fields };
    await this.#player.emit({ type: "item-changed", key: this.key, content: this.content });
  }

  async changeTool(
    fields: Record<string, unknown>,
    item: Record<string, unknown> = {},
  ): Promise<void> {
    const tool = this.content.tool as Record<string, unknown>;
    await this.change({ ...item, tool: { ...tool, ...fields } });
  }
}

function agent(text: string, streaming: boolean): Content {
  return { kind: "agent", author: fakeAuthor, model: fakeModel, text, streaming };
}

function compaction(trigger: "manual" | "auto"): Content {
  return { kind: "compaction", trigger, status: "running", tokensBefore: null, tokensAfter: null };
}

async function compactFor(player: Player, item: Item, ms: number): Promise<void> {
  const tokensBefore = player.contextTokens();
  await player.sleep(ms);
  player.compacted();
  await item.change({ status: "done", tokensBefore, tokensAfter: player.contextTokens() });
}

export async function compactScript(player: Player): Promise<void> {
  await compactFor(player, await Item.add(player, compaction("manual")), 500);
  await player.emit(done);
}

function running(tool: Record<string, unknown>): Content {
  return { kind: "tool", tool, status: "running", duration: null };
}

async function stream(player: Player, item: Item, pieces: readonly string[], ms: number) {
  for (const piece of pieces) {
    await player.sleep(ms);
    await item.append(piece);
  }
}

function pieces(text: string, size: number): string[] {
  const result: string[] = [];
  for (let start = 0; start < text.length; start += size)
    result.push(text.slice(start, start + size));
  return result;
}

export async function takeSteered(
  player: Player,
  key: string,
  text: string,
  attachments: readonly FakeAttachment[],
): Promise<void> {
  await player.emit({ type: "message-taken", key });
  const lines = attachments.length > 0 ? `\n${attachmentLines(attachments)}` : "";
  await Item.add(player, agent(`Steered: ${text}${lines}`, false));
}

const done = { type: "turn-ended", outcome: "done" };

export const defaultThinking = [
  "Reading the request. ",
  "The user asked for the default script, ",
  "so I will show every kind of item.",
];

export const defaultMessage = [
  "Here is the plan:\n\n",
  "1. Read the folder listing.\n",
  "2. Add a test for it.\n\n",
  "```ts\n",
  'expect(names(listing)).toEqual(["api", "web"]);\n',
  "```\n",
];

export const closingMessage = "All done: every kind of item is in the timeline.";

/** The changes of the default script's edit: one of each kind, and a binary file. */
export const defaultChanges = [
  {
    change: "added",
    path: "src/folders.test.ts",
    binary: false,
    hunks: [
      {
        oldStart: 0,
        newStart: 1,
        lines: [
          { kind: "added", text: 'test("lists folders", () => {' },
          { kind: "added", text: '  expect(names(listing)).toEqual(["api", "web"]);' },
          { kind: "added", text: "});" },
        ],
      },
    ],
    linesOmitted: 0,
  },
  {
    change: "modified",
    path: "src/folders.ts",
    binary: false,
    hunks: [
      {
        oldStart: 12,
        newStart: 12,
        lines: [
          { kind: "context", text: "export function names(listing) {" },
          { kind: "removed", text: "  return [];" },
          { kind: "added", text: "  return listing.entries.map((entry) => entry.name);" },
          { kind: "context", text: "}" },
        ],
      },
    ],
    linesOmitted: 0,
  },
  {
    change: "deleted",
    path: "src/old-folders.ts",
    binary: false,
    hunks: [
      { oldStart: 1, newStart: 0, lines: [{ kind: "removed", text: "export const old = true;" }] },
    ],
    linesOmitted: 0,
  },
  {
    change: "renamed",
    path: "src/listing.ts",
    oldPath: "src/list.ts",
    binary: false,
    hunks: [],
    linesOmitted: 0,
  },
  { change: "modified", path: "assets/folder.png", binary: true, linesOmitted: 0 },
];

/** The text of the `large` script's message: half again as long as an item may be. */
export function largeMessageText(): string {
  return numberedLines("the long message goes on", 1.5 * 1024 * 1024);
}

/** The output of the `large` script's command: half again as long as an item may be. */
export function largeOutputText(): string {
  return numberedLines("the build log goes on", 1.5 * 1024 * 1024);
}

function numberedLines(words: string, length: number): string {
  const lines: string[] = [];
  let total = 0;
  for (let number = 1; total < length; number++) {
    const line = `Line ${String(number).padStart(6, "0")}: ${words}.\n`;
    lines.push(line);
    total += line.length;
  }
  return lines.join("");
}

/** The changes of the `large` script's edit: three files whose lines pass the item limit. */
export function largeChanges(): Record<string, unknown>[] {
  return ["data/one.txt", "data/two.txt", "data/three.txt"].map((path, file) => ({
    change: "modified",
    path,
    binary: false,
    hunks: [
      {
        oldStart: 1,
        newStart: 1,
        lines: Array.from({ length: 12_000 }, (_, index) => ({
          kind: index % 2 === 0 ? "removed" : "added",
          text: `File ${file + 1}, line ${String(index + 1).padStart(5, "0")}: a line of data that was changed.`,
        })),
      },
    ],
    linesOmitted: 0,
  }));
}

export const floodBytes = 64 * 1024 * 1024;
export const suggestedPrompt = "Run the tests again";

export const approvalChoices = [
  { id: "once", label: "Allow once", allows: true },
  { id: "session", label: "Allow for this session", allows: true },
  { id: "deny", label: "Deny", allows: false },
];

function approval(title: string, subject: Record<string, unknown>): Record<string, unknown> {
  return { kind: "approval", title, reason: null, subject, choices: approvalChoices };
}

async function ask(player: Player, details: Record<string, unknown>): Promise<string> {
  const key = player.key();
  await player.emit({ type: "request", key, details });
  return key;
}

const allowOnce: Answer = { kind: "approval", choice: "once" };

async function askIn(
  player: Player,
  modes: readonly PermissionMode[],
  details: Record<string, unknown>,
): Promise<Answer> {
  if (!(modes as readonly string[]).includes(player.mode())) return allowOnce;
  return player.answer(await ask(player, details));
}

function allows(answer: Answer): boolean {
  return (
    answer.kind === "approval" &&
    approvalChoices.some((choice) => choice.id === answer.choice && choice.allows)
  );
}

function commandTool(command: string): Record<string, unknown> {
  return { kind: "command", command, output: null, outputTruncated: false, exitCode: null };
}

async function runIfAllowed(player: Player, command: string, answer: Answer): Promise<void> {
  if (!allows(answer)) {
    await Item.add(player, {
      kind: "tool",
      tool: commandTool(command),
      status: "declined",
      duration: null,
    });
    return;
  }
  const tool = await Item.add(player, running(commandTool(command)));
  await tool.append(`Ran ${command}\n`);
  await tool.changeTool({ exitCode: 0 }, { status: "done" });
}

export const approvalCommand = "pnpm install";

export const requestedChanges = [
  {
    change: "modified",
    path: "src/folders.ts",
    binary: false,
    hunks: [
      {
        oldStart: 3,
        newStart: 3,
        lines: [
          { kind: "removed", text: "const limit = 100;" },
          { kind: "added", text: "const limit = 2000;" },
        ],
      },
    ],
    linesOmitted: 0,
  },
  {
    change: "added",
    path: "src/limit.test.ts",
    binary: false,
    hunks: [
      {
        oldStart: 0,
        newStart: 1,
        lines: [{ kind: "added", text: 'test("limit", () => expect(limit).toBe(2000));' }],
      },
    ],
    linesOmitted: 0,
  },
];

export const questions = [
  {
    text: "Which package manager should the project use?",
    header: "Package manager",
    options: [
      { label: "pnpm", description: "Fast, and strict about dependencies." },
      { label: "npm", description: "Comes with Node." },
      { label: "Yarn", description: null },
    ],
    multiple: false,
    written: true,
  },
  {
    text: "Which checks should run before each commit?",
    header: null,
    options: [
      { label: "Lint", description: null },
      { label: "Type check", description: null },
      { label: "Tests", description: "Only the fast ones." },
    ],
    multiple: true,
    written: false,
  },
];

export function answeredText(answers: readonly QuestionAnswer[] | null): string {
  if (answers === null) return "You dismissed the questions, so I will go on without them.";
  const lines = answers.map((answer, index) => {
    const parts = [...answer.chosen, ...(answer.written === null ? [] : [answer.written])];
    return `${index + 1}. ${parts.join(", ")}`;
  });
  return `You answered:\n${lines.join("\n")}`;
}

export function settingsText(opened: { mode: string; trusted: boolean }, now: string): string {
  return `Opened in ${opened.mode}, ${opened.trusted ? "trusted" : "not trusted"}. Now in ${now}.`;
}

/** The prefix of the variables the `variables` script reports. */
export const reportedVariablePrefix = "WS_TEST_";

/** Each reported variable as `NAME=value (length)`, one per line, by name. */
export function variablesText(env: Record<string, string | undefined>): string {
  const lines = Object.entries(env)
    .filter(([name]) => name.startsWith(reportedVariablePrefix))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value = ""]) => `${name}=${value} (${value.length})`);
  return lines.length ? lines.join("\n") : "none";
}

export const fakeCommands = [
  { name: "review", description: "Review the last change", hint: "<path>" },
  { name: "summary", description: "Summarise the conversation", hint: null },
  { name: "echo", description: "Repeat the arguments", hint: "<text>" },
] as const;

export const addedCommand = {
  name: "added",
  description: "A command the list gained",
  hint: null,
} as const;

export const validCommandsInBadList = 600;

export function badCommands(): Record<string, unknown>[] {
  return [
    { name: "has space", description: null, hint: null },
    { name: "long", description: "d".repeat(2000), hint: null },
    { name: "same", description: null, hint: null },
    { name: "same", description: "A second command with the same name", hint: null },
    ...Array.from({ length: validCommandsInBadList }, (_, index) => ({
      name: `valid-${index + 1}`,
      description: null,
      hint: null,
    })),
  ];
}

export const reviewReply = "Reviewing the last change.";
export const summaryReply = "The conversation so far is short.";
export const echoNothingReply = "There is nothing to repeat.";

export function slashScript(text: string): Script | undefined {
  const trimmed = text.trim();
  const [first = ""] = trimmed.split(/\s+/u);
  const reply =
    (words: string): Script =>
    async (player) => {
      await Item.add(player, agent(words, false));
      await player.emit(done);
    };
  if (first === "/review") return reply(reviewReply);
  if (first === "/summary") return reply(summaryReply);
  if (first !== "/echo") return undefined;
  return reply(trimmed.slice(first.length).trim() || echoNothingReply);
}

export const floodRequests = maxOpenRequests + 1;

export const withdrawAfterMs = 1000;

const usage = {
  type: "usage",
  input: 10,
  output: 4,
  cacheRead: 2,
  cacheWrite: 1,
  reasoning: 2,
  cost: null,
};

function ownSubagents(outcome: "done" | "failed" | "stopped", count = 1): Script {
  return async (player) => {
    for (let index = 0; index < count; index++) {
      const key = player.key();
      const content = {
        kind: "subagent",
        name: "reviewer",
        description: "Review the changes",
        depth: 1,
        status: "running",
        progress: null,
        result: null,
        resultCut: false,
        duration: null,
      };
      await player.emit({ type: "item-added", key, content });
      if (outcome === "stopped") await player.waitForStop(key);
      if (count === 1 && outcome === "done") {
        for (const tokens of [1, 2, 3]) {
          await player.emit({
            type: "item-changed",
            key,
            content: {
              ...content,
              progress: { tokens, toolUses: tokens, lastTool: "Read", summary: null },
            },
          });
        }
      }
      await player.emit({
        type: "item-changed",
        key,
        content: {
          ...content,
          status: outcome,
          duration: 100,
          ...(outcome === "failed" && { error: "The review failed" }),
          ...(outcome === "done" &&
            count === 1 && {
              result: "x".repeat(16_000),
              resultCut: true,
              progress: { tokens: 3, toolUses: 3, lastTool: "Read", summary: null },
            }),
        },
      });
    }
    await player.emit(done);
  };
}

export function fakeLimits() {
  const now = Date.now();
  return {
    plan: "Test",
    banked: 2,
    windows: [
      {
        id: "five-hour",
        label: "Five hours",
        scope: null,
        percentUsed: 45,
        resetsAt: now + 7200000,
        lengthMs: 18000000,
      },
      {
        id: "weekly",
        label: "Weekly",
        scope: null,
        percentUsed: 25,
        resetsAt: now + 86400000,
        lengthMs: 604800000,
      },
    ],
  };
}

function stopped(resetsAt: number | null) {
  return {
    type: "turn-ended",
    outcome: "failed",
    error: "The plan limit was reached",
    limit: { resetsAt },
  };
}

export const scripts: Record<string, Script> = {
  async suggest(player) {
    await player.emit({ type: "prompt-suggestion", text: suggestedPrompt });
    await player.emit(done);
  },
  async "suggest-symbols"(player) {
    await player.emit({ type: "prompt-suggestion", text: " ... ?! " });
    await player.emit(done);
  },
  async "suggest-withdraw"(player) {
    await player.emit({ type: "prompt-suggestion", text: suggestedPrompt });
    await player.emit({ type: "prompt-suggestion", text: "" });
    await player.emit(done);
  },
  async "suggest-ask"(player) {
    await player.emit({ type: "prompt-suggestion", text: suggestedPrompt });
    await player.answer(
      await ask(player, approval("Run a command", { kind: "command", command: "ls" })),
    );
    await player.emit(done);
  },
  "own-subagent": ownSubagents("done"),
  "own-subagent-stop": ownSubagents("stopped"),
  "own-subagent-fail": ownSubagents("failed"),
  "own-subagent-many": ownSubagents("done", 70),
  async "limit-event"(player) {
    const limits = fakeLimits();
    await player.emit({
      type: "limits",
      limits: {
        ...limits,
        banked: null,
        windows: limits.windows.slice(0, 1).map((window) => ({ ...window, percentUsed: 100 })),
      },
    });
    await player.emit(done);
  },
  "limit-stop": (player) => player.emit(stopped(Date.now() + 7200000)),
  "limit-stop-unknown": (player) => player.emit(stopped(null)),
  "limit-stop-wrong": (player) => player.emit(stopped(Date.now() - 60000)),
  async usage(player) {
    await player.emit({ ...usage, model: "fake-large", cost: 75 });
    await player.emit({ ...usage, model: "fake-small" });
    await player.emit(done);
  },
  async "usage-many-models"(player) {
    for (let index = 0; index < 40; index++) {
      await player.emit({ ...usage, model: `fake-${index}` });
    }
    await player.emit(done);
  },
  async "usage-bad-model"(player) {
    await player.emit({ ...usage, model: "bad model" });
    await player.emit(done);
  },
  async "commands-change"(player) {
    await player.emit({ type: "commands", commands: [...fakeCommands, addedCommand] });
    await Item.add(player, agent("The commands changed.", false));
    await player.emit(done);
  },
  async "commands-bad"(player) {
    await player.emit({ type: "commands", commands: badCommands() });
    await Item.add(player, agent("The commands are reported.", false));
    await player.emit(done);
  },
  async default(player) {
    const [first = "", ...rest] = defaultThinking;
    const thinking = await Item.add(player, { kind: "thinking", text: first, streaming: true });
    await stream(player, thinking, rest, 50);
    await thinking.change({ streaming: false });

    const message = await Item.add(player, agent("", true));
    await stream(player, message, defaultMessage, 40);
    await message.change({ streaming: false });

    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "pnpm test",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    const lines = Array.from({ length: 10 }, (_, index) => `✓ test ${index + 1} passed\n`);
    await stream(player, command, lines, 100);
    await command.changeTool({ exitCode: 0 }, { status: "done" });

    const read = await Item.add(
      player,
      running({ kind: "read", path: "src/folders.ts", lines: { first: 10, last: 42 } }),
    );
    await player.sleep(30);
    await read.change({ status: "done" });

    const search = await Item.add(
      player,
      running({
        kind: "search",
        query: "names(",
        path: "src",
        results: null,
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await search.changeTool(
      { results: 2, output: "src/folders.ts:12\nsrc/folders.test.ts:2\n" },
      { status: "done" },
    );

    const fetch = await Item.add(
      player,
      running({
        kind: "fetch",
        url: "https://example.com/folders",
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await fetch.changeTool(
      { output: "# Folders\n\nA folder holds entries.\n" },
      { status: "done" },
    );

    const other = await Item.add(
      player,
      running({
        kind: "other",
        name: "lookup_issue",
        summary: "Look up issue 36",
        input: '{"number":36}',
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await other.changeTool({ output: '{"state":"open"}' }, { status: "done" });

    const edit = await Item.add(
      player,
      running({ kind: "edit", changes: defaultChanges, changesOmitted: 0 }),
    );
    await player.sleep(50);
    await edit.change({ status: "done" });

    await Item.add(player, agent(closingMessage, false));
    await player.emit(done);
  },

  async tools(player) {
    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "pnpm lint",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    await player.sleep(30);
    await command.append("src/folders.ts:3:7: error: 'unused' is never read\n");
    await command.changeTool({ exitCode: 2 }, { status: "failed" });

    const search = await Item.add(
      player,
      running({
        kind: "search",
        query: "nothing matches this",
        path: null,
        results: null,
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await search.changeTool({ results: 0 }, { status: "done" });

    const other = await Item.add(
      player,
      running({
        kind: "other",
        name: "deploy",
        summary: "Deploy the preview",
        input: '{"target":"preview"}',
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await other.changeTool({ output: "The preview is not set up" }, { status: "failed" });
    await player.emit(done);
  },

  async fail(player) {
    const message = await Item.add(player, agent("I started on it, ", true));
    await stream(player, message, ["but something went wrong."], 50);
    await player.sleep(20);
    await player.emit({
      type: "turn-ended",
      outcome: "failed",
      error: "The fake agent failed on purpose",
    });
  },

  async slow(player) {
    await slow(player);
  },

  async attachments(player) {
    await Item.add(player, agent(attachmentLines(player.attachments), false));
    await player.emit(done);
  },

  async steps(player) {
    await steps(player, true);
  },

  async "deaf-steer"(player) {
    await steps(player, false);
  },

  async "late-steer"(player) {
    await Item.add(player, agent("Waiting for a steered message.", false));
    for (let wait = 0; wait < 120 && !player.hasSteered(); wait++) await player.sleep(500);
    await player.emit(done);
  },

  async deaf(player) {
    await slow(player);
  },

  async "switch-exit"(player) {
    await slow(player);
  },

  async crash(player) {
    await Item.add(player, agent("Starting the build", true));
    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "pnpm build",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    await command.append("Compiling...\n");
    await player.sleep(50);
    await player.exit(1);
  },

  async recall(player) {
    await Item.add(player, agent(`Opened with the reference ${player.reference ?? "none"}`, false));
    await player.emit(done);
  },

  async folder(player) {
    await Item.add(player, agent(`Working in ${process.cwd()}`, false));
    await player.emit(done);
  },

  async exit(player) {
    await Item.add(player, agent("Done, and this agent exits now.", false));
    await player.emit(done);
    await player.sleep(50);
    await player.exit(0);
  },

  async large(player) {
    const message = await Item.add(player, agent("", true));
    for (const piece of pieces(largeMessageText(), 64 * 1024)) {
      player.check();
      await message.append(piece);
    }
    await message.change({ streaming: false });

    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "cat build.log",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    for (const piece of pieces(largeOutputText(), 64 * 1024)) {
      player.check();
      await command.append(piece);
    }
    await command.changeTool({ exitCode: 0 }, { status: "done" });

    const edit = await Item.add(
      player,
      running({ kind: "edit", changes: largeChanges(), changesOmitted: 0 }),
    );
    await edit.change({ status: "done" });
    await player.emit(done);
  },

  async flood(player) {
    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "yes",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    const wrotePayload = await floodWriter(floodBytes);
    const piece = "y\n".repeat(32 * 1024);
    for (let written = 0; written < floodBytes; written += piece.length) {
      if (written % (16 * piece.length) === 0) await player.sleep(0);
      await command.append(piece);
      wrotePayload(piece.length);
    }
    await command.changeTool({ exitCode: 0 }, { status: "done" });
    await player.emit(done);
  },

  async approval(player) {
    const answer = await askIn(
      player,
      ["ask", "accept-edits"],
      approval("Run a command", { kind: "command", command: approvalCommand }),
    );
    await runIfAllowed(player, approvalCommand, answer);
    await Item.add(
      player,
      agent(
        allows(answer)
          ? "The packages are installed."
          : `I did not run ${approvalCommand}, because it was denied.`,
        false,
      ),
    );
    await player.emit(done);
  },

  async edit(player) {
    const subject = { kind: "edit", changes: requestedChanges, changesOmitted: 0 };
    const answer = await askIn(player, ["ask"], approval("Edit two files", subject));
    const tool = { kind: "edit", changes: requestedChanges, changesOmitted: 0 };
    await Item.add(player, {
      kind: "tool",
      tool,
      status: allows(answer) ? "done" : "declined",
      duration: null,
    });
    await Item.add(
      player,
      agent(allows(answer) ? "Both files are changed." : "I left both files as they were.", false),
    );
    await player.emit(done);
  },

  async question(player) {
    const answer = await player.answer(await ask(player, { kind: "question", questions }));
    await Item.add(
      player,
      agent(answeredText(answer.kind === "question" ? answer.answers : null), false),
    );
    await player.emit(done);
  },

  async twice(player) {
    const commands = ["pnpm lint", "pnpm test"];
    const keys: string[] = [];
    for (const command of commands) {
      keys.push(await ask(player, approval("Run a command", { kind: "command", command })));
    }
    let reported = Promise.resolve();
    await Promise.all(
      commands.map(async (command, index) => {
        const answer = await player.answer(keys[index] as string);
        reported = reported.then(() => runIfAllowed(player, command, answer));
        await reported;
      }),
    );
    await Item.add(player, agent("Both commands are answered.", false));
    await player.emit(done);
  },

  async withdraw(player) {
    const key = await ask(
      player,
      approval("Run a command", { kind: "command", command: "pnpm build" }),
    );
    await player.sleep(withdrawAfterMs);
    await player.emit({ type: "request-withdrawn", key });
    await Item.add(player, agent("I no longer need to run the build.", false));
    await player.emit(done);
  },

  async "flood-requests"(player) {
    const keys: string[] = [];
    for (let index = 1; index <= floodRequests; index++) {
      keys.push(
        await ask(
          player,
          approval("Run a command", { kind: "command", command: `pnpm test ${index}` }),
        ),
      );
    }
    await Promise.all(keys.map((key) => player.answer(key)));
    await player.emit(done);
  },

  async "bad-request"(player) {
    const choices = Array.from({ length: 9 }, (_, index) => ({
      id: `choice-${index + 1}`,
      label: `Choice ${index + 1}`,
      allows: index === 0,
    }));
    const key = await ask(player, {
      ...approval("Run a command", { kind: "command", command: "pnpm test" }),
      choices,
    });
    await player.answer(key);
    await player.emit(done);
  },

  async settings(player) {
    await Item.add(player, agent(settingsText(player.opened, player.mode()), false));
    await player.emit(done);
  },

  async variables(player) {
    await Item.add(player, agent(variablesText(process.env), false));
    await player.emit(done);
  },

  async silent(player) {
    await player.emit(done);
  },

  async model(player) {
    const { model, thinkingLevel } = player.model();
    await Item.add(player, agent(modelText(model, thinkingLevel), false));
    await player.emit(done);
  },

  async "auto-compact"(player) {
    await Item.add(player, agent("The conversation is long, so I will compact it.", false));
    await compactFor(player, await Item.add(player, compaction("auto")), 100);
    await Item.add(player, agent("The conversation is compacted, and I carry on.", false));
    await player.emit(done);
  },

  async "compact-fail"(player) {
    const item = await Item.add(player, compaction("manual"));
    await player.sleep(100);
    await item.change({ status: "failed", error: compactionError });
    await player.emit(done);
  },

  async "compact-slow"(player) {
    await compactFor(player, await Item.add(player, compaction("manual")), 60_000);
    await player.emit(done);
  },

  async bad(player) {
    await player.emit({
      type: "item-added",
      key: player.key(),
      content: { kind: "agent", author: fakeAuthor, model: fakeModel, text: 42, streaming: false },
    });
    await player.emit({
      type: "item-changed",
      key: "never-added",
      content: agent("Changed", false),
    });
    await Item.add(player, agent("Only this message is valid.", false));
    await player.emit(done);
    await player.emit({ type: "item-added", key: player.key(), content: agent("Too late", false) });
  },
};

async function slow(player: Player): Promise<void> {
  const message = await Item.add(player, agent("Working", true));
  for (let piece = 0; piece < 120; piece++) {
    await player.sleep(500);
    await message.append(" and working");
  }
  await message.change({ streaming: false });
  await player.emit(done);
}

async function steps(player: Player, takes: boolean): Promise<void> {
  const stepMs = Number(process.env.WHALESHARK_FAKE_STEP_MS ?? 500);
  for (let step = 1; step <= 5; step++) {
    const command = await Item.add(player, running(commandTool(`pnpm run step-${step}`)));
    await player.sleep(stepMs);
    await command.changeTool({ exitCode: 0 }, { status: "done" });
    if (step === 5) break;
    if (takes) await player.take();
    await player.sleep(stepMs);
  }
  await Item.add(player, agent("All five steps are done.", false));
  await player.emit(done);
}

export const exitOnSwitchScript = "switch-exit";

export const noTakeScript = "deaf-steer";

/** The scripts that ignore an interrupt. */
export const deafScripts: ReadonlySet<string> = new Set(["deaf"]);

/** Scripts whose waits hold a turn open for mid-turn actions rather than pacing chunks. */
export const heldSleepScripts: ReadonlySet<string> = new Set([
  "slow",
  "deaf",
  "switch-exit",
  "steps",
  "deaf-steer",
  "late-steer",
  "compact-slow",
  "withdraw",
  "flood",
]);

/** The name of the script a message plays: its first word, or `default`. */
export function scriptName(text: string): string {
  const [first = ""] = text.trim().split(/\s+/u);
  return Object.hasOwn(scripts, first) ? first : "default";
}
