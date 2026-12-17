import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { describe, expect, test } from "vite-plus/test";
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
import { CheckView, prompts, type CheckResult } from "./claude-code-check.ts";
import {
  attachedFileName,
  attachedWord,
  attachmentsPrompt,
  checkAttachments,
  checkCommandList,
  checkCompaction,
  checkImageSize,
  checkLateSteer,
  checkModels,
  checkModelSwitch,
  checkSteer,
  checkStopWithSteer,
  countPrompt,
  countSessionFiles,
  localCommand,
  mentionedFileName,
  mentionedWord,
  noisePng,
  observeModels,
  observeQuiet,
  pickModels,
  redPng,
  runConversationChecks,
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

const verdict = (checked: CheckResult, passed: boolean, ...reasons: string[]) => {
  expect(checked.passed, checked.reason).toBe(passed);
  for (const reason of reasons) expect(checked.reason).toContain(reason);
};

function pngChunks(bytes: Buffer) {
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const found: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const data = bytes.subarray(at + 8, at + 8 + length);
    expect(bytes.readUInt32BE(at + 8 + length)).toBe(
      crc32(bytes.subarray(at + 4, at + 8 + length)),
    );
    found.push({ type: bytes.subarray(at + 4, at + 8).toString("ascii"), data });
    at += length + 12;
  }
  expect(found.map((chunk) => chunk.type)).toEqual(["IHDR", "IDAT", "IEND"]);
  const [header, data] = found.map((chunk) => chunk.data);
  if (!header || !data) throw new Error("no header or data chunk");
  return {
    width: header.readUInt32BE(0),
    height: header.readUInt32BE(4),
    format: [...header.subarray(8)],
    raw: inflateSync(data),
  };
}

test("the images are valid PNGs: 2 by 2 red pixels, and noise under 5 MiB and close to 4.9 MiB", () => {
  expect(pngChunks(redPng())).toEqual({
    width: 2,
    height: 2,
    format: [8, 2, 0, 0, 0],
    raw: Buffer.from([0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0]),
  });
  const noise = noisePng();
  expect(noise.length).toBeLessThan(5 * 1024 * 1024);
  expect(noise.length).toBeGreaterThan(4.85 * 1024 * 1024);
  const { width, height, raw } = pngChunks(noise);
  expect(raw.length).toBe(height * (width * 3 + 1));
  expect(noise.length).toBeGreaterThanOrEqual(width * height * 3);
});

test("the words the reply must hold are in no name or prompt", () => {
  const visible = [attachedFileName, mentionedFileName, attachmentsPrompt, "red-square.png"];
  for (const word of [attachedWord, mentionedWord]) {
    expect(visible.some((text) => text.toLowerCase().includes(word.toLowerCase()))).toBe(false);
  }
});

test("counts Claude Code's session files at any depth, and says when it stopped at a bound", async () => {
  const root = await mkdtemp(join(tmpdir(), "ws-count-"));
  try {
    for (const path of [
      "a/one.jsonl",
      "a/one/subagents/agent-x.jsonl",
      "b/two.jsonl",
      "top.jsonl",
      "b/notes.txt",
    ]) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), "{}\n");
    }
    expect(await countSessionFiles(root)).toEqual(files(4));
    expect(await countSessionFiles(join(root, "missing"))).toEqual(files(0));
    const bounded = await countSessionFiles(root, { entries: 2 });
    expect(bounded.truncated).toBe(true);
    expect(bounded.count).toBeLessThanOrEqual(2);
    expect(await countSessionFiles(join(root, "a"), { depth: 1 })).toEqual(files(1, true));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the model list check needs a model, at most one default and no new session file", () => {
  const check = (models: AgentModel[], before = files(3), after = before) =>
    checkModels({ models, before, after });
  verdict(check(listed), true, "3 model(s), 1 default");
  verdict(check([model("haiku", "Haiku")]), true);
  verdict(check([]), false, "no model is listed");
  verdict(
    check([model("a", "A", [], true), model("b", "B", [], true)]),
    false,
    "2 models are marked default",
  );
  verdict(
    check(listed, files(3), files(4)),
    false,
    "3 session file(s) before the listing and 4 after it",
  );
  verdict(check(listed, files(3, true)), false, "too large to count");
});

const haiku = model("haiku", "Haiku");
const opus = model("opus", "Opus");
const sonnet = model("sonnet", "Sonnet");
const claudeHaiku = model("m1", "Claude Haiku");
const claudeSonnet = model("m2", "Claude Sonnet");
const mediumHaiku = model("haiku", "Haiku", ["medium"]);
const lowDefault = model("default", "Default", ["low"], true);
const sonnetDefault = model("default", "Sonnet (default)", [], true);
const plainDefault = model("default", "Default", [], true);
test.each<[AgentModel[], AgentModel | undefined, string | undefined, AgentModel | undefined]>([
  [listed, listed[1], "low", listed[2]],
  [[claudeHaiku, claudeSonnet], claudeHaiku, undefined, claudeSonnet],
  [[mediumHaiku, opus], mediumHaiku, undefined, opus],
  [[lowDefault, opus], undefined, undefined, opus],
  [[haiku, opus, sonnet], haiku, undefined, sonnet],
  [[sonnetDefault, opus], undefined, undefined, opus],
  [[sonnetDefault], undefined, undefined, undefined],
  [[haiku, plainDefault, opus], haiku, undefined, opus],
  [[haiku], haiku, undefined, undefined],
  [[], undefined, undefined, undefined],
])(
  "picks haiku at low to start on, and another model but the default to switch to %#",
  (models, cheap, level, other) => {
    expect(pickModels(models)).toEqual({ cheap, level, other });
  },
);

test("the model switch check needs both replies, the stored choices and two models", () => {
  const turn = (model: string | null, text = "ok") => ({
    items: [agent(text, model)],
    state: "done" as SessionState,
  });
  const good: ModelSwitchObservation = {
    startedWith: { model: "haiku", thinkingLevel: "low" },
    switchedTo: { model: "sonnet", thinkingLevel: null },
    storedAtStart: { model: "haiku", thinkingLevel: "low" },
    storedAfterSwitch: { model: "sonnet", thinkingLevel: null },
    first: turn("claude-haiku"),
    second: turn("claude-sonnet"),
  };
  verdict(checkModelSwitch(good), true);
  verdict(checkModelSwitch({ ...good, first: turn(null), second: turn(null) }), true);
  for (const which of ["first", "second"] as const) {
    verdict(
      checkModelSwitch({ ...good, [which]: turn("x", "no") }),
      false,
      `in the ${which} reply`,
    );
  }
  verdict(
    checkModelSwitch({ ...good, second: { items: [agent("ok", "x")], state: "error" } }),
    false,
    "the state was error",
  );
  verdict(
    checkModelSwitch({ ...good, storedAtStart: { model: "haiku", thinkingLevel: null } }),
    false,
    "started on haiku at the default level, not haiku at low",
  );
  for (const stored of [
    { model: "haiku", thinkingLevel: "low" },
    { model: "sonnet", thinkingLevel: "low" },
    undefined,
  ]) {
    verdict(checkModelSwitch({ ...good, storedAfterSwitch: stored }), false, "after the switch");
  }
  verdict(
    checkModelSwitch({ ...good, second: turn("claude-haiku") }),
    false,
    "both replies name claude-haiku",
  );
});

test("the steer check needs the steer between tool items, blue after it, and a normal end", () => {
  const prompt = user(sleepPrompt);
  const good = [prompt, command(), user(steerText), command(), agent("done, blue")];
  verdict(checkSteer(good, "done"), true);
  verdict(
    checkSteer([prompt, command(), command(), agent("blue")], "done"),
    false,
    "no user item holds the steer",
  );
  verdict(
    checkSteer([prompt, user(steerText), command(), agent("blue")], "done"),
    false,
    "no tool item before",
  );
  verdict(
    checkSteer([prompt, command(), user(steerText), agent("blue")], "done"),
    false,
    "no tool item after",
  );
  verdict(
    checkSteer([prompt, command(), user(steerText), command(), agent("done")], "done"),
    false,
    "no agent item holding blue",
  );
  verdict(
    checkSteer(
      [prompt, command(), agent("blue"), user(steerText), command(), agent("done")],
      "done",
    ),
    false,
  );
  verdict(checkSteer([...good, turnEnd("interrupted")], "done"), false, "did not end normally");
  verdict(checkSteer(good, "error"), false, "the state was error");
});

test("the stop with a steer check needs a stopped turn, the steer queued as a follow-up and quiet", () => {
  const entry = (kind: string, text = steerText): QueueEntry => ({ id: "q1", kind, text, at: 0 });
  const good: StopWithSteerObservation = {
    items: [user(sleepPrompt), command(), turnEnd("stopped")],
    state: "stopped",
    queue: [entry("follow-up")],
    quiet: { newItems: 0, active: false },
  };
  verdict(checkStopWithSteer(good), true);
  verdict(
    checkStopWithSteer({ ...good, items: [user(sleepPrompt)] }),
    false,
    "no turn end with the outcome stopped",
  );
  verdict(checkStopWithSteer({ ...good, state: "done" }), false, "the state was done");
  verdict(
    checkStopWithSteer({ ...good, queue: [entry("follow-up", "other")] }),
    false,
    "not in the queue",
  );
  verdict(
    checkStopWithSteer({ ...good, queue: [entry("steer")] }),
    false,
    "a steer entry, not a follow-up",
  );
  verdict(
    checkStopWithSteer({ ...good, items: [...good.items, user(steerText)] }),
    false,
    "a user item holds the steer",
  );
  verdict(
    checkStopWithSteer({ ...good, quiet: { newItems: 2, active: false } }),
    false,
    "2 new item(s) after the stop",
  );
  verdict(
    checkStopWithSteer({ ...good, quiet: { newItems: 0, active: true } }),
    false,
    "worked again",
  );
});

test("the late steer check needs a reply to the steer and the command's output, in one turn", () => {
  const items = [agent("1"), user(steerText), agent("blue"), user(localCommand), agent("used")];
  const without = (index: number) => items.filter((_, at) => at !== index);
  verdict(checkLateSteer(items, "done"), true);
  verdict(checkLateSteer(without(1), "done"), false, "no user item holds the steer");
  verdict(checkLateSteer(without(2), "done"), false, "no agent item holding blue");
  verdict(checkLateSteer(without(3), "done"), false, "no user item holds /context");
  verdict(checkLateSteer(without(4), "done"), false, "no agent item after /context");
  verdict(checkLateSteer([...items, turnEnd("interrupted")], "done"), false);
  verdict(checkLateSteer(items, "working"), false);
});

test("the command list must be known and hold compact", () => {
  const listing = (name: string, known = true) => ({
    known,
    commands: [{ name, description: null, hint: null }],
  });
  verdict(checkCommandList(listing("compact")), true);
  verdict(checkCommandList(listing("clear")), false, "none is compact");
  verdict(checkCommandList(listing("compact", false)), false, "no list of commands");
  verdict(checkCommandList(undefined), false);
});

test("the compaction check needs a manual compaction done with tokens and a smaller context", () => {
  const context = (used: number): SessionContext => ({ used, limit: 200_000 });
  const good: CompactionObservation = {
    items: [compaction()],
    state: "done",
    contextBefore: context(12_000),
    contextAfter: context(5_000),
  };
  const with_ = (patch: Parameters<typeof compaction>[0]) => ({
    ...good,
    items: [compaction(patch)],
  });
  verdict(checkCompaction(good), true, "9000 to 3000 tokens");
  verdict(checkCompaction({ ...good, items: [] }), false, "no compaction item");
  verdict(
    checkCompaction(with_({ status: "failed", error: "Not enough messages" })),
    false,
    "the compaction item is failed: Not enough messages",
  );
  verdict(checkCompaction(with_({ status: "running" })), false, "is running");
  verdict(checkCompaction(with_({ trigger: "auto" })), false, "trigger is auto");
  verdict(checkCompaction(with_({ tokensBefore: null })), false, "no tokensBefore");
  verdict(checkCompaction(with_({ tokensAfter: null })), false, "no tokensAfter");
  verdict(checkCompaction({ ...good, contextBefore: null }), false, "no context figure before");
  verdict(checkCompaction({ ...good, contextAfter: undefined }), false, "no context figure after");
  for (const after of [12_000, 13_000]) {
    verdict(
      checkCompaction({ ...good, contextAfter: context(after) }),
      false,
      `did not shrink: 12000 then ${after}`,
    );
  }
  verdict(checkCompaction({ ...good, state: "error" }), false, "the state was error");
});

test("the attachment check needs red as a word and both file words; the image check needs ok", () => {
  verdict(
    checkAttachments([agent(`Red, ${attachedWord.toUpperCase()} and ${mentionedWord}.`)], "done"),
    true,
  );
  const text = `red ${attachedWord} ${mentionedWord}`;
  for (const [missing, label] of [
    ["red", "the colour red"],
    [attachedWord, attachedWord],
    [mentionedWord, mentionedWord],
  ] as const) {
    verdict(
      checkAttachments([agent(text.replace(missing, "x"))], "done"),
      false,
      `does not hold ${label}`,
    );
  }
  verdict(
    checkAttachments([agent(`bored ${attachedWord} ${mentionedWord}`)], "done"),
    false,
    "the colour red",
  );
  verdict(checkAttachments([agent(text)], "error"), false);
  const failed = item({
    kind: "turn-end",
    outcome: "failed",
    error: "Image too large",
  } as ItemContent);
  verdict(checkImageSize([failed], "error", 5_000_000), false, "the turn failed: Image too large");
  expect(checkImageSize([agent("OK.")], "done", 5_138_022)).toMatchObject({
    passed: true,
    name: "image size: 4.90 MiB",
  });
  verdict(
    checkImageSize([agent("I see noise")], "done", 5_138_022),
    false,
    "no agent item holding the word ok",
  );
});

const sessionEntity = (seq: number, state: SessionState): Entity => ({
  kind: "session",
  id: "s1",
  seq,
  data: { project: "p", agent: "claudecode", title: "", state, created: 0, lastActivity: 0 },
});

test.each<[string, (view: CheckView) => void, { newItems: number; active: boolean }]>([
  [
    "an item added after the baseline",
    (view) => view.applyItems([agent("late")]),
    { newItems: 1, active: false },
  ],
  [
    "a session that works again",
    (view) => view.applyEntities([sessionEntity(2, "working")]),
    { newItems: 0, active: true },
  ],
  [
    "a session that worked and stopped between two looks",
    (view) => {
      view.applyEntities([sessionEntity(2, "needs-you")]);
      view.applyEntities([sessionEntity(3, "stopped")]);
    },
    { newItems: 0, active: true },
  ],
])("watching a stopped session sees %s at once", async (_, change, seen) => {
  const view = new CheckView();
  view.watch("s1");
  view.applyEntities([sessionEntity(1, "stopped")]);
  const watching = observeQuiet(view, 5000, view.highestSeq);
  change(view);
  expect(await watching).toEqual(seen);
});

interface Call {
  method: string;
  params: Record<string, unknown>;
}

interface Scenario {
  models?: AgentModel[];
  modelsFail?: boolean;
  compactedContext?: number;
  contextAfterSettle?: boolean;
  figureWhileCompacting?: number;
}

interface HeldSession {
  model: string | null;
  thinkingLevel: string | null;
  state: SessionState;
  context: SessionContext | null;
  queue: QueueEntry[];
  tools: number;
  turns: number;
  counting: boolean;
}

function conversationServer(scenario: Scenario = {}, chosen?: string) {
  const view = new CheckView(chosen);
  const calls: Call[] = [];
  const uploads: { name: string; size: number }[] = [];
  const sessions = new Map<string, HeldSession>();
  let seq = 1;
  let sleepTurns = 0;
  const publish = (id: string) => {
    const held = sessions.get(id);
    if (!held) return;
    const { model, thinkingLevel, state, context, queue } = held;
    view.applyEntities([
      {
        kind: "session",
        id,
        seq: ++seq,
        data: {
          project: "p1",
          agent: "claudecode",
          title: "",
          state,
          created: 0,
          lastActivity: 0,
          model,
          thinkingLevel,
          context,
          queue: { count: queue.length, version: 0 },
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
        const created = `s${sessions.size + 1}`;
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
          } else if (held.tools > 0) {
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
      case "sessions.compact": {
        if (held) held.state = "working";
        publish(id);
        const compacted = () => {
          add(compaction());
          finish(
            id,
            "done",
            scenario.contextAfterSettle ? undefined : (scenario.compactedContext ?? 4_000),
          );
        };
        const figure = (used: number) => () => {
          if (held) held.context = { used, limit: 200_000 };
          publish(id);
        };
        if (scenario.figureWhileCompacting !== undefined) {
          setTimeout(figure(scenario.figureWhileCompacting), 5);
          setTimeout(compacted, 10);
        } else {
          compacted();
          if (scenario.contextAfterSettle) setTimeout(figure(4_000), 5);
        }
        return {};
      }
      case "sessions.stop":
        if (held?.state === "working") {
          add(turnEnd("stopped"));
          held.queue = held.queue.map((entry) => ({ ...entry, kind: "follow-up" }));
          finish(id, "stopped");
        }
        return {};
      case "sessions.queue":
        return { entries: held?.queue ?? [] };
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  const upload = async (file: { name: string; bytes: Uint8Array }) => {
    uploads.push({ name: file.name, size: file.bytes.length });
    const kind = file.name.endsWith(".png") ? "image" : "file";
    return {
      attachment: {
        id: `a${uploads.length}`,
        kind,
        name: file.name,
        size: file.bytes.length,
        mediaType: null,
      },
    };
  };
  const client = { call, upload } as unknown as Pick<ClientConnection, "call" | "upload">;
  const called = (method: string) =>
    calls.filter((entry) => entry.method === method).map((entry) => entry.params);
  return { client, view, uploads, called };
}

const fast = { turnMs: 50, stopMs: 50, quietMs: 20, contextMs: 50 };
const fixture = { project: "/conversation" };
const probes = () => ({ sessionFiles: async () => files(7) });
const run = (fake: ReturnType<typeof conversationServer>, announce?: (name: string) => void) =>
  runConversationChecks(fake.client, fake.view, fixture, probes(), { timing: fast, announce });
const named = (results: CheckResult[], prefix: string) =>
  results.find((check) => check.name.startsWith(prefix));

describe("runConversationChecks", () => {
  test("runs the steps in order with their prompts and files, on the cheapest model and then the other, and passes", async () => {
    const fake = conversationServer();
    const names: string[] = [];
    const { results, notes } = await run(fake, (name) => names.push(name));
    expect(results.map((check) => [check.name.split(":")[0], check.passed])).toEqual([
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
    expect(fake.called("projects.setTrust")).toEqual([{ project: "p1", trust: "trusted" }]);
    const start = { project: "p1", agent: "claudecode", mode: "full-access", model: "haiku" };
    expect(fake.called("sessions.start")).toEqual([
      { ...start, thinkingLevel: "low" },
      start,
      start,
      start,
    ]);
    expect(fake.called("sessions.setModel")).toEqual([
      { session: "s1", model: "sonnet", thinkingLevel: null },
    ]);
    expect(fake.called("sessions.send").map((params) => [params.text, params.delivery])).toEqual([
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
    expect(fake.called("sessions.commands")).toEqual([{ session: "s2" }]);
    expect(fake.called("sessions.compact")).toEqual([{ session: "s2" }]);
    expect(fake.uploads.map((upload) => upload.name)).toEqual([
      "red-square.png",
      attachedFileName,
      "noise.png",
    ]);
    expect(fake.uploads[0]?.size).toBe(redPng().length);
    expect(fake.uploads[2]?.size).toBeGreaterThan(4.85 * 1024 * 1024);
    expect(
      fake
        .called("sessions.send")
        .flatMap((params) => (params.attachments ? [params.attachments] : [])),
    ).toEqual([["a1", "a2"], ["a3"]]);
    expect(notes).toContain("model haiku: Haiku 4.5; default: no; levels: low, medium");
    expect(notes).toContain("the first reply names: haiku");
    expect(notes).toContain("the second reply names: sonnet");
  });

  test("a listing that fails fails its step, and the rest run on the default model", async () => {
    const fake = conversationServer({ modelsFail: true });
    const { results, notes } = await run(fake);
    verdict(results[0]!, false, "The listing timed out");
    verdict(results[1]!, false, "no other model is listed");
    expect(results.slice(2).every((check) => check.passed)).toBe(true);
    expect(notes[0]).toContain("no listed model matches haiku");
    expect(fake.called("sessions.start").every((params) => !("model" in params))).toBe(true);
  });

  test("waits for the figure that follows the compaction rather than reading the old one", async () => {
    const { results } = await run(conversationServer({ contextAfterSettle: true }));
    verdict(named(results, "compaction")!, true);
  });

  test("compares with the last figure before the compaction ended, not the one at the step's start", async () => {
    const fake = conversationServer({ figureWhileCompacting: 30_000, compactedContext: 25_000 });
    const { results } = await run(fake);
    verdict(named(results, "compaction")!, true, "from 30000 to 25000");
  });

  test("with one model chosen, every session runs on it and no switch is tried", async () => {
    const fake = conversationServer({}, "sonnet");
    const { notes } = await run(fake);
    expect(notes.join(" ")).toContain("skipped: one model chosen");
    expect(fake.called("sessions.setModel")).toEqual([]);
    expect(fake.called("sessions.start").map((params) => params.model)).toEqual([
      "sonnet",
      "sonnet",
      "sonnet",
    ]);
  });

  test("reuses a listing made before, and does not count the session files again", async () => {
    const fake = conversationServer({}, "sonnet");
    const listing = await observeModels(fake.client, probes().sessionFiles);
    const sessionFiles = async () => {
      throw new Error("Counted twice");
    };
    const { results } = await runConversationChecks(
      fake.client,
      fake.view,
      fixture,
      { listing, sessionFiles },
      { timing: fast },
    );
    expect(results[0]).toEqual(listing.check);
    expect(fake.called("agents.models")).toHaveLength(1);
  });
});
