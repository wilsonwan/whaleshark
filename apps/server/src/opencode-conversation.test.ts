import { plainText } from "./clean-text.ts";
import { mkdirSync, symlinkSync, writeFileSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  agentModelSchema,
  agentCommandSchema,
  maxFrameLength,
  maxImageBytes,
  maxFileBytes,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterAttachment, AgentAdapter } from "./adapter.ts";
import { jsonBytes } from "./item-size.ts";
import { maxEventBytes } from "./opencode-http.ts";
import { commandFor } from "./agent-commands.ts";
import { openCodeInput, openCodeCommands } from "./opencode-input.ts";
import { nameProviders, openCodeModels } from "./opencode-models.ts";
import { openCodeAdapter } from "./opencode.ts";
import { folder, useSessionServers } from "./test-session-server.ts";

useSessionServers();

const model = {
  providerID: "test",
  id: "a/b",
  name: "Name",
  variants: [{ id: "high" }, { id: "low" }, { id: "high" }],
};
test("valid model pairs and listed defaults keep the provider, model and variant distinct", () => {
  const rows = [
    null,
    {},
    { ...model, providerID: "a/b" },
    { ...model, id: "" },
    { ...model, providerID: "" },
    { ...model, enabled: false },
    { ...model, type: "embedding" },
    { ...model, variants: {} },
    ...[" ", "\\", '"', "a".repeat(96)].map((id) => ({ ...model, id })),
    model,
    { ...model, id: "other", variants: [] },
  ];
  const mapped = openCodeModels(
    rows,
    model,
    [{ info: { model: { providerID: "test", model: "a/b", variant: "high" } } }],
    plainText,
  ).map((r) => r.model);
  expect(mapped).toEqual([
    {
      id: "test/a/b",
      name: "Name",
      default: true,
      description: null,
      thinkingLevels: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
      defaultThinkingLevel: "high",
    },
    {
      id: "test/other",
      name: "Name",
      default: false,
      description: null,
      thinkingLevels: [],
      defaultThinkingLevel: null,
    },
  ]);
  expect(
    openCodeModels([model], { ...model, variant: "absent" }, [], plainText)[0].model
      .defaultThinkingLevel,
  ).toBeNull();
});

test("a model's level stays unknown until a variant is set or the model has the one OpenCode runs unset", () => {
  const level = (variants: string[]) =>
    openCodeModels([{ ...model, variants: variants.map((id) => ({ id })) }], null, [], plainText)[0]
      .model.defaultThinkingLevel;
  expect(level(["low", "high"])).toBeNull();
  expect(level(["default", "high"])).toBe("default");
});

test("models are named by provider and follow OpenCode's order of providers, then by name", () => {
  const rows = ["openai", "two", "one", "a-proxy", "two"].map((providerID, index) => ({
    ...model,
    providerID,
    id: "m" + index,
  }));
  const models = openCodeModels(rows, null, [], plainText).map((row) => row.model);
  const named = (reply: unknown) =>
    nameProviders(models, reply, plainText).map((row) => [row.id, row.provider]);
  expect(
    named({ data: [{ id: "one", name: "First" }, null, { id: "two", name: "Second" }] }),
  ).toEqual([
    ["one/m2", "First"],
    ["two/m1", "Second"],
    ["two/m4", "Second"],
    ["a-proxy/m3", "a-proxy"],
    ["openai/m0", "OpenAI"],
  ]);
  expect(named(undefined).map(([id]) => id)).toEqual([
    "a-proxy/m3",
    "one/m2",
    "openai/m0",
    "two/m1",
    "two/m4",
  ]);
});

test("maximum model and command lists fit a frame and cut each label by code point", () => {
  const long = "🐋".repeat(1001);
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ...model,
    id: String(i).padStart(95, "x"),
    name: long,
    description: long,
    variants: [
      null,
      {},
      ...["", " ", "\\", '"', "x".repeat(33)].map((id) => ({ id })),
      ...Array.from({ length: 11 }, (_, n) => ({ id: String(n).padStart(32, "x"), name: long })),
    ],
  }));
  const models = openCodeModels(rows, null, [], plainText).map((row) =>
    agentModelSchema.parse(row.model),
  );
  expect(models).toHaveLength(100);
  expect(models[0].thinkingLevels).toHaveLength(10);
  expect(Array.from(models[0].thinkingLevels[0].name)).toHaveLength(100);
  expect(Array.from(models[0].name)).toHaveLength(200);
  expect(Array.from(models[0].description!)).toHaveLength(1000);
  const data = Array.from({ length: 501 }, (_, i) => ({
    name: "🐋".repeat(97) + String(i).padStart(3, "0"),
    description: long,
    hint: long,
  }));
  const commands = openCodeCommands({ data }, plainText, vi.fn())!.map((c) =>
    agentCommandSchema.parse(c),
  );
  expect(commands).toHaveLength(500);
  expect(Array.from(commands[0].hint!)).toHaveLength(200);
  expect(Array.from(commands[0].description!)).toHaveLength(1000);
  for (const result of [
    { agent: "opencode", models },
    { known: true, commands },
  ])
    expect(jsonBytes({ type: "reply", id: "x".repeat(100), result }) + 1).toBeLessThan(
      maxFrameLength,
    );
});

test("command names, lists, duplicates and argument boundaries", () => {
  const drop = vi.fn();
  for (const data of [null, "invalid", [null], {}])
    expect(openCodeCommands({ data }, plainText, drop)).toBeUndefined();
  expect(openCodeCommands({ data: [] }, plainText, drop)).toEqual([]);
  const commands = openCodeCommands(
    {
      data: ["", "/bad", "bad name", "bad\x01", "a".repeat(101), "check", "check"].map((name) => ({
        name,
        description: "",
        hint: "",
      })),
    },
    plainText,
    drop,
  );
  expect(commands).toEqual([{ name: "check", description: null, hint: null }]);
  expect(commandFor("/check  a b\nc", commands)).toEqual({ name: "check", text: "a b\nc" });
  expect(commandFor("/check", commands)).toEqual({ name: "check", text: "" });
  for (const text of ["/checklist", " /check", "/unknown"])
    expect(commandFor(text, commands)).toBeUndefined();
});

test.each(["models", "steer", "compact", "contextUsage", "commands", "images", "files"] as const)(
  "a setup can omit just %s",
  (key) => {
    const create = (omit: (keyof AgentAdapter["capabilities"])[]) =>
      openCodeAdapter({ locate: () => undefined, omit });
    expect(create([key]).capabilities).toEqual({ ...create([]).capabilities, [key]: false });
  },
);

function image(size = 8): AdapterAttachment {
  const path = join(folder, "test #" + size);
  writeFileSync(path, Buffer.from("89504e470d0a1a0a", "hex"));
  truncateSync(path, size);
  return { kind: "image", size, name: "photo", path, mediaType: "image/png" };
}

test("ordered file references and data URLs on an empty steer, including base64 padding", () => {
  const png = image();
  const file: AdapterAttachment = { ...png, name: "a".repeat(255), mediaType: null, kind: "file" };
  expect(openCodeInput("id", "", [file, png], undefined, true)).toEqual({
    id: "id",
    text: "",
    delivery: "steer",
    resume: false,
    files: [
      { name: file.name, uri: pathToFileURL(file.path).href },
      { name: "photo", uri: "data:image/png;base64,iVBORw0KGgo=" },
    ],
  });
  const large = { ...file, ...image(maxFileBytes), kind: "file", mediaType: null } as const;
  expect(
    openCodeInput("id", "", [
      large,
      large,
      { ...large, ...image(10 * 1024 * 1024), kind: "file", mediaType: null },
    ]).files,
  ).toHaveLength(3);
  expect(() => openCodeInput("id", "", [large, large, large])).toThrow("attachment");
});

test("attachment, message and name limits, invalid paths, mismatched sizes and links", () => {
  const png = image();
  const file: AdapterAttachment = { ...png, kind: "file", mediaType: null };
  const alias = join(folder, "alias");
  symlinkSync(png.path, alias);
  mkdirSync(join(folder, "actual"));
  symlinkSync(join(folder, "actual"), join(folder, "link"));
  writeFileSync(join(folder, "actual", "test"), "ok");
  const send = (...files: AdapterAttachment[]) => openCodeInput("id", "", files);
  expect(send(...Array(10).fill(png))).toBeDefined();
  expect(() => send(...Array(11).fill(png))).toThrow();
  expect(() => send()).toThrow();
  expect(openCodeInput("id", "🐋".repeat(100000), [])).toBeDefined();
  expect(() => openCodeInput("id", "🐋".repeat(100001), [])).toThrow();
  for (const change of [
    { path: "relative" },
    { path: folder },
    { path: alias },
    { path: join(folder, "link", "test") },
    { path: join(folder, "absent") },
    { size: 1 },
    { size: 3 },
    { size: -1 },
    { size: 1.5 },
    { name: "" },
    { name: "a/b" },
    { name: "a\n" },
    { name: "a".repeat(256) },
  ]) {
    for (const row of [file, png]) expect(() => send({ ...row, ...change })).toThrow("attachment");
  }
  expect(() => send({ ...png, mediaType: null })).toThrow();
  expect(() => send({ ...file, mediaType: "image/png" })).toThrow();
  expect(() => send(image(maxImageBytes + 1))).toThrow();
  expect(() => send({ ...image(maxFileBytes + 1), kind: "file", mediaType: null })).toThrow();
});

test.each([true, false])(
  "the complete encoded body fits at 16 MiB, one more byte fails before reading (steer %s)",
  (steer) => {
    const files = [image(maxImageBytes), image(maxImageBytes), image(2 * 1024 * 1024 - 2048)];
    const input = (text: string) => openCodeInput("id", text, files, undefined, steer);
    const escaped = '🐋"\\\n';
    const text = escaped + "a".repeat(maxEventBytes - jsonBytes(input(escaped)));
    expect(jsonBytes(input(text))).toBe(maxEventBytes);
    files[0] = { ...files[0], path: "/missing" };
    expect(() => input(text + "a")).toThrow(
      "These images are too large to send together. Try fewer or smaller images.",
    );
    expect(() => openCodeInput("id", "", [...files.slice(0, 2), image(2 * 1024 * 1024)])).toThrow(
      "too large",
    );
  },
);

test("an image replaced with the same number of ordinary bytes is refused", () => {
  const png = image(8);
  writeFileSync(png.path, "abcdefgh");
  expect(() => openCodeInput("msg_x", "", [png])).toThrow("attachment");
});
