import { plainText } from "./clean-text.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterAttachment, AdapterEvent } from "./adapter.ts";
import { AgentModels } from "./agent-models.ts";
import { codexAdapter } from "./codex.ts";
import { codexInput, readSkills } from "./codex-input.ts";
import { CodexMapping } from "./codex-mapping.ts";
import { readModel, readModels } from "./codex-models.ts";
import { CodexAnswerError, maxCodexLine } from "./codex-rpc.ts";
import { CodexSteers } from "./codex-steers.ts";
import { jsonBytes } from "./item-size.ts";
import { TestClock } from "./test-sessions.ts";
import { codexStandIn, codexStandInVersion } from "./test-setups.ts";

const hearing = { images: true, audio: true };

const roots: string[] = [];
function folder() {
  const root = mkdtempSync(join(tmpdir(), "cx-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "future", "a", "b"];
const row = {
  model: "abc",
  id: "wrong",
  displayName: "title\n",
  description: "test\t",
  isDefault: true,
  defaultReasoningEffort: "high",
  supportedReasoningEfforts: ["", "x".repeat(33), "bad\n", null, "none", ...efforts, "extra"].map(
    (reasoningEffort) => ({ reasoningEffort }),
  ),
};

describe("model list", () => {
  test("maps the wire model and levels in order, without shortening identifiers", () => {
    const mapped = readModel(row, plainText);
    expect(mapped?.listed).toEqual({
      id: "abc",
      name: "title ",
      description: "test ",
      default: true,
      defaultThinkingLevel: "high",
      thinkingLevels: [
        "None",
        "Minimal",
        "Low",
        "Medium",
        "High",
        "Extra high",
        "Max",
        "future",
        "a",
        "b",
      ].map((name, index) => ({ id: efforts[index], name })),
    });
    for (const model of ["", "a".repeat(101), "a\t", "α", false])
      expect(readModel({ ...row, model }, plainText)).toBeUndefined();
    expect(readModel({ ...row, hidden: true }, plainText)).toBeUndefined();
    expect(
      readModel(
        { model: "abc", defaultReasoningEffort: "other", inputModalities: ["text"] },
        plainText,
      ),
    ).toEqual({
      listed: {
        id: "abc",
        name: "abc",
        description: null,
        default: false,
        defaultThinkingLevel: null,
        thinkingLevels: [],
      },
      images: false,
      audio: false,
      effort: "other",
    });
    expect(
      readModel({ model: "ear", inputModalities: ["text", "image", "audio"] }, plainText),
    ).toMatchObject({
      listed: { id: "ear", audio: true },
      images: true,
      audio: true,
    });
  });
  test("bounds pages, names, descriptions and the largest visible list", async () => {
    const big = {
      ...row,
      model: "x".repeat(100),
      displayName: "😀".repeat(201),
      description: "😀".repeat(1001),
    };
    const response = { data: Array(101).fill(big), nextCursor: "more" };
    expect(jsonBytes(response)).toBeLessThan(maxCodexLine);
    const models = await readModels(async () => response, plainText);
    expect(models).toHaveLength(100);
    expect(Array.from(models[0]!.listed.name)).toHaveLength(200);
    expect(Array.from(models[0]!.listed.description!)).toHaveLength(1000);
    let calls = 0;
    await readModels(async (params) => {
      expect(params.limit).toBe(100);
      if (calls > 0) expect(params.cursor).toBe(String(calls));
      return { data: [], nextCursor: String(++calls) };
    }, plainText);
    expect(calls).toBe(100);
  });
  test("rejects invalid pages, repeated cursors and a cursor past 4096 characters before another request, and accepts 4096", async () => {
    for (const response of [{}, { data: [], nextCursor: 1 }, { data: [], nextCursor: "repeat" }])
      await expect(readModels(async () => response, plainText)).rejects.toThrow();
    let calls = 0;
    await expect(
      readModels(
        async () => ({ data: [], nextCursor: ++calls === 1 ? "x".repeat(4097) : null }),
        plainText,
      ),
    ).rejects.toThrow("cursor");
    expect(calls).toBe(1);
    const cursor = "x".repeat(4096);
    const result = await readModels(
      async (params) =>
        params.cursor === cursor
          ? { data: [row], nextCursor: null }
          : { data: [], nextCursor: cursor },
      plainText,
    );
    expect(result).toHaveLength(1);
  });
  test("removes the process and its working folder when the listing hangs past its limit", async () => {
    const home = folder();
    const state = join(home, ".codex-stand-in");
    mkdirSync(state);
    writeFileSync(join(state, "start"), "hang-models");
    const clock = new TestClock();
    const adapter = codexAdapter({ locate: () => codexStandIn(codexStandInVersion), clock });
    const models = new AgentModels({
      check: async () => ({ state: "ready", version: codexStandInVersion }),
      environment: async () => ({ HOME: home }),
      clock,
      log: () => {},
    });
    const result = models.list(adapter).catch((error: unknown) => error);
    const listing = join(state, "listings");
    await vi.waitFor(
      () => {
        expect(readFileSync(listing, "utf8").endsWith("\n")).toBe(true);
      },
      { timeout: 10000, interval: 5 },
    );
    const record = JSON.parse(readFileSync(listing, "utf8")) as { pid: number; folder: string };
    clock.advance(30000);
    expect(await result).toMatchObject({ code: "timed_out" });
    await vi.waitFor(() => expect(existsSync(record.folder)).toBe(false), {
      timeout: 10000,
      interval: 5,
    });
    expect(() => process.kill(record.pid, 0)).toThrow();
  });
});

const skill = { enabled: true, name: "review", path: "/exact/path", description: "" };
const skills = (entries: unknown[]) =>
  readSkills(
    {
      data: [
        { cwd: "other", skills: [skill] },
        { cwd: "here", skills: entries },
      ],
    },
    "here",
    plainText,
    () => {},
  );
describe("skill inputs", () => {
  test("takes only the matching folder's first 500 unique enabled commands with usable paths", () => {
    const path = "/" + "é".repeat(2047) + "a";
    const entries = Array.from({ length: 501 }, (_, index) => ({
      ...skill,
      name: "x" + index,
      path,
      description: "😀".repeat(1001),
    }));
    const invalid = [
      ...["a b", "/x", "x\0", "😀".repeat(101), ""].map((name) => ({ ...skill, name })),
      ...["x", "/bad\0", path + "a", null].map((path) => ({ ...skill, path })),
      { ...skill, enabled: false },
    ];
    const { commands, paths } = skills([
      ...invalid,
      skill,
      { ...skill, path: "/second" },
      ...entries,
    ]);
    expect(commands).toHaveLength(500);
    expect(paths.size).toBe(500);
    expect(commands[0]).toEqual({ name: "review", description: null, hint: null, skill: true });
    expect(paths.get("review")).toBe(skill.path);
    expect(paths.get("x498")).toBe(path);
    expect(Array.from(commands[1]!.description!)).toHaveLength(1000);
    expect(jsonBytes({ data: [{ skills: entries }] })).toBeLessThan(maxCodexLine);
    expect(skills([]).commands).toEqual([]);
    expect(() => readSkills({ data: [] }, "here", plainText, () => {})).toThrow();
  });
  test("only the new message can call a skill", async () => {
    const { paths } = skills([skill]);
    const context = "Earlier: use /review here.\n\n";
    expect(await codexInput("Continue", [], paths, hearing, context)).toEqual([
      { type: "text", text: context + "Continue", text_elements: [] },
    ]);
    expect(await codexInput("/review", [], paths, hearing, context)).toEqual([
      { type: "text", text: context + "$review", text_elements: [] },
      { type: "skill", name: "review", path: skill.path },
    ]);
  });
  test("a skill is called wherever a word can start, once, and a mention survives", async () => {
    const { paths } = skills([skill]);
    expect(await codexInput("/review  @file", [], paths, hearing)).toEqual([
      { type: "text", text: "$review  @file", text_elements: [] },
      { type: "skill", name: "review", path: skill.path },
    ]);
    expect(await codexInput("Do\n/review and /review", [], paths, hearing)).toEqual([
      { type: "text", text: "Do\n$review and $review", text_elements: [] },
      { type: "skill", name: "review", path: skill.path },
    ]);
    for (const text of ["/reviewed  @file", "src/review", "/review/x", "/other"])
      expect(await codexInput(text, [], paths, hearing)).toEqual([
        { type: "text", text, text_elements: [] },
      ]);
  });
});

test("a recording goes as local audio, only to a model whose list says it hears", async () => {
  const path = join(folder(), "recording");
  writeFileSync(path, "RIFF");
  const recording: AdapterAttachment = {
    kind: "audio",
    name: "Recording.wav",
    size: 4,
    mediaType: "audio/wav",
    path,
  };
  expect(await codexInput("Listen", [recording], new Map(), hearing)).toEqual([
    { type: "text", text: "Listen", text_elements: [] },
    { type: "localAudio", path },
  ]);
  for (const model of [undefined, { images: true, audio: false }])
    await expect(codexInput("", [recording], new Map(), model)).rejects.toThrow(
      "The selected Codex model cannot hear the recording Recording.wav",
    );
});

test("images are paths only, with no empty text block, and unavailable attachments are errors", async () => {
  const path = join(folder(), "stored");
  const image: AdapterAttachment = {
    kind: "image",
    name: "picture.png",
    size: 5242880,
    mediaType: "image/png",
    path,
  };
  const input = (attachments: AdapterAttachment[], images = true) =>
    codexInput("", attachments, new Map(), { images, audio: false });
  await expect(input([image])).rejects.toThrow(image.name);
  await expect(input([{ ...image, kind: "file" }])).rejects.toThrow(image.name);
  await expect(input([{ ...image, path: "relative" }])).rejects.toThrow(image.name);
  writeFileSync(path, "png");
  await expect(input([image], false)).rejects.toThrow(image.name);
  expect(await input([image])).toEqual([{ type: "localImage", path }]);
  const largest = await codexInput("\0".repeat(100000), Array(10).fill(image), new Map(), hearing);
  expect(largest).toHaveLength(11);
  expect(jsonBytes({ method: "turn/steer", params: { input: largest } })).toBeLessThan(
    maxCodexLine,
  );
});

function steering() {
  const prepared: string[] = [];
  const refused: string[] = [];
  const pending = new Set<string>();
  const held: string[] = [];
  const taken: string[] = [];
  const ends: string[] = [];
  const writes: {
    id: string;
    resolve: (answer: unknown) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const steers = new CodexSteers({
    validateSkills: async (text) => {
      if (text === "bad") throw new Error();
    },
    input: async (m) => {
      prepared.push(m.key);
      return [];
    },
    send: (turn, id, _input, beforeWrite) => {
      beforeWrite();
      expect(turn).toBe("turn");
      return new Promise((resolve, reject) => writes.push({ id, resolve, reject }));
    },
    pending: (key, value) => {
      if (value) pending.add(key);
      else pending.delete(key);
    },
    taken: (key) => taken.push(key),
    end: (event) => {
      held.push(...pending);
      ends.push(event.outcome);
    },
    refused: (key) => refused.push(key),
    failed: () => ends.push("failed"),
  });
  return { steers, pending, held, taken, ends, writes, refused, prepared };
}
const soon = { interval: 1 };
describe("steering", () => {
  test("waiting validation finishes before the turn ends without sending another steer", async () => {
    const { steers, ends, writes, refused, prepared } = steering();
    steers.start("turn");
    steers.add("first", "good", []);
    await vi.waitFor(() => expect(writes).toHaveLength(1), soon);
    steers.add("next", "bad", []);
    steers.add("later", "good", []);
    steers.receipt(writes[0]!.id);
    steers.end({ outcome: "done" });
    writes[0]!.resolve({ turnId: "turn" });
    await vi.waitFor(() => expect(ends).toEqual(["done"]), soon);
    expect(refused).toEqual(["next"]);
    expect(prepared).toEqual(["first"]);
    expect(writes).toHaveLength(1);
  });

  test.each(["before", "after"])(
    "a refusal %s interrupted completion leaves no held message",
    async (order) => {
      const { steers, pending, held, ends, writes } = steering();
      steers.start("turn");
      steers.add("a", "correction", []);
      await vi.waitFor(() => expect(writes).toHaveLength(1), soon);
      expect([...pending]).toEqual(["a"]);
      steers.stop();
      if (order === "after") steers.end({ outcome: "interrupted" });
      writes[0]!.reject(new CodexAnswerError("too late"));
      if (order === "before") steers.end({ outcome: "interrupted" });
      await vi.waitFor(() => expect(ends).toEqual(["interrupted"]), soon);
      expect(held).toEqual([]);
    },
  );
  test("holds twenty until the id, writes serially, and takes identical messages once before replies", async () => {
    const { steers, taken, ends, writes } = steering();
    for (let i = 0; i < 21; i++) steers.add(String(i), "same", []);
    expect(writes).toHaveLength(0);
    steers.start("turn");
    for (let i = 0; i < 20; i++) {
      await vi.waitFor(() => expect(writes).toHaveLength(i + 1), soon);
      const { id, resolve } = writes[i]!;
      steers.receipt("original");
      steers.receipt(id);
      steers.receipt(id);
      resolve({ turnId: "turn" });
    }
    steers.add("new", "same", []);
    await vi.waitFor(() => expect(writes).toHaveLength(21), soon);
    const last = writes[20]!;
    steers.receipt(last.id);
    last.resolve({ turnId: "turn" });
    steers.end({ outcome: "done" });
    await vi.waitFor(() => expect(ends).toEqual(["done"]), soon);
    expect(taken).toEqual([...Array.from({ length: 20 }, (_, i) => String(i)), "new"]);
  });
  test.each(["wrong", "refused", "stop"])("resolves an end racing a %s reply", async (mode) => {
    const { steers, pending, taken, ends, writes } = steering();
    steers.start("turn");
    steers.add("a", "bad", []);
    steers.add("b", "good", []);
    steers.add("c", "later", []);
    await vi.waitFor(() => expect(writes).toHaveLength(1), soon);
    expect([...pending]).toEqual(["b"]);
    if (mode === "stop") steers.stop();
    steers.end({ outcome: mode === "stop" ? "interrupted" : "done" });
    if (mode !== "stop") expect(ends).toEqual([]);
    const write = writes[0]!;
    if (mode === "refused") write.reject(new CodexAnswerError("too late"));
    else write.resolve({ turnId: mode === "wrong" ? "other" : "turn" });
    const outcome = { wrong: "failed", refused: "done", stop: "interrupted" }[mode];
    await vi.waitFor(() => expect(ends).toEqual([outcome]), soon);
    expect([...pending]).toEqual(mode === "refused" ? [] : ["b"]);
    expect(writes).toHaveLength(1);
    expect(taken).toEqual([]);
  });
});

test("only matched receipts and safe current usage survive early or foreign notifications", () => {
  const events: AdapterEvent[] = [];
  const receipts: string[] = [];
  const mapping = new CodexMapping({
    clean: plainText,
    report: (e) => events.push(e),
    drop: () => {},
    receipt: (id) => receipts.push(id),
  });
  mapping.threadOpened("thread", "one");
  mapping.turnStarting();
  const scope = { threadId: "thread", turnId: "turn" };
  const usage = (used: unknown, limit: unknown, turnId = "turn") =>
    mapping.notification("thread/tokenUsage/updated", {
      ...scope,
      turnId,
      tokenUsage: {
        total: { totalTokens: 888 },
        last: { totalTokens: used },
        modelContextWindow: limit,
      },
    });
  for (const target of [scope, { ...scope, turnId: "old" }, { ...scope, threadId: "other" }]) {
    mapping.notification("item/started", {
      ...target,
      item: { type: "userMessage", id: "user", clientId: "client", content: [] },
    });
  }
  for (const bad of [-1, 1.5, null, undefined, 2 ** 53, "1"]) {
    usage(bad, 10);
    usage(10, bad);
  }
  usage(10, 0);
  usage(1, 2, "other");
  usage(0, 1);
  usage(12, 10);
  expect(events).toEqual([]);
  mapping.turnStarted("turn");
  expect(receipts).toEqual(["client"]);
  expect(events).toEqual([
    { type: "context", used: 0, limit: 1 },
    { type: "context", used: 12, limit: 10 },
  ]);
});

describe("manual compaction", () => {
  function manual() {
    const events: AdapterEvent[] = [];
    const mapping = new CodexMapping({
      clean: plainText,
      report: (event) => events.push(event),
      drop: () => {},
    });
    const scope = { threadId: "a", turnId: "t" };
    const sample = (used: number) =>
      mapping.notification("thread/tokenUsage/updated", {
        ...scope,
        tokenUsage: { last: { totalTokens: used }, modelContextWindow: 1000 },
      });
    const compact = (phase: string) =>
      mapping.notification("item/" + phase, {
        ...scope,
        item: { id: "c", type: "contextCompaction" },
      });
    const end = (status: string, id = "t", message?: string) =>
      mapping.notification("turn/completed", {
        threadId: "a",
        turn: { id, status, error: { message } },
      });
    mapping.threadOpened("a", "m");
    mapping.turnStarting(true);
    mapping.compactAcknowledged();
    end("completed");
    sample(99);
    mapping.turnStarted("t");
    return { events, mapping, compact, end, sample };
  }
  test("only the new turn counts, a duplicate cannot settle it again, and only the first figure after completion is used", () => {
    const { events, compact, end, sample } = manual();
    expect(events).toEqual([]);
    compact("started");
    compact("started");
    compact("completed");
    compact("completed");
    end("completed", "old");
    end("inProgress");
    sample(20);
    sample(30);
    end("completed");
    end("completed");
    expect(events.filter((event) => event.type !== "context")).toEqual([
      expect.objectContaining({
        type: "item-added",
        content: expect.objectContaining({ status: "running" }),
      }),
      expect.objectContaining({
        type: "item-changed",
        content: expect.objectContaining({ status: "done", tokensBefore: null, tokensAfter: 20 }),
      }),
      { type: "turn-ended", outcome: "done" },
    ]);
  });
  test("an unfamiliar terminal status fails the compaction and ends the turn", () => {
    const { events, compact, end } = manual();
    compact("started");
    end("cancelled");
    const error = "Whaleshark could not tell how the Codex turn ended.";
    expect(events.at(-2)).toMatchObject({
      type: "item-changed",
      content: { kind: "compaction", status: "failed", error },
    });
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "failed", error });
  });
  test("requires a completion, bounds failure text and leaves nothing to the next turn", () => {
    const { events, mapping, compact, end, sample } = manual();
    sample(200);
    compact("started");
    end("failed", "t", "x".repeat(5000));
    expect(events.at(-2)).toMatchObject({
      content: { status: "failed", tokensBefore: 200, error: "x".repeat(3999) + "…" },
    });
    mapping.turnStarting(true);
    mapping.compactAcknowledged();
    mapping.turnStarted("t");
    end("completed");
    expect(events.at(-2)).toMatchObject({
      content: { status: "failed", tokensBefore: null, error: "Compaction failed" },
    });
    expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
  });
  test("the empty reply is not a start and the 30-second deadline closes the process", async () => {
    const home = folder();
    const state = join(home, ".codex-stand-in");
    mkdirSync(state);
    writeFileSync(join(state, "start"), "hang-compact");
    const clock = new TestClock();
    const events: AdapterEvent[] = [];
    const raw: string[] = [];
    const session = await codexAdapter({
      locate: () => codexStandIn(codexStandInVersion),
      clock,
    }).open({
      clean: plainText,
      sessionId: "s",
      folder: home,
      env: { HOME: home },
      trusted: true,
      mode: "full-access",
      reference: undefined,
      model: null,
      thinkingLevel: null,
      processes: { add: () => {}, remove: () => {} },
      log: () => {},
      rawLog: (text) => raw.push(text),
      drop: () => {},
      report: (event) => events.push(event),
    });
    try {
      await session.compact();
      await vi.waitFor(() => expect(raw.at(-1)).toContain('"result":{}'), {
        timeout: 10000,
        interval: 5,
      });
      clock.advance(29999);
      expect(events.some((e) => e.type === "turn-ended")).toBe(false);
      clock.advance(1);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), {
        timeout: 10000,
        interval: 5,
      });
      expect(events.at(-3)).toMatchObject({ content: { kind: "compaction", status: "failed" } });
      expect(events.at(-2)).toMatchObject({ type: "turn-ended", outcome: "failed" });
    } finally {
      await session.close();
    }
  });
});
