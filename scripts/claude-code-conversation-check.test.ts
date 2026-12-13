import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type {
  AgentModel,
  ClientConnection,
  Entity,
  ItemContent,
  QueueEntry,
  SessionContext,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  CheckView,
  formatReport,
  prompts,
  readRawLog,
  tallyDropped,
  type LoggedMessage,
} from "./claude-code-check.ts";
import {
  attachedFileName,
  attachedWord,
  attachmentsPrompt,
  checkAttachments,
  checkCommandList,
  checkCompaction,
  checkLateSteer,
  checkImageSize,
  checkModels,
  observeModels,
  checkModelSwitch,
  checkSteer,
  checkStopWithSteer,
  claudeProjectsFolder,
  conversationProjectFiles,
  conversationTiming,
  countSessionFiles,
  encodePng,
  mentionedFileName,
  mentionedWord,
  mentionOf,
  modelLine,
  modelLines,
  modelNameLines,
  namedModels,
  noisePng,
  observeQuiet,
  pickModels,
  redPng,
  runConversationChecks,
  countPrompt,
  localCommand,
  sleepPrompt,
  steerText,
  type CompactionObservation,
  type ModelSwitchObservation,
  type StopWithSteerObservation,
} from "./claude-code-conversation-check.ts";

let counter = 0;
const item = (content: ItemContent): TimelineItem => ({
  id: `i${++counter}`,
  seq: ++counter,
  rev: ++counter,
  time: 0,
  ...content,
});
const agent = (text: string, model: string | null = null) =>
  item({ kind: "agent", author: "A", model, text, streaming: false });
const user = (text: string) => item({ kind: "user", text });
const command = () =>
  item({
    kind: "tool",
    tool: {
      kind: "command",
      command: "sleep 3",
      output: "",
      outputTruncated: false,
      exitCode: null,
    },
    status: "done",
    duration: null,
  });
const turnEnd = (outcome: "stopped" | "interrupted") => item({ kind: "turn-end", outcome });
const compaction = (patch: Partial<Extract<ItemContent, { kind: "compaction" }>> = {}) =>
  item({
    kind: "compaction",
    trigger: "manual",
    status: "done",
    tokensBefore: 9000,
    tokensAfter: 3000,
    ...patch,
  } as ItemContent);

const model = (id: string, name: string, levels: string[] = [], isDefault = false): AgentModel => ({
  id,
  name,
  description: null,
  default: isDefault,
  thinkingLevels: levels.map((level) => ({ id: level, name: level })),
  defaultThinkingLevel: null,
});

const listed: AgentModel[] = [
  model("default", "Default (recommended)", ["low", "high"], true),
  model("haiku", "Haiku 4.5", ["low", "medium"]),
  model("sonnet", "Sonnet 4.6", ["low", "medium", "high"]),
];

const files = (count: number, truncated = false) => ({ count, truncated });

describe("the PNG builders", () => {
  function chunks(bytes: Buffer) {
    const found: { type: string; data: Buffer; crcOk: boolean }[] = [];
    for (let at = 8; at < bytes.length;) {
      const length = bytes.readUInt32BE(at);
      const type = bytes.subarray(at + 4, at + 8).toString("ascii");
      const data = bytes.subarray(at + 8, at + 8 + length);
      const crc = bytes.readUInt32BE(at + 8 + length);
      found.push({ type, data, crcOk: crc === crc32(bytes.subarray(at + 4, at + 8 + length)) });
      at += length + 12;
    }
    return found;
  }

  test("a 2 by 2 red image is a valid PNG of red pixels", () => {
    const bytes = redPng();
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const found = chunks(bytes);
    expect(found.map((chunk) => chunk.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(found.every((chunk) => chunk.crcOk)).toBe(true);
    const [header, data] = found;
    expect([header?.data.readUInt32BE(0), header?.data.readUInt32BE(4)]).toEqual([2, 2]);
    expect([...(header?.data.subarray(8) ?? [])]).toEqual([8, 2, 0, 0, 0]);
    const raw = inflateSync(data?.data ?? Buffer.alloc(0));
    expect([...raw]).toEqual([0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0]);
  });

  test("the large image is under the server's 5 MiB and close to 4.9 MiB, and does not compress", () => {
    const bytes = noisePng();
    const mebibyte = 1024 * 1024;
    expect(bytes.length).toBeLessThan(5 * mebibyte);
    expect(bytes.length).toBeGreaterThan(4.85 * mebibyte);
    const [header, data] = chunks(bytes);
    const width = header?.data.readUInt32BE(0) ?? 0;
    const height = header?.data.readUInt32BE(4) ?? 0;
    expect(inflateSync(data?.data ?? Buffer.alloc(0)).length).toBe(height * (width * 3 + 1));
    expect(bytes.length).toBeGreaterThanOrEqual(width * height * 3);
  });

  test("encodes the pixels it is given, row by row", () => {
    const pixels = Uint8Array.from([1, 2, 3, 4, 5, 6]);
    const [, data] = chunks(encodePng(1, 2, pixels));
    expect([...inflateSync(data?.data ?? Buffer.alloc(0))]).toEqual([0, 1, 2, 3, 0, 4, 5, 6]);
  });
});

describe("the fixture", () => {
  test("holds one small file whose name has a space and whose first word is distinctive", () => {
    const written = conversationProjectFiles();
    expect(Object.keys(written)).toEqual([mentionedFileName]);
    expect(mentionedFileName).toContain(" ");
    expect(written[mentionedFileName]?.startsWith(`${mentionedWord} `)).toBe(true);
    expect(mentionOf(mentionedFileName)).toBe('@"reference notes.txt"');
  });

  test("the words the reply must hold are not in any name or prompt", () => {
    const visible = [attachedFileName, mentionedFileName, attachmentsPrompt, "red-square.png"];
    for (const word of [attachedWord, mentionedWord]) {
      expect(visible.some((text) => text.toLowerCase().includes(word.toLowerCase()))).toBe(false);
    }
  });
});

describe("counting Claude Code's session files", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  const makeRoot = async () => {
    const root = await mkdtemp(join(tmpdir(), "ws-count-"));
    roots.push(root);
    return root;
  };
  const touch = async (path: string) => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "{}\n");
  };

  test("counts the jsonl files at any depth, and nothing else", async () => {
    const root = await makeRoot();
    await touch(join(root, "a", "one.jsonl"));
    await touch(join(root, "a", "one", "subagents", "agent-x.jsonl"));
    await touch(join(root, "b", "two.jsonl"));
    await touch(join(root, "b", "notes.txt"));
    await touch(join(root, "top.jsonl"));
    expect(await countSessionFiles(root)).toEqual({ count: 4, truncated: false });
  });

  test("a folder that does not exist holds none", async () => {
    const root = await makeRoot();
    expect(await countSessionFiles(join(root, "missing"))).toEqual({ count: 0, truncated: false });
  });

  test("stops at its bound on entries and says the count is a lower bound", async () => {
    const root = await makeRoot();
    for (const name of ["a", "b", "c", "d"]) await touch(join(root, `${name}.jsonl`));
    const counted = await countSessionFiles(root, { entries: 2 });
    expect(counted.truncated).toBe(true);
    expect(counted.count).toBeLessThanOrEqual(2);
  });

  test("does not go deeper than its bound, and says so", async () => {
    const root = await makeRoot();
    await touch(join(root, "a", "b", "deep.jsonl"));
    expect(await countSessionFiles(root, { depth: 1 })).toEqual({ count: 0, truncated: true });
  });

  test("finds the projects folder in the configuration folder or the home", () => {
    expect(claudeProjectsFolder({ HOME: "/h" })).toBe("/h/.claude/projects");
    expect(claudeProjectsFolder({ HOME: "/h", CLAUDE_CONFIG_DIR: "/c" })).toBe("/c/projects");
  });
});

describe("the model list check", () => {
  test("passes with a model, one default and an unchanged count", () => {
    const check = checkModels({ models: listed, before: files(3), after: files(3) });
    expect(check).toMatchObject({ passed: true });
    expect(check.reason).toContain("3 model(s), 1 default");
  });

  test("passes with no default at all", () => {
    const models = [model("haiku", "Haiku")];
    expect(checkModels({ models, before: files(0), after: files(0) }).passed).toBe(true);
  });

  test("fails with no model", () => {
    const check = checkModels({ models: [], before: files(0), after: files(0) });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("no model is listed");
  });

  test("fails with two defaults", () => {
    const models = [model("a", "A", [], true), model("b", "B", [], true)];
    const check = checkModels({ models, before: files(0), after: files(0) });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("2 models are marked default");
  });

  test("fails when a session file appeared", () => {
    const check = checkModels({ models: listed, before: files(3), after: files(4) });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("3 session file(s) before the listing and 4 after it");
  });

  test("fails when the count could not be made whole", () => {
    const check = checkModels({ models: listed, before: files(3, true), after: files(3, true) });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("too large to count");
  });

  test("prints each model's id, name, default flag and level ids", () => {
    expect(modelLines(listed)).toEqual([
      "model default: Default (recommended); default: yes; levels: low, high",
      "model haiku: Haiku 4.5; default: no; levels: low, medium",
      "model sonnet: Sonnet 4.6; default: no; levels: low, medium, high",
    ]);
    expect(modelLine(model("x", "X"))).toContain("levels: none");
  });
});

describe("choosing the models", () => {
  test("starts on the model matching haiku at low, and switches to the one matching sonnet", () => {
    expect(pickModels(listed)).toEqual({ cheap: listed[1], level: "low", other: listed[2] });
  });

  test("matches on the name when the id does not say", () => {
    const models = [model("m1", "Claude Haiku"), model("m2", "Claude Sonnet")];
    expect(pickModels(models)).toMatchObject({ cheap: models[0], other: models[1] });
  });

  test("passes no level when the cheap model has no low", () => {
    const models = [model("haiku", "Haiku", ["medium"]), model("opus", "Opus")];
    expect(pickModels(models)).toMatchObject({ cheap: models[0], level: undefined });
  });

  test("uses the default when nothing matches haiku, and switches to a listed model", () => {
    const models = [model("default", "Default", ["low"], true), model("opus", "Opus")];
    expect(pickModels(models)).toEqual({ cheap: undefined, level: undefined, other: models[1] });
  });

  test("prefers the model matching sonnet over an earlier one", () => {
    const models = [model("haiku", "Haiku"), model("opus", "Opus"), model("sonnet", "Sonnet")];
    expect(pickModels(models).other).toBe(models[2]);
  });

  test("never switches to the default row when the session already runs on it", () => {
    const models = [model("default", "Sonnet (default)", [], true), model("opus", "Opus")];
    expect(pickModels(models).other).toBe(models[1]);
    expect(pickModels([models[0] as AgentModel]).other).toBeUndefined();
  });

  test("falls back to another listed model when none matches sonnet", () => {
    const models = [
      model("haiku", "Haiku"),
      model("default", "Default", [], true),
      model("opus", "Opus"),
    ];
    expect(pickModels(models).other).toBe(models[2]);
  });

  test("has nothing to switch to with one model", () => {
    expect(pickModels([model("haiku", "Haiku")]).other).toBeUndefined();
    expect(pickModels([]).other).toBeUndefined();
  });
});

describe("the model switch check", () => {
  const turn = (model: string | null, text = "ok") => ({
    items: [agent(text, model)],
    state: "done" as SessionState,
  });
  const good = (): ModelSwitchObservation => ({
    startedWith: { model: "haiku", thinkingLevel: "low" },
    switchedTo: { model: "sonnet", thinkingLevel: null },
    storedAtStart: { model: "haiku", thinkingLevel: "low" },
    storedAfterSwitch: { model: "sonnet", thinkingLevel: null },
    first: turn("claude-haiku"),
    second: turn("claude-sonnet"),
  });

  test("passes when both replies are ok, the choices are stored and the models differ", () => {
    expect(checkModelSwitch(good())).toMatchObject({ passed: true });
  });

  test("passes when the agent items name no model", () => {
    expect(checkModelSwitch({ ...good(), first: turn(null), second: turn(null) }).passed).toBe(
      true,
    );
  });

  test("fails when a reply is not ok", () => {
    for (const which of ["first", "second"] as const) {
      const check = checkModelSwitch({ ...good(), [which]: turn("x", "no") });
      expect(check.passed).toBe(false);
      expect(check.reason).toContain(`in the ${which} reply`);
    }
  });

  test("fails when a turn did not end done", () => {
    const check = checkModelSwitch({
      ...good(),
      second: { items: [agent("ok", "x")], state: "error" },
    });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("the state was error");
  });

  test("fails when the session did not start on the chosen model and level", () => {
    const check = checkModelSwitch({
      ...good(),
      storedAtStart: { model: "haiku", thinkingLevel: null },
    });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("started on haiku at the default level, not haiku at low");
  });

  test("fails when the switch is not stored, or the level is not cleared", () => {
    for (const stored of [
      { model: "haiku", thinkingLevel: "low" },
      { model: "sonnet", thinkingLevel: "low" },
      undefined,
    ]) {
      const check = checkModelSwitch({ ...good(), storedAfterSwitch: stored });
      expect(check.passed).toBe(false);
      expect(check.reason).toContain("after the switch");
    }
  });

  test("fails when both replies name the same model", () => {
    const check = checkModelSwitch({ ...good(), second: turn("claude-haiku") });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("both replies name claude-haiku");
  });

  test("lists the model each reply names", () => {
    expect(namedModels([agent("a", "m1"), agent("b", "m1"), agent("c", "m2"), agent("d")])).toEqual(
      ["m1", "m2"],
    );
    expect(modelNameLines(turn("m1"), turn(null))).toEqual([
      "the first reply names: m1",
      "the second reply names: no model",
    ]);
  });
});

describe("the steer check", () => {
  const prompt = user(sleepPrompt);
  const good = () => [prompt, command(), user(steerText), command(), agent("done, blue")];

  test("passes with a user item between tool items, a reply holding blue and no turn end", () => {
    expect(checkSteer(good(), "done")).toMatchObject({ passed: true });
  });

  test("fails without the steer's user item", () => {
    const check = checkSteer([prompt, command(), command(), agent("blue")], "done");
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("no user item holds the steer");
  });

  test("fails when no tool item comes before the steer", () => {
    const check = checkSteer([prompt, user(steerText), command(), agent("blue")], "done");
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("no tool item before");
  });

  test("fails when the steer ran as a follow-up after every tool item", () => {
    const check = checkSteer([prompt, command(), user(steerText), agent("blue")], "done");
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("no tool item after");
  });

  test("fails without blue after the steer", () => {
    const check = checkSteer(
      [prompt, command(), user(steerText), command(), agent("done")],
      "done",
    );
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("no agent item holding blue");
    const early = checkSteer(
      [prompt, command(), agent("blue"), user(steerText), command(), agent("done")],
      "done",
    );
    expect(early.passed).toBe(false);
  });

  test("fails when the turn ended with a turn end, or the state is not done", () => {
    const ended = checkSteer([...good(), turnEnd("interrupted")], "done");
    expect(ended.passed).toBe(false);
    expect(ended.reason).toContain("did not end normally");
    const state = checkSteer(good(), "error");
    expect(state.passed).toBe(false);
    expect(state.reason).toContain("the state was error");
  });
});

describe("the stop with a steer check", () => {
  const entry = (kind: string, text = steerText): QueueEntry => ({ id: "q1", kind, text, at: 0 });
  const good = (): StopWithSteerObservation => ({
    items: [user(sleepPrompt), command(), turnEnd("stopped")],
    state: "stopped",
    queue: [entry("follow-up")],
    quiet: { newItems: 0, active: false },
  });

  test("passes with a stopped turn, the steer queued as a follow-up and a quiet session", () => {
    expect(checkStopWithSteer(good())).toMatchObject({ passed: true });
  });

  test("fails without a stopped turn end, or in another state", () => {
    const noEnd = checkStopWithSteer({ ...good(), items: [user(sleepPrompt)] });
    expect(noEnd.passed).toBe(false);
    expect(noEnd.reason).toContain("no turn end with the outcome stopped");
    const state = checkStopWithSteer({ ...good(), state: "done" });
    expect(state.passed).toBe(false);
    expect(state.reason).toContain("the state was done");
  });

  test("fails when the steer is not in the queue", () => {
    const check = checkStopWithSteer({ ...good(), queue: [entry("follow-up", "other")] });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("not in the queue");
  });

  test("fails when the steer is still a steer entry", () => {
    const check = checkStopWithSteer({ ...good(), queue: [entry("steer")] });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("a steer entry, not a follow-up");
  });

  test("fails when the steer reached the timeline", () => {
    const check = checkStopWithSteer({
      ...good(),
      items: [...good().items, user(steerText)],
    });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("a user item holds the steer");
  });

  test("fails when an item appeared or the session worked after the stop", () => {
    const items = checkStopWithSteer({ ...good(), quiet: { newItems: 2, active: false } });
    expect(items.passed).toBe(false);
    expect(items.reason).toContain("2 new item(s) after the stop");
    const active = checkStopWithSteer({ ...good(), quiet: { newItems: 0, active: true } });
    expect(active.passed).toBe(false);
    expect(active.reason).toContain("worked again");
  });
});

describe("the late steer check", () => {
  const items = [agent("1"), user(steerText), agent("blue"), user(localCommand), agent("used")];

  test("passes with a reply after the steer, the command's output after it, and one turn", () => {
    expect(checkLateSteer(items, "done").passed).toBe(true);
  });

  test.each([
    ["the steer's user item", [1], "no user item holds the steer"],
    ["a reply holding blue", [2], "no agent item holding blue"],
    ["the command's user item", [3], "no user item holds /context"],
    ["the command's output", [4], "no agent item after /context"],
  ])("fails without %s", (_, left, reason) => {
    const check = checkLateSteer(
      items.filter((_item, index) => !left.includes(index)),
      "done",
    );
    expect(check.passed).toBe(false);
    expect(check.reason).toContain(reason);
  });

  test("fails with a turn end or in another state", () => {
    expect(checkLateSteer([...items, turnEnd("interrupted")], "done").passed).toBe(false);
    expect(checkLateSteer(items, "working").passed).toBe(false);
  });
});

describe("the commands and compaction checks", () => {
  const command_ = (name: string) => ({ name, description: null, hint: null });

  test("the list must be known and hold compact", () => {
    expect(checkCommandList({ known: true, commands: [command_("compact")] }).passed).toBe(true);
    const missing = checkCommandList({ known: true, commands: [command_("clear")] });
    expect(missing.passed).toBe(false);
    expect(missing.reason).toContain("none is compact");
    const unknown = checkCommandList({ known: false, commands: [command_("compact")] });
    expect(unknown.passed).toBe(false);
    expect(unknown.reason).toContain("no list of commands");
    expect(checkCommandList(undefined).passed).toBe(false);
  });

  const context = (used: number): SessionContext => ({ used, limit: 200_000 });
  const good = (): CompactionObservation => ({
    items: [compaction()],
    state: "done",
    contextBefore: context(12_000),
    contextAfter: context(5_000),
  });

  test("passes with a manual compaction done with tokens and a smaller context", () => {
    const check = checkCompaction(good());
    expect(check).toMatchObject({ passed: true });
    expect(check.reason).toContain("9000 to 3000 tokens");
  });

  test("fails with no compaction item", () => {
    const check = checkCompaction({ ...good(), items: [] });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("no compaction item");
  });

  test("fails when the compaction is not done, naming its error", () => {
    const failed = checkCompaction({
      ...good(),
      items: [compaction({ status: "failed", error: "Not enough messages" })],
    });
    expect(failed.passed).toBe(false);
    expect(failed.reason).toContain("the compaction item is failed: Not enough messages");
    const running = checkCompaction({ ...good(), items: [compaction({ status: "running" })] });
    expect(running.reason).toContain("is running");
  });

  test("fails when the trigger is not manual", () => {
    const check = checkCompaction({ ...good(), items: [compaction({ trigger: "auto" })] });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("trigger is auto");
  });

  test("fails without tokens before or after", () => {
    const before = checkCompaction({ ...good(), items: [compaction({ tokensBefore: null })] });
    expect(before.reason).toContain("no tokensBefore");
    const after = checkCompaction({ ...good(), items: [compaction({ tokensAfter: null })] });
    expect(after.reason).toContain("no tokensAfter");
  });

  test("fails without a context figure before or after, or when it does not shrink", () => {
    expect(checkCompaction({ ...good(), contextBefore: null }).reason).toContain(
      "no context figure before",
    );
    expect(checkCompaction({ ...good(), contextAfter: undefined }).reason).toContain(
      "no context figure after",
    );
    for (const after of [12_000, 13_000]) {
      const check = checkCompaction({ ...good(), contextAfter: context(after) });
      expect(check.passed).toBe(false);
      expect(check.reason).toContain(`did not shrink: 12000 then ${after}`);
    }
  });

  test("fails when the state is not done", () => {
    const check = checkCompaction({ ...good(), state: "error" });
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("the state was error");
  });
});

describe("the attachment and image checks", () => {
  test("a reply must hold the colour and both words, in any case", () => {
    expect(
      checkAttachments([agent(`Red, ${attachedWord.toUpperCase()} and ${mentionedWord}.`)], "done"),
    ).toMatchObject({ passed: true });
  });

  test("each missing part fails by name", () => {
    const text = `red ${attachedWord} ${mentionedWord}`;
    for (const [missing, label] of [
      ["red", "the colour red"],
      [attachedWord, attachedWord],
      [mentionedWord, mentionedWord],
    ] as const) {
      const check = checkAttachments([agent(text.replace(missing, "x"))], "done");
      expect(check.passed).toBe(false);
      expect(check.reason).toContain(`does not hold ${label}`);
    }
  });

  test("red must be a word of its own", () => {
    const check = checkAttachments([agent(`bored ${attachedWord} ${mentionedWord}`)], "done");
    expect(check.reason).toContain("the colour red");
  });

  test("a failed state fails the attachment check, naming the turn's error", () => {
    const failed = item({
      kind: "turn-end",
      outcome: "failed",
      error: "Image too large",
    } as ItemContent);
    const check = checkImageSize([failed], "error", 5_000_000);
    expect(check.passed).toBe(false);
    expect(check.reason).toContain("the turn failed: Image too large");
    expect(checkAttachments([agent(`red ${attachedWord} ${mentionedWord}`)], "error").passed).toBe(
      false,
    );
  });

  test("the image check needs the word ok, and names the size", () => {
    const passed = checkImageSize([agent("OK.")], "done", 5_138_022);
    expect(passed).toMatchObject({ passed: true, name: "image size: 4.90 MiB" });
    const failed = checkImageSize([agent("I see noise")], "done", 5_138_022);
    expect(failed.passed).toBe(false);
    expect(failed.reason).toContain("no agent item holding the word ok");
  });
});

describe("observing a quiet session", () => {
  const session = (seq: number, state: SessionState): Entity => ({
    kind: "session",
    id: "s1",
    seq,
    data: { project: "p", agent: "claudecode", title: "", state, created: 0, lastActivity: 0 },
  });

  test("reports nothing when nothing changes for the time given", async () => {
    const view = new CheckView();
    view.watch("s1");
    view.applyEntities([session(1, "stopped")]);
    expect(await observeQuiet(view, 20, view.highestSeq)).toEqual({ newItems: 0, active: false });
  });

  test("reports an item added after the baseline, at once", async () => {
    const view = new CheckView();
    view.watch("s1");
    view.applyEntities([session(1, "stopped")]);
    const watching = observeQuiet(view, 5000, view.highestSeq);
    view.applyItems([agent("late")]);
    expect(await watching).toEqual({ newItems: 1, active: false });
  });

  test("reports a session that works again", async () => {
    const view = new CheckView();
    view.watch("s1");
    view.applyEntities([session(1, "stopped")]);
    const watching = observeQuiet(view, 5000, view.highestSeq);
    view.applyEntities([session(2, "working")]);
    expect(await watching).toEqual({ newItems: 0, active: true });
  });

  test("a session that worked and stopped between two looks is still seen", async () => {
    const view = new CheckView();
    view.watch("s1");
    view.applyEntities([session(1, "stopped")]);
    const watching = observeQuiet(view, 5000, view.highestSeq);
    view.applyEntities([session(2, "needs-you")]);
    view.applyEntities([session(3, "stopped")]);
    expect((await watching).active).toBe(true);
  });

  test("rejects when the view is aborted", async () => {
    const view = new CheckView();
    view.watch("s1");
    const watching = observeQuiet(view, 5000, 0);
    view.abort("received SIGTERM");
    await expect(watching).rejects.toThrow("stopped");
  });
});

describe("the timing", () => {
  test("defaults to a 20 second quiet window and keeps the given limits", () => {
    expect(conversationTiming().quietMs).toBe(20_000);
    expect(conversationTiming({ quietMs: 5, turnMs: 7 })).toMatchObject({ quietMs: 5, turnMs: 7 });
  });
});

interface Call {
  method: string;
  params: Record<string, unknown>;
}

interface Scenario {
  models?: AgentModel[];
  modelsFail?: boolean;
  afterStop?: (add: (...items: TimelineItem[]) => void) => void;
  hangOnText?: string;
  compactedContext?: number;
  contextAfterSettle?: boolean;
  figureWhileCompacting?: number;
  steerStaysQueued?: boolean;
  uploadFails?: (name: string) => boolean;
}

function conversationServer(scenario: Scenario = {}, model?: string) {
  const view = new CheckView(model);
  const calls: Call[] = [];
  const uploads: { name: string; size: number }[] = [];
  const sessions = new Map<
    string,
    {
      model: string | null;
      thinkingLevel: string | null;
      state: SessionState;
      context: SessionContext | null;
      queue: QueueEntry[];
      tools: number;
      turns: number;
      counting: boolean;
    }
  >();
  let seq = 1;
  let started = 0;
  let sleepTurns = 0;
  const publish = (id: string) => {
    const held = sessions.get(id);
    if (!held) return;
    view.applyEntities([
      {
        kind: "session",
        id,
        seq: ++seq,
        data: {
          project: "p1",
          agent: "claudecode",
          title: "",
          state: held.state,
          created: 0,
          lastActivity: 0,
          model: held.model,
          thinkingLevel: held.thinkingLevel,
          context: held.context,
          queue: { count: held.queue.length, version: 0 },
        },
      },
    ]);
  };
  const add = (...items: TimelineItem[]) => view.applyItems(items);
  const finish = (id: string, state: SessionState = "done", used?: number) => {
    const held = sessions.get(id);
    if (!held) return;
    held.state = state;
    if (used !== undefined) held.context = { used, limit: 200_000 };
    publish(id);
  };
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    const id = typeof params.session === "string" ? params.session : "";
    const held = sessions.get(id);
    switch (method) {
      case "projects.add":
        return { project: { id: "p1", name: "p", path: String(params.path) } };
      case "projects.setTrust":
        return {};
      case "agents.models":
        if (scenario.modelsFail) throw new Error("The listing timed out");
        return { models: scenario.models ?? listed };
      case "sessions.start": {
        const created = `s${++started}`;
        sessions.set(created, {
          model: typeof params.model === "string" ? params.model : null,
          thinkingLevel: typeof params.thinkingLevel === "string" ? params.thinkingLevel : null,
          state: "idle",
          context: null,
          queue: [],
          tools: 0,
          turns: 0,
          counting: false,
        });
        publish(created);
        return { session: { id: created } };
      }
      case "timeline.subscribe":
        return { epoch: "e", seq: 0, reset: true, items: [], older: false };
      case "sessions.send": {
        if (!held) throw new Error("no session");
        const text = String(params.text);
        if (params.delivery === "steer" && held.state === "working") {
          if (held.counting) {
            add(user(text), agent(text === steerText ? "blue" : "the context", null));
            if (text === localCommand) {
              held.counting = false;
              finish(id, "done", 13_000);
            }
          } else if (held.tools > 0 && !scenario.steerStaysQueued) {
            add(user(text), command(), command(), agent("done, blue", held.model));
            finish(id, "done", 12_000);
          } else {
            held.queue.push({ id: "q1", kind: "steer", text, at: 0 });
            publish(id);
          }
          return {};
        }
        held.state = "working";
        add(user(text));
        publish(id);
        if (scenario.hangOnText !== undefined && text.startsWith(scenario.hangOnText)) return {};
        if (text === sleepPrompt) {
          if (++sleepTurns === 1) held.tools = 1;
          add(command());
        } else if (text === countPrompt) {
          held.counting = true;
          add(agent("1", held.model));
        } else if (text.startsWith(attachmentsPrompt)) {
          add(agent("The image is red, the files say Quillfeather and Lanternwick.", held.model));
          finish(id, "done", 15_000);
        } else {
          add(agent("ok", held.model ?? "claude-default"));
          finish(id, "done", 11_000 + ++held.turns);
        }
        return {};
      }
      case "sessions.setModel":
        if (!held) throw new Error("no session");
        held.model = params.model as string | null;
        held.thinkingLevel = params.thinkingLevel as string | null;
        publish(id);
        return {};
      case "sessions.commands":
        return { commands: [{ name: "compact", description: null, hint: null }], known: true };
      case "sessions.compact":
        if (held) held.state = "working";
        publish(id);
        if (scenario.figureWhileCompacting !== undefined) {
          const used = scenario.figureWhileCompacting;
          setTimeout(() => {
            if (held) held.context = { used, limit: 200_000 };
            publish(id);
          }, 5);
          setTimeout(() => {
            add(compaction());
            finish(id, "done", scenario.compactedContext ?? 4_000);
          }, 10);
          return {};
        }
        add(compaction());
        if (scenario.contextAfterSettle) {
          finish(id, "done");
          setTimeout(() => {
            if (held) held.context = { used: 4_000, limit: 200_000 };
            publish(id);
          }, 5);
        } else finish(id, "done", scenario.compactedContext ?? 4_000);
        return {};
      case "sessions.stop":
        if (held?.state === "working") {
          add(turnEnd("stopped"));
          held.queue = held.queue.map((entry) => ({ ...entry, kind: "follow-up" }));
          finish(id, "stopped");
          scenario.afterStop?.(add);
        }
        return {};
      case "sessions.queue":
        return { entries: held?.queue ?? [] };
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  const upload = async (file: { name: string; bytes: Uint8Array }) => {
    if (scenario.uploadFails?.(file.name)) throw new Error("The image is over the limit");
    uploads.push({ name: file.name, size: file.bytes.length });
    return {
      attachment: {
        id: `a${uploads.length}`,
        kind: file.name.endsWith(".png") ? "image" : "file",
        name: file.name,
        size: file.bytes.length,
        mediaType: null,
      },
    };
  };
  return {
    client: { call, upload } as unknown as Pick<ClientConnection, "call" | "upload">,
    view,
    calls,
    uploads,
    sessions,
    sent: () =>
      calls.filter((entry) => entry.method === "sessions.send").map((entry) => entry.params),
  };
}

const fast = { turnMs: 50, stopMs: 50, quietMs: 20, contextMs: 50 };
const fixture = { project: "/conversation" };
const probes = () => ({ sessionFiles: async () => files(7) });
const resultsOf = (run: { results: { name: string; passed: boolean }[] }) =>
  run.results.map((check) => [check.name.split(":")[0], check.passed]);

describe("runConversationChecks", () => {
  test("runs the steps in order, on the cheapest model and then the other, and passes", async () => {
    const fake = conversationServer();
    const names: string[] = [];
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
      announce: (name) => names.push(name),
    });
    expect(resultsOf(run)).toEqual([
      ["models", true],
      ["model switch", true],
      ["steer", true],
      ["late steers", true],
      ["commands", true],
      ["compaction", true],
      ["stop with a steer", true],
      ["attachments and a mention", true],
      ["image size", true],
    ]);
    expect(names).toHaveLength(10);
    expect(fake.calls.find((entry) => entry.method === "projects.setTrust")?.params).toEqual({
      project: "p1",
      trust: "trusted",
    });
    expect(
      fake.calls.filter((entry) => entry.method === "sessions.start").map((entry) => entry.params),
    ).toEqual([
      {
        project: "p1",
        agent: "claudecode",
        mode: "full-access",
        model: "haiku",
        thinkingLevel: "low",
      },
      { project: "p1", agent: "claudecode", mode: "full-access", model: "haiku" },
      { project: "p1", agent: "claudecode", mode: "full-access", model: "haiku" },
      { project: "p1", agent: "claudecode", mode: "full-access", model: "haiku" },
    ]);
    expect(run.notes).toContain("model haiku: Haiku 4.5; default: no; levels: low, medium");
    expect(run.notes).toContain("the first reply names: haiku");
    expect(run.notes).toContain("the second reply names: sonnet");
  });

  test("sends the prompts of the steps, the steer by steer delivery, and the mention as typed", async () => {
    const fake = conversationServer();
    await runConversationChecks(fake.client, fake.view, fixture, probes(), { timing: fast });
    const sent = fake.sent();
    expect(sent.map((params) => [params.text, params.delivery])).toEqual([
      [prompts.reply, undefined],
      [prompts.reply, undefined],
      [sleepPrompt, undefined],
      [steerText, "steer"],
      [countPrompt, undefined],
      [steerText, "steer"],
      [localCommand, "steer"],
      [sleepPrompt, undefined],
      [steerText, "steer"],
      [`${attachmentsPrompt} @"reference notes.txt"`, undefined],
      [prompts.reply, undefined],
    ]);
    expect(fake.calls.find((entry) => entry.method === "sessions.setModel")?.params).toEqual({
      session: "s1",
      model: "sonnet",
      thinkingLevel: null,
    });
    expect(fake.calls.map((entry) => entry.method)).toContain("sessions.compact");
  });

  test("uploads the red image and the file, then an image of about 4.9 MiB, and sends their ids", async () => {
    const fake = conversationServer();
    await runConversationChecks(fake.client, fake.view, fixture, probes(), { timing: fast });
    expect(fake.uploads.map((upload) => upload.name)).toEqual([
      "red-square.png",
      attachedFileName,
      "noise.png",
    ]);
    expect(fake.uploads[0]?.size).toBe(redPng().length);
    expect(fake.uploads[2]?.size).toBeGreaterThan(4.85 * 1024 * 1024);
    const withIds = fake.sent().filter((params) => params.attachments !== undefined);
    expect(withIds.map((params) => params.attachments)).toEqual([["a1", "a2"], ["a3"]]);
  });

  test("compacts the session of the steer step, once it has a context figure", async () => {
    const fake = conversationServer();
    await runConversationChecks(fake.client, fake.view, fixture, probes(), { timing: fast });
    expect(fake.calls.find((entry) => entry.method === "sessions.compact")?.params).toEqual({
      session: "s2",
    });
    expect(fake.calls.find((entry) => entry.method === "sessions.commands")?.params).toEqual({
      session: "s2",
    });
  });

  test("a listing that fails fails its step, and the rest run on the default model", async () => {
    const fake = conversationServer({ modelsFail: true });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    expect(run.results[0]).toMatchObject({ passed: false });
    expect(run.results[0]?.reason).toContain("The listing timed out");
    expect(run.results[1]).toMatchObject({ passed: false });
    expect(run.results[1]?.reason).toContain("no other model is listed");
    expect(run.results.slice(2).every((check) => check.passed)).toBe(true);
    expect(run.notes[0]).toContain("no listed model matches haiku");
    const starts = fake.calls.filter((entry) => entry.method === "sessions.start");
    expect(starts.every((entry) => !("model" in entry.params))).toBe(true);
  });

  test("starts on the default and says so when no model matches haiku", async () => {
    const models = [model("default", "Default", ["low"], true), model("opus", "Opus")];
    const fake = conversationServer({ models });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    expect(run.notes).toContain(
      "no listed model matches haiku: the steps start on Claude Code's default model",
    );
    expect(fake.calls.find((entry) => entry.method === "sessions.start")?.params).toEqual({
      project: "p1",
      agent: "claudecode",
      mode: "full-access",
    });
    expect(run.results[1]?.reason).not.toContain("no other model");
  });

  test("a turn that never settles fails its step, asks the agent to stop, and the next step runs", async () => {
    const fake = conversationServer({ hangOnText: prompts.reply });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    expect(run.results[1]).toMatchObject({ passed: false });
    expect(run.results[1]?.reason).toContain("timed out");
    expect(fake.calls.filter((entry) => entry.method === "sessions.stop").length).toBeGreaterThan(
      0,
    );
    expect(run.results.some((check) => check.name.startsWith("steer"))).toBe(true);
  });

  test("a steer that stays queued in a running turn fails the steer check", async () => {
    const fake = conversationServer({ steerStaysQueued: true });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    const steer = run.results.find((check) => check.name.startsWith("steer"));
    expect(steer?.passed).toBe(false);
  });

  test("an item after the stop fails the stop check", async () => {
    const fake = conversationServer({
      afterStop: (add) => setTimeout(() => add(agent("it ran anyway")), 5),
    });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    const stop = run.results.find((check) => check.name.startsWith("stop with a steer"));
    expect(stop?.passed).toBe(false);
    expect(stop?.reason).toContain("new item(s) after the stop");
  });

  test("waits for the figure that follows the compaction rather than reading the old one", async () => {
    const fake = conversationServer({ contextAfterSettle: true });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    expect(run.results.find((check) => check.name.startsWith("compaction"))).toMatchObject({
      passed: true,
    });
  });

  test("compares with the last figure before the compaction ended, not the one at the step's start", async () => {
    const fake = conversationServer({ figureWhileCompacting: 30_000, compactedContext: 25_000 });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    const compacted = run.results.find((check) => check.name.startsWith("compaction"));
    expect(compacted?.passed).toBe(true);
    expect(compacted?.reason).toContain("from 30000 to 25000");
  });

  test("a context figure that does not shrink fails the compaction check", async () => {
    const fake = conversationServer({ compactedContext: 20_000 });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    const compacted = run.results.find((check) => check.name.startsWith("compaction"));
    expect(compacted?.passed).toBe(false);
    expect(compacted?.reason).toContain("did not shrink");
  });

  test("an upload the server refuses fails that step with its text, and the image step still reports", async () => {
    const fake = conversationServer({ uploadFails: (name) => name === "noise.png" });
    const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: fast,
    });
    const size = run.results.find((check) => check.name.startsWith("image size"));
    expect(size).toMatchObject({ passed: false, reason: "The image is over the limit" });
    expect(run.results.find((check) => check.name.startsWith("attachments"))?.passed).toBe(true);
  });

  test("a session file that appears during the listing fails the first check", async () => {
    const fake = conversationServer();
    let calls = 0;
    const run = await runConversationChecks(
      fake.client,
      fake.view,
      fixture,
      { sessionFiles: async () => files(7 + calls++) },
      { timing: fast },
    );
    expect(run.results[0]?.passed).toBe(false);
    expect(run.results[0]?.reason).toContain("7 session file(s) before the listing and 8 after");
  });

  test("rejects when the view is aborted during a step", async () => {
    const fake = conversationServer({ hangOnText: prompts.reply });
    const running = runConversationChecks(fake.client, fake.view, fixture, probes(), {
      timing: { ...fast, turnMs: 5000 },
    });
    fake.view.abort("received SIGTERM");
    await expect(running).rejects.toThrow("stopped");
  });
});

describe("the report", () => {
  const base = {
    claudeCodeVersion: undefined,
    sdkVersion: undefined,
    results: [],
    order: "",
    reading: readRawLog([]),
    tally: tallyDropped([]),
    modes: new Map<string, number>(),
    settingSources: new Map<string, number>(),
    controlRequests: new Map<string, number>(),
    notes: [],
  };

  test("prints what the conversation steps showed under its own heading", () => {
    const text = formatReport({
      ...base,
      conversation: ["model haiku: Haiku", "the steer priority: next"],
    });
    expect(text.join("\n")).toContain(
      "What the conversation steps showed:\n  model haiku: Haiku\n  the steer priority: next",
    );
  });

  test("leaves the heading out when there is nothing to show", () => {
    expect(formatReport(base).join("\n")).not.toContain("conversation steps");
    expect(formatReport({ ...base, conversation: [] }).join("\n")).not.toContain(
      "conversation steps",
    );
  });

  test("does not count a command list or an echoed message as dropped", () => {
    const messages: LoggedMessage[] = [
      { session: "s1", message: { type: "system", subtype: "commands_changed", commands: [] } },
      {
        session: "s1",
        message: {
          type: "stream_event",
          event: { type: "message_start", message: { id: "m1", model: "x" } },
          user_message_uuids: ["u1"],
        },
      },
      { session: "s1", message: { type: "mystery" } },
    ];
    expect([...tallyDropped(messages).dropped]).toEqual([["mystery", 1]]);
  });
});

test("choosing one model covers every Claude Code conversation without attempting a switch", async () => {
  const fake = conversationServer({}, "sonnet");
  const run = await runConversationChecks(fake.client, fake.view, fixture, probes(), {
    timing: fast,
  });
  expect(run.notes.join(" ")).toContain("skipped: one model chosen");
  expect(fake.calls.some((c) => c.method === "sessions.setModel")).toBe(false);
  expect(
    fake.calls.filter((c) => c.method === "sessions.start").map((c) => c.params.model),
  ).toEqual(["sonnet", "sonnet", "sonnet"]);
});

test("Claude Code reuses the first model listing and its file counts", async () => {
  const fake = conversationServer({}, "sonnet");
  const listing = await observeModels(fake.client, probes().sessionFiles);
  const run = await runConversationChecks(
    fake.client,
    fake.view,
    fixture,
    {
      listing,
      sessionFiles: async () => {
        throw new Error("Counted twice");
      },
    },
    { timing: fast },
  );
  expect(run.results[0]).toEqual(listing.check);
  expect(fake.calls.filter((c) => c.method === "agents.models")).toHaveLength(1);
});
