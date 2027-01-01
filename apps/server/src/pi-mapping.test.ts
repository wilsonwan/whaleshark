import { Duplex } from "node:stream";
import { speedControl } from "./pi-grant.ts";
import { TestClock } from "./test-sessions.ts";
import { plainText } from "./clean-text.ts";
import { mkdirSync, symlinkSync, mkdtempSync, truncateSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentsModelsResultSchema,
  sessionsCommandsResultSchema,
  maxImageBytes,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import type { AdapterAttachment } from "./adapter.ts";
import { piInput } from "./pi-input.ts";
import { piModels, modelParts } from "./pi-models.ts";
import { piCommands } from "./pi-commands.ts";
import { maxLine } from "./pi-rpc.ts";
import { jsonBytes } from "./item-size.ts";

const model = { provider: "p", id: "x/y", reasoning: true, name: "" };
const state = { model, thinkingLevel: "high" };

test("speed changes need an acknowledgement for each tier and stop on timeout", async () => {
  const clock = new TestClock();
  const sent: number[] = [];
  const pipe = new Duplex({
    read() {},
    write(chunk: Buffer, _, done) {
      sent.push(...chunk);
      done();
    },
  });
  const change = speedControl(pipe, clock);
  const fast = change(true);
  expect(sent).toEqual([1]);
  pipe.emit("data", Buffer.from([1]));
  expect(await fast).toBe(true);
  const normal = change(false);
  expect(sent).toEqual([1, 0]);
  pipe.emit("data", Buffer.from([0]));
  expect(await normal).toBe(false);
  const again = change(false);
  clock.advance(3000);
  expect(await again).toBe(false);
  expect(pipe.destroyed).toBe(true);
  expect(clock.pending).toBe(0);
});

test("only verified Pi provider APIs expose Fast independently of effort", () => {
  const rows = [
    { ...model, provider: "openai", api: "openai-responses", reasoning: false },
    { ...model, provider: "openai-codex", api: "openai-codex-responses" },
    { ...model, provider: "other", api: "openai-responses" },
    { ...model, provider: "openai", api: "other" },
    { ...model, provider: "openai", id: "fast" },
  ];
  expect(piModels(rows, state, [], plainText).map((m) => !!m.fast)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});

test("the starting model uses Pi's levels, others use their own definitions", () => {
  expect(modelParts("p/x/y")).toEqual({ provider: "p", modelId: "x/y" });
  for (const id of ["x", "-p/x", "/x", "p/", "p/a b", "p/a\\b", 'p/a"b', "p/" + "x".repeat(99)])
    expect(() => modelParts(id)).toThrow();
  const rows = [
    null,
    {},
    ...["a/b", "-p", "", "a b"].map((provider) => ({ ...model, provider })),
    ...["", "a b", "x".repeat(99)].map((id) => ({ ...model, id })),
    model,
    { ...model, id: "y", thinkingLevelMap: { high: null, off: null, xhigh: "x", max: "m" } },
    { ...model, id: "z", reasoning: false },
    { ...model, id: "w" },
  ];
  const models = piModels(
    rows,
    state,
    ["", "off", "off", "hi gh", "high", "-flag", "a".repeat(33)],
    plainText,
  );
  expect(models).toHaveLength(4);
  expect(models[0]).toEqual({
    id: "p/x/y",
    name: "p/x/y",
    description: "Provider: p",
    provider: "p",
    default: true,
    thinkingLevels: [
      { id: "off", name: "Off" },
      { id: "high", name: "High" },
    ],
    defaultThinkingLevel: "high",
  });
  expect(models.slice(1).map((m) => m.thinkingLevels.map((l) => l.id))).toEqual([
    ["minimal", "low", "medium", "xhigh", "max"],
    ["off"],
    ["off", "minimal", "low", "medium", "high"],
  ]);
  expect(models.slice(1).map((m) => [m.default, m.defaultThinkingLevel])).toEqual([
    [false, null],
    [false, "off"],
    [false, null],
  ]);
  expect(piModels([model], state, ["low"], plainText)[0]?.defaultThinkingLevel).toBeNull();
});

test("full model and command lists fit their frames and preserve the first valid unique commands", () => {
  const levels = Array.from({ length: 11 }, (_, i) => String(i).padStart(32, "a"));
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ...model,
    id: String(i).padStart(98, "a"),
    name: "🐋".repeat(201),
  }));
  const models = piModels(rows, { model: rows[0] }, levels, plainText);
  expect(models[0]?.thinkingLevels.map((l) => l.id)).toEqual(levels.slice(0, 10));
  expect(models[0]?.name).toBe("🐋".repeat(199) + "…");
  expect(agentsModelsResultSchema.parse({ models }).models).toHaveLength(100);
  expect(jsonBytes({ models })).toBeLessThan(2 * 1024 * 1024);
  const entries = Array.from({ length: 501 }, (_, i) => ({
    name: String(i).padStart(100, "a"),
    description: "🐋".repeat(1001),
  }));
  const commands = piCommands(
    [
      null,
      { name: "/bad" },
      { name: "a b" },
      { name: "a\n" },
      { name: "a".repeat(101) },
      entries[0],
      ...entries,
    ],
    plainText,
    () => {},
  )?.commands;
  expect(sessionsCommandsResultSchema.parse({ commands, known: true }).commands).toHaveLength(500);
  expect(commands?.at(-1)).toEqual({
    name: entries[499]!.name,
    description: "🐋".repeat(999) + "…",
    hint: null,
  });
  expect(jsonBytes({ commands })).toBeLessThan(4 * 1024 * 1024);
  expect(piCommands(null, plainText, () => {})).toBeUndefined();
});

test("image data, file paths and escaped text fit exactly at 16 MiB, one more byte fails", () => {
  const folder = mkdtempSync(join(tmpdir(), "pi-input-"));
  try {
    const path = join(folder, "a");
    const image: AdapterAttachment = {
      kind: "image",
      name: "n",
      mediaType: "image/png",
      path,
      size: 4,
    };
    const file: AdapterAttachment = { ...image, kind: "file", mediaType: null };
    writeFileSync(path, "abcd");
    const input = (text: string, attachments: AdapterAttachment[], supports = true) =>
      piInput("19", "steer", text, attachments, supports);
    expect(input("🐋", [image, file, image])).toEqual({
      message: `🐋\nAttached file: ${path}`,
      images: Array(2).fill({ type: "image", data: "YWJjZA==", mimeType: "image/png" }),
    });
    expect(input("", [image]).message).toBe("");
    expect(() => input("", [image], false)).toThrow("does not take images");
    for (const change of [
      { path: "relative" },
      { path: folder },
      { path: path + "gone" },
      { size: 3 },
      { size: -1 },
      { size: maxImageBytes + 1 },
      { mediaType: null },
      { name: "a".repeat(256) },
    ])
      expect(() => input("", [{ ...image, ...change }])).toThrow();
    expect(() => input("", Array(101).fill(image))).toThrow();
    expect(() => input("a".repeat(100001), [])).toThrow();
    expect(
      input("🐋".repeat(100000), Array(10).fill({ ...file, name: "n".repeat(255) })).message,
    ).toContain(path);
    const images = [maxImageBytes / 2, maxImageBytes / 2, 2 * 1024 * 1024 - 500].map((size, i) => {
      const file = join(folder, String(i));
      writeFileSync(file, Buffer.alloc(size));
      return { ...image, path: file, size };
    });
    const encode = (text: string) => jsonBytes({ id: "19", type: "steer", ...input(text, images) });
    const prefix = '🐋"\n\0';
    const text = prefix + "a".repeat(maxLine - encode(prefix));
    expect(encode(text)).toBe(maxLine);
    expect(() => encode(text + "a")).toThrow("too large to send together");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("file and aggregate limits are inclusive, including on a file-only message", () => {
  const folder = mkdtempSync(join(tmpdir(), "pi-size-"));
  try {
    const file = (size: number): AdapterAttachment => {
      const path = join(folder, String(size));
      writeFileSync(path, "");
      truncateSync(path, size);
      return { kind: "file", name: "file", path, size, mediaType: null };
    };
    const mib = 1024 * 1024;
    const first = file(45 * mib);
    const last = file(10 * mib);
    const input = (...attachments: AdapterAttachment[]) =>
      piInput("13", "prompt", "", attachments, false);
    expect(input(first, first, last)).toEqual({
      message: [first, first, last].map((f) => "Attached file: " + f.path).join("\n"),
    });
    expect(() => input(file(50 * mib + 1))).toThrow();
    expect(() => input(first, first, file(10 * mib + 1))).toThrow();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test.each(["folder", "file"])("a link in the attachment %s is refused", (component) => {
  const folder = mkdtempSync(join(tmpdir(), "pi-input-"));
  try {
    const storage = join(folder, "attachments");
    const id = join(storage, "id");
    const path = join(id, "name");
    mkdirSync(storage);
    writeFileSync(join(folder, "name"), "abcd");
    if (component === "folder") symlinkSync(folder, id);
    else {
      mkdirSync(id);
      symlinkSync(join(folder, "name"), path);
    }
    expect(() =>
      piInput(
        "1",
        "prompt",
        "",
        [{ kind: "file", name: "name", size: 4, mediaType: null, path }],
        false,
      ),
    ).toThrow("could not read");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
