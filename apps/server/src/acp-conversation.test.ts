import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { maxFileBytes, maxImageBytes, maxMessageAttachmentBytes } from "@whaleshark/protocol";
import type { AdapterAttachment, AdapterEvent } from "./adapter.ts";
import { acpAdapter } from "./acp.ts";
import { acpCommands, acpInput, checkedHooks } from "./acp-input.ts";
import { AcpLink } from "./acp-stream.ts";
import { AcpMapping } from "./acp-mapping.ts";
import { modelOptions } from "./acp-models.ts";
import { maxLineBytes, promptBytes } from "./acp-stream.ts";
import { AgentModels, modelsCacheMs } from "./agent-models.ts";
import { readExitCode } from "./agent-versions.ts";
import { conversationHooks as hooks } from "./test-acp-hooks.ts";
import { acpStandIn, acpVersions } from "./test-setups.ts";
import { TestClock } from "./test-sessions.ts";

vi.setConfig({ testTimeout: 30000 });
let home: string;
const env = () => ({ HOME: home, PATH: process.env.PATH ?? "" });
const history = () => join(home, ".acp-stand-in");
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "listing-"));
  mkdirSync(history());
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const forget = {
  args: ["forget"],
  accepts: (id: string) => /^stand-in-session-[1-9]\d*$/u.test(id),
};

function listing(
  script: string,
  remove = false,
  clock = new TestClock(),
  accepts = forget.accepts,
) {
  const program = acpStandIn({
    listing: script,
    capabilities: ["conversation", "close", ...(remove ? [] : ["delete" as const])],
  });
  return acpAdapter(
    { ...hooks, authMethod: "silent", ...(remove && { forget: { ...forget, accepts } }) },
    { locate: () => program, clock, versions: acpVersions },
  );
}

test.each(["ordinary", "private"])(
  "session/delete takes precedence and session/list follows its advertisement for %s",
  async (script) => {
    const adapter = acpAdapter(
      { ...hooks, authMethod: "silent", forget: { ...forget, afterExit: { notFound: () => "" } } },
      {
        locate: () =>
          acpStandIn({ listing: script, capabilities: ["conversation", "close", "delete"] }),
        versions: acpVersions,
      },
    );
    const request = vi.spyOn(AcpLink.prototype, "request");
    try {
      await adapter.listModels({ env: env(), signal: new AbortController().signal });
      expect(
        request.mock.calls
          .map(([method]) => method)
          .filter((method) => method === "session/delete" || method === "session/list"),
      ).toEqual(script === "private" ? ["session/delete", "session/list"] : ["session/delete"]);
    } finally {
      request.mockRestore();
    }
  },
);

test("model listing authenticates with the fixed metadata and removes the session", async () => {
  const adapter = acpAdapter(
    { ...hooks, authMethod: "silent", authMeta: { headless: true } },
    {
      locate: () =>
        acpStandIn({ listing: "auth-meta", capabilities: ["conversation", "delete", "close"] }),
      versions: acpVersions,
    },
  );
  expect(
    await adapter.listModels({ env: env(), signal: new AbortController().signal }),
  ).toHaveLength(4);
  expect(readdirSync(history())).toEqual([]);
});

test.each(["private", "flat", "ordinary"])(
  "isolated %s listing is shared, removed and cached for ten minutes",
  async (script) => {
    const clock = new TestClock();
    const adapter = listing(script, script === "flat", clock);
    const list = vi.spyOn(adapter, "listModels");
    const models = new AgentModels({
      clock,
      environment: async () => env(),
      log: () => {},
      check: async () => ({ state: "ready", version: "1.0.0" }),
    });
    const [first, second] = await Promise.all([models.list(adapter), models.list(adapter)]);
    expect(first).toEqual(second);
    expect(first.map((row) => row.defaultThinkingLevel)).toEqual(["low", "low", "low", null]);
    expect(readdirSync(history())).toEqual([]);
    clock.advance(modelsCacheMs - 1);
    expect(await models.list(adapter)).toEqual(first);
    expect(list).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await models.list(adapter);
    expect(list).toHaveBeenCalledTimes(2);
    expect(readdirSync(history())).toEqual([]);
  },
);

test.each([
  "no-delete",
  "no-model",
  "trust-ask",
  "auth",
  "unsafe",
  "refuse-delete",
  "retained",
  "cursor",
  "bad-close",
  "bad-delete",
  "question-on-delete",
  "wrong-model",
  "moved-selector",
])("listing fails safely with %s", async (script) => {
  const adapter = listing(script, script === "unsafe");
  await expect(
    adapter.listModels({ env: env(), signal: new AbortController().signal }),
  ).rejects.toThrow(/^The agent could not list its models and remove the temporary session\.$/);
  expect(adapter.capabilities.models).toBe(true);
  expect(readdirSync(history())).toHaveLength(script === "refuse-delete" ? 1 : 0);
});

test("forget requires the newly created id and fails on an unknown id", async () => {
  const program = acpStandIn();
  writeFileSync(join(history(), "stand-in-session-1"), "5");
  const adapter = listing("ordinary", true);
  await adapter.listModels({ env: env(), signal: new AbortController().signal });
  expect(readdirSync(history())).toEqual(["stand-in-session-1"]);
  expect(
    await readExitCode({
      ...program,
      args: [...program.args, "forget", "stand-in-session-2"],
      env: env(),
      clock: new TestClock(),
      cwd: home,
    }),
  ).toBe(1);
});

test.each(["abort", "timeout"])("a hanging delete honours %s", async (kind) => {
  const clock = new TestClock();
  const adapter = listing("hang-delete", false, clock);
  const controller = new AbortController();
  const result = adapter.listModels({ env: env(), signal: controller.signal });
  await vi.waitFor(() => expect(readdirSync(history())).toContain("deleting"), { timeout: 15000 });
  if (kind === "abort") controller.abort();
  else clock.advance(30000);
  await expect(result).rejects.toThrow(/could not list/);
  expect(clock.pending).toBe(0);
});

test("the shared listing deadline aborts and reports timed_out", async () => {
  const clock = new TestClock();
  const adapter = listing("hang-delete", false, clock);
  const models = new AgentModels({
    clock,
    environment: async () => env(),
    log: () => {},
    check: async () => ({ state: "ready", version: "1.0.0" }),
  });
  const pending = vi.spyOn(adapter, "listModels");
  const result = models.list(adapter);
  await vi.waitFor(() => expect(readdirSync(history())).toContain("deleting"), { timeout: 15000 });
  clock.advance(30000);
  await expect(result).rejects.toMatchObject({ code: "timed_out" });
  await expect(pending.mock.results[0]?.value).rejects.toThrow(/could not list/);
});

test("selectors require a unique category and id, a bounded list and levels for the current model only", () => {
  const name = "🦈".repeat(1001);
  const modelId = "m".repeat(100);
  const levelId = "l".repeat(32);
  const rows = (first: string) => [
    null,
    { value: first + "!" },
    { value: "" },
    { value: first, name, description: name },
    { value: first },
    ...Array.from({ length: 100 }, (_, i) => ({
      value: String(i),
      name: i ? name : "",
      description: name,
    })),
  ];
  const model = {
    category: "model",
    id: "x".repeat(1024),
    type: "select",
    currentValue: modelId,
    options: [{ options: rows(modelId) }],
  };
  const level = {
    category: "thought_level",
    id: "level",
    type: "select",
    currentValue: levelId,
    options: rows(levelId),
  };
  const read = (...configOptions: unknown[]) => modelOptions({ configOptions });
  const models = read(model, level, { category: "other", id: "a" })!.models;
  const first = models[0]!;
  expect(models).toHaveLength(100);
  expect(first.id).toBe(modelId);
  expect(first.default).toBe(true);
  expect(Array.from(first.name)).toHaveLength(200);
  expect(Array.from(first.description!)).toHaveLength(1000);
  expect(first.thinkingLevels).toHaveLength(10);
  expect(first.defaultThinkingLevel).toBe(levelId);
  expect(Array.from(first.thinkingLevels[0]!.name)).toHaveLength(100);
  expect(models[1]).toMatchObject({
    id: "0",
    name: "0",
    thinkingLevels: [],
    default: false,
    defaultThinkingLevel: null,
  });
  expect(Buffer.byteLength(JSON.stringify(models))).toBeLessThan(maxLineBytes);
  expect(read(level)).toBeUndefined();
  expect(read({ ...model, options: undefined })).toBeUndefined();
  expect(read({ ...model, options: [{ value: "" }] })).toBeUndefined();
  expect(read(model, { ...level, options: undefined })?.ambiguous).toBe(true);
  expect(read(model, model)).toBeUndefined();
  expect(read(model, { id: model.id })).toBeUndefined();
  expect(read({ ...model, id: model.id + "x" })).toBeUndefined();
  expect(read({ ...model, type: "text" })).toBeUndefined();
  expect(read(model)?.current?.thinkingLevels).toEqual([]);
  expect(read(model, level, level)?.ambiguous).toBe(true);
});

test("commands keep order, hints, valid distinct names and frame bounds", () => {
  const drops: string[] = [];
  const read = (value: unknown) => acpCommands(hooks, value, (reason) => drops.push(reason));
  expect(read({})).toBeUndefined();
  expect(read([])).toEqual([]);
  expect(read([{ name: "compact", input: "text" }])).toEqual([]);
  expect(read([{ name: "compact", input: [] }])).toEqual([]);
  const name = "x".repeat(100);
  const description = "🦈".repeat(1000);
  const hint = "🦈".repeat(200);
  const commands = read([
    null,
    { name: "UNSAFE" },
    { name: "Plan" },
    { name: "/x" },
    { name: name + "x" },
    { name: "bad", description: description + "x" },
    { name: "long", input: { hint: hint + "x" } },
    { name, description, input: { hint } },
    { name },
    ...Array.from({ length: 501 }, (_, i) => ({ name: String(i), description, input: { hint } })),
  ])!;
  expect(commands).toHaveLength(500);
  expect(commands[0]).toEqual({ name, description, hint });
  expect(commands[499]?.name).toBe("498");
  expect(Buffer.byteLength(JSON.stringify(commands))).toBeLessThan(maxLineBytes);
  expect(drops.length).toBeGreaterThan(4);
});

test("hidden commands do not count towards the command limit", () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ name: "visible" + i }));
  const commands = acpCommands(hooks, [{ name: "UNSAFE" }, ...rows], () => {});
  expect(commands?.map((row) => row.name)).toEqual(rows.map((row) => row.name));
});

test("fixed model and command hooks are checked and copied at construction", () => {
  for (const invalid of [
    { reopenMode: true },
    { sessionModelDefaults: 1 },
    { commandField: 42 },
    { commandField: "" },
    { commandField: "bad\nname" },
    { omitInputFields: "field" },
    { omitInputFields: [false] },
    { omitInputFields: [""] },
    { omitInputFields: ["a".repeat(1025)] },
    { omitInputFields: Array(65).fill("field") },
  ])
    expect(() => checkedHooks({ ...hooks, ...invalid } as typeof hooks)).toThrow(/Invalid/);
  const fields = Array<string>(64).fill("a".repeat(60));
  const fixed = checkedHooks({ ...hooks, omitInputFields: fields, commandField: "a".repeat(1024) });
  fields[0] = "changed";
  expect(fixed.omitInputFields?.[0]).toBe("a".repeat(60));
});

test("fixed command and removal hooks are bounded at construction", () => {
  expect(checkedHooks({ ...hooks, hiddenCommands: undefined }).hiddenCommands).toEqual([]);
  const names = Array<string>(64).fill("x".repeat(64));
  const args = ["é".repeat(2046)];
  expect(
    checkedHooks({ ...hooks, hiddenCommands: names, forget: { ...forget, args } }).forget?.args,
  ).toEqual(args);
  for (const hiddenCommands of [
    [""],
    ["/unsafe"],
    ["x/y"],
    ["x y"],
    ["x\ty"],
    ["x".repeat(65)],
    [...names, "x"],
  ])
    expect(() => checkedHooks({ ...hooks, hiddenCommands })).toThrow();
  for (const compactCommand of ["/x", "x x", "", "c".repeat(101)])
    expect(() => checkedHooks({ ...hooks, compactCommand })).toThrow();
  const many = Array<string>(1365).fill("");
  expect(checkedHooks({ ...hooks, forget: { ...forget, args: many } }).forget?.args).toHaveLength(
    1365,
  );
  for (const invalid of [[], ["a\0b"], [args[0] + "x"], [...many, ""]])
    expect(() => checkedHooks({ ...hooks, forget: { ...forget, args: invalid } })).toThrow();
  for (const invalid of [
    { defaults: { model: "", level: () => null } },
    { defaults: { model: "one", level: "low" } },
    { inspectLevels: 1 },
    { forget: { ...forget, args: "forget" } },
    { forget: { ...forget, args: [{ includes: () => false }] } },
    { forget: { ...forget, args: [1] } },
    { forget: { ...forget, accepts: true } },
    { steer: { ...hooks.steer, metadata: 1 } },
    { steer: { ...hooks.steer, receipt: 1 } },
    { hiddenCommands: "foo" },
  ])
    expect(() => checkedHooks({ ...hooks, ...invalid } as typeof hooks)).toThrow(/Invalid/);
  for (const key of ["images", "commands", "files", "contextUsage", "models", "steer"])
    expect(() => checkedHooks({ ...hooks, [key]: "yes" })).toThrow();
});

function file(name: string, size: number, image = false): AdapterAttachment {
  const path = join(home, name);
  writeFileSync(path, "");
  truncateSync(path, size);
  return {
    kind: image ? "image" : "file",
    path,
    name,
    mediaType: image ? "image/png" : null,
    size,
  };
}
const input = (text: string, attachments: AdapterAttachment[]) =>
  acpInput(hooks, { image: true }, "id", () => 10, text, attachments);

test("mixed and attachment-only prompts preserve order, escaping, and exact sizes", async () => {
  const photo = file("pic", 2, true);
  const attachment = file("file #?%.txt", 3);
  const link = {
    type: "resource_link",
    uri: pathToFileURL(attachment.path).href,
    name: attachment.name,
    size: 3,
  };
  expect((await input("see @name", [photo, attachment])).prompt).toEqual([
    { type: "text", text: "see @name" },
    { type: "image", data: "AAA=", mimeType: "image/png" },
    link,
  ]);
  expect((await input("", [attachment])).prompt).toEqual([link]);
  await expect(acpInput(hooks, { image: false }, "id", () => 1, "", [photo])).rejects.toThrow(
    /ACP test agent/,
  );
  for (const text of ["/plan", "  /UNSAFE  now", "/Model\nother"])
    await expect(input(text, [])).rejects.toThrow(/Use the session's controls instead/);
  const symlink = join(home, "link");
  symlinkSync(attachment.path, symlink);
  const folder = join(home, "folder");
  symlinkSync(home, folder);
  for (const path of [
    symlink,
    join(folder, attachment.name),
    home,
    "relative",
    join(home, "missing"),
    "/" + "x".repeat(4096),
  ])
    await expect(input("", [{ ...attachment, path }])).rejects.toThrow(/attachment/);
  for (const size of [-1, 0, 2, 4, 0.5, maxFileBytes + 1])
    await expect(input("", [{ ...attachment, size }])).rejects.toThrow(/attachment/);
  await expect(input("", [file("too-big", maxFileBytes + 1)])).rejects.toThrow(/attachment/);
  await expect(input("", [file("too-big.png", maxImageBytes + 1, true)])).rejects.toThrow(
    /attachment/,
  );
  await expect(input("", [{ ...attachment, name: "x".repeat(256) }])).rejects.toThrow(/attachment/);
  const large = file("large", maxFileBytes);
  const rest = file("rest", maxMessageAttachmentBytes - 2 * maxFileBytes);
  expect((await input("", [large, large, rest])).prompt).toHaveLength(3);
  await expect(input("", [large, large, rest, attachment])).rejects.toThrow();
  const ten = Array<AdapterAttachment>(10).fill({ ...attachment, name: "🦈".repeat(255) });
  expect((await input("", ten)).prompt).toHaveLength(10);
  await expect(input("", [...ten, attachment])).rejects.toThrow();
});

test("the actual UTF-8 envelope, id, escaping and newline fit exactly or nothing goes out", async () => {
  const image = file("image", maxImageBytes, true);
  const text = 'é"\\🦈';
  const base = promptBytes(10, {
    sessionId: "id",
    prompt: [
      { type: "text", text },
      ...Array(3).fill({ type: "image", mimeType: "image/png", data: "" }),
    ],
  });
  const room = maxLineBytes - base - 8 * Math.ceil(maxImageBytes / 3);
  const rest = file("last", Math.floor(room / 4) * 3, true);
  const exact = text + "x".repeat(room % 4);
  const images = [image, image, rest];
  const params = await input(exact, images);
  expect(
    Buffer.byteLength(
      JSON.stringify({ jsonrpc: "2.0", id: 10, method: "session/prompt", params }) + "\n",
    ),
  ).toBe(maxLineBytes);
  await expect(input(exact + "x", images)).rejects.toThrow(/too large/);
  await expect(
    input("", [image, image, { ...rest, path: "/missing", size: 2 * 1024 * 1024 }]),
  ).rejects.toThrow(/too large/);
});

test("compaction patches are bounded and use only attributable context, never summaries", () => {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const mapping = new AcpMapping(hooks, {
    log: () => {},
    drop: (reason) => drops.push(reason),
    report: (event) => events.push(event),
  });
  mapping.beginTurn();
  const usage = (used: unknown, size: unknown) =>
    mapping.conversation({ sessionUpdate: "usage_update", used, size }, true);
  const patch = (compactionId: unknown, status: string, error?: unknown) =>
    mapping.conversation(
      { sessionUpdate: "compaction_update", compactionId, status, error, summary: "not shown" },
      true,
    );
  usage(0, 1);
  for (const counts of [
    [-1, 1],
    [1, 0],
    [1.5, 1],
    [0, 1.5],
    [Number.MAX_SAFE_INTEGER + 1, 1],
    [1, Infinity],
    ["0", 1],
  ])
    usage(counts[0], counts[1]);
  const id = "x".repeat(1024);
  patch(id, "in_progress", "🦈".repeat(4001));
  patch(id, "failed");
  usage(Number.MAX_SAFE_INTEGER, 1);
  usage(3, 2);
  patch("second", "in_progress", "oops");
  patch("second", "failed", null);
  patch("third", "cancelled");
  patch("fourth", "completed");
  for (const bad of [null, "", id + "x", 1]) patch(bad, "completed");
  patch("bad", "other");
  for (let i = 4; i <= 1000; i++) patch(String(i), "completed");
  mapping.endTurn({ outcome: "done" });
  const changes = events.filter((event) => event.type === "item-changed");
  expect(changes[0]?.content).toMatchObject({
    status: "failed",
    tokensBefore: 0,
    tokensAfter: Number.MAX_SAFE_INTEGER,
  });
  expect(Array.from(String(changes[0]?.content.error))).toHaveLength(4000);
  expect(changes[1]?.content).toMatchObject({
    status: "failed",
    error: "Compaction failed",
    tokensBefore: 3,
  });
  expect(changes[2]?.content.status).toBe("cancelled");
  expect(changes[3]?.content.status).toBe("done");
  expect(JSON.stringify(events)).not.toContain("not shown");
  expect(events.filter((event) => event.type === "item-added")).toHaveLength(1000);
  expect(drops).toHaveLength(13);
});

test("manual compaction belongs to the first valid id through its final patch", () => {
  const events: AdapterEvent[] = [];
  const mapping = new AcpMapping(hooks, {
    log: () => {},
    drop: () => {},
    report: (event) => events.push(event),
  });
  mapping.beginTurn(true);
  const patch = (compactionId: string, status: string) =>
    mapping.conversation({ sessionUpdate: "compaction_update", compactionId, status }, true);
  patch("", "completed");
  patch("first", "in_progress");
  patch("first", "completed");
  mapping.conversation({ sessionUpdate: "usage_update", used: 40, size: 100 }, true);
  patch("second", "completed");
  mapping.endTurn({ outcome: "done" });
  expect(
    events
      .filter((e) => e.type === "item-added" || e.type === "item-changed")
      .map((e) => e.content),
  ).toMatchObject([
    { trigger: "manual", status: "running" },
    { trigger: "manual", status: "done", tokensAfter: 40 },
    { trigger: "auto", status: "running" },
    { trigger: "auto", status: "done", tokensBefore: 40 },
  ]);
});

test.each([false, true])(
  "aborting during level inspection still removes the session with forget=%s",
  async (remove) => {
    const clock = new TestClock();
    const controller = new AbortController();
    const result = listing("inspect-wait", remove, clock).listModels({
      env: env(),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(readdirSync(history())).toContain("inspecting"), {
      timeout: 15000,
    });
    controller.abort();
    await expect(result).rejects.toThrow(/could not list/);
    expect(readdirSync(history())).toEqual(["inspecting"]);
    expect(clock.pending).toBe(0);
  },
);

test("invalid compactions and unsafe context limits leave valid entries and terminal patches alone", () => {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const mapping = new AcpMapping(hooks, {
    log: () => {},
    report: (e) => events.push(e),
    drop: (r) => drops.push(r),
  });
  mapping.beginTurn();
  const patch = (compactionId: unknown, status: string) =>
    mapping.conversation({ sessionUpdate: "compaction_update", compactionId, status }, true);
  for (const id of [null, 1, "", "x".repeat(1025)]) patch(id, "in_progress");
  patch("a", "unknown");
  mapping.conversation(
    { sessionUpdate: "usage_update", used: 1, size: Number.MAX_SAFE_INTEGER + 1 },
    true,
  );
  expect(events).toEqual([]);
  expect(drops).toHaveLength(6);
  const id = "x".repeat(1024);
  patch(id, "completed");
  mapping.conversation(
    { sessionUpdate: "usage_update", used: 2, size: Number.MAX_SAFE_INTEGER },
    true,
  );
  expect(events).toMatchObject([
    { type: "item-added", content: { tokensBefore: null } },
    { type: "context", used: 2, limit: Number.MAX_SAFE_INTEGER },
    { type: "item-changed", content: { tokensAfter: 2, status: "done" } },
  ]);
  patch(id, "in_progress");
  patch(id, "failed");
  expect(events).toHaveLength(3);
});

test("only syntactically safe ids reach the removal check, whose refusal prevents deletion", async () => {
  const accepts = vi.fn(() => false);
  const list = (script: string) =>
    listing(script, true, new TestClock(), accepts).listModels({
      env: env(),
      signal: new AbortController().signal,
    });
  await expect(list("unsafe")).rejects.toThrow(/could not list/);
  expect(accepts).not.toHaveBeenCalled();
  await expect(list("ordinary")).rejects.toThrow(/could not list/);
  expect(accepts).toHaveBeenCalledWith("stand-in-session-1");
  expect(readdirSync(history())).toEqual(["stand-in-session-1"]);
});
