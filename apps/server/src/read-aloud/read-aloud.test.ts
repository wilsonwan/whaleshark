import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxReadings, maxReadingsPerConnection, type ReadAloudState } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { openCloudKeys } from "../cloud-keys.ts";
import type { FakeVoiceScript } from "./fake-voice.ts";
import type { ReadAloudFiles } from "./files.ts";
import { ReadAloud } from "./read-aloud.ts";
import {
  testVoiceFiles as files,
  testVoiceRuntime,
  testVoiceSource as source,
} from "./test-voice.ts";

const folders: string[] = [];
const opened: ReadAloud[] = [];
afterEach(() => {
  for (const readAloud of opened.splice(0)) readAloud.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const owner = {};
const other = {};

function setup(
  script: FakeVoiceScript = {},
  voiceFiles: ReadAloudFiles = files,
  dataDir = mkdtempSync(join(tmpdir(), "read-aloud-")),
) {
  folders.push(dataDir);
  const logs: string[] = [];
  const states: ReadAloudState[] = [];
  const readAloud = new ReadAloud({
    dataDir,
    keys: openCloudKeys(dataDir, (line) => logs.push(line)).readAloud,
    files: voiceFiles,
    program: () => ({ backend: "fake", script: { samplesPerCharacter: 2, ...script } }),
    source,
    freeSpace: () => Promise.resolve(undefined),
    log: (line) => logs.push(line),
  });
  readAloud.subscribe((state) => states.push(state));
  opened.push(readAloud);
  return { readAloud, logs, states, dataDir };
}

async function ready(script?: FakeVoiceScript) {
  const parts = setup(script);
  await parts.readAloud.download();
  await vi.waitFor(() => expect(parts.readAloud.state().model.download.state).toBe("ready"));
  return parts;
}

const samples = (audio: string) => Buffer.from(audio, "base64").length / 2;

test("the state names the model, its size and its voices, and nothing is downloaded at first", () => {
  const { readAloud } = setup();
  expect(readAloud.state()).toEqual({
    model: {
      id: "test-voice",
      name: "Test voice",
      bytes: 15,
      licence: "MIT",
      download: { state: "absent" },
    },
    voices: [
      { id: "one", name: "One", language: "Test English" },
      { id: "two", name: "Two", language: "Test English" },
    ],
    engine: { state: "stopped" },
    cloud: expect.objectContaining({ customAddress: null }),
  });
  expect(() => readAloud.start(owner, { text: "Hi.", voice: "one", speed: 1 }, () => {})).toThrow(
    expect.objectContaining({ code: "model_missing" }),
  );
});

test("a reading gives its pieces in order, each made ahead, and ends with the last", async () => {
  const { readAloud, states, logs } = await ready();
  const onEnd = vi.fn();
  const text = "The build passed. Two tests were slow.\nDone.";
  const { reading, pieces } = readAloud.start(owner, { text, voice: "one", speed: 1 }, onEnd);
  expect(pieces).toEqual([
    { start: 0, end: 17 },
    { start: 18, end: 38 },
    { start: 39, end: 44 },
  ]);
  const first = await readAloud.next(owner, reading, undefined);
  expect(first).toMatchObject({ piece: 0, last: false });
  expect(samples(first.audio)).toBe(34);
  const second = await readAloud.next(owner, reading, 2);
  expect(second).toMatchObject({ piece: 1, last: false });
  expect(samples(second.audio)).toBe(40);
  const third = await readAloud.next(owner, reading, undefined);
  expect(third).toMatchObject({ piece: 2, last: true });
  expect(samples(third.audio)).toBe(5);
  expect(onEnd).toHaveBeenCalledOnce();
  await expect(readAloud.next(owner, reading, undefined)).rejects.toMatchObject({
    code: "not_found",
  });
  expect(states.map((state) => state.engine.state)).toContain("ready");
  expect(logs.join("\n")).not.toContain("build passed");
});

test("only its connection reads or stops a reading, and a stop ends it", async () => {
  const { readAloud } = await ready();
  const onEnd = vi.fn();
  const { reading } = readAloud.start(owner, { text: "One. Two.", voice: "two", speed: 1 }, onEnd);
  await expect(readAloud.next(other, reading, undefined)).rejects.toMatchObject({
    code: "not_found",
  });
  readAloud.stop(other, reading);
  expect(onEnd).not.toHaveBeenCalled();
  readAloud.stop(owner, reading);
  expect(onEnd).toHaveBeenCalledOnce();
  await expect(readAloud.next(owner, reading, undefined)).rejects.toMatchObject({
    code: "not_found",
  });
});

test("readings are limited for a connection and for the server", async () => {
  const { readAloud } = await ready();
  const start = (who: object) =>
    readAloud.start(who, { text: "Hi.", voice: "one", speed: 1 }, () => {});
  for (let index = 0; index < maxReadingsPerConnection; index++) start(owner);
  expect(() => start(owner)).toThrow(expect.objectContaining({ code: "limit_reached" }));
  const others = Array.from({ length: maxReadings - maxReadingsPerConnection }, () => ({}));
  for (const who of others) start(who);
  expect(() => start({})).toThrow(expect.objectContaining({ code: "limit_reached" }));
});

test("an unknown voice and a text with nothing to read are refused", async () => {
  const { readAloud } = await ready();
  expect(() => readAloud.start(owner, { text: "Hi.", voice: "three", speed: 1 }, () => {})).toThrow(
    expect.objectContaining({ code: "invalid_params" }),
  );
  expect(() => readAloud.start(owner, { text: " \n ", voice: "one", speed: 1 }, () => {})).toThrow(
    expect.objectContaining({ code: "invalid_params" }),
  );
});

test("a failed voice ends the reading with a failure, and the next reading starts it again", async () => {
  const { readAloud } = await ready({ crashOn: "crash" });
  const onEnd = vi.fn();
  const broken = readAloud.start(owner, { text: "Please crash.", voice: "one", speed: 1 }, onEnd);
  await expect(readAloud.next(owner, broken.reading, undefined)).rejects.toMatchObject({
    code: "failed",
  });
  expect(onEnd).toHaveBeenCalledOnce();
  expect(readAloud.state().engine.state).toBe("failed");
  const fine = readAloud.start(owner, { text: "Fine.", voice: "one", speed: 1 }, () => {});
  expect(await readAloud.next(owner, fine.reading, undefined)).toMatchObject({ last: true });
});

test("deleting the model ends every reading and removes its files", async () => {
  const { readAloud } = await ready({ delayMs: 200 });
  const onEnd = vi.fn();
  const { reading } = readAloud.start(owner, { text: "One. Two.", voice: "one", speed: 1 }, onEnd);
  const asked = readAloud.next(owner, reading, undefined);
  readAloud.deleteModel();
  await expect(asked).rejects.toMatchObject({ code: "not_found" });
  expect(onEnd).toHaveBeenCalledOnce();
  expect(readAloud.state().model.download).toEqual({ state: "absent" });
});

test("a second ask for the same reading while one waits is refused", async () => {
  const { readAloud } = await ready({ delayMs: 100 });
  const { reading } = readAloud.start(
    owner,
    { text: "One. Two.", voice: "one", speed: 1 },
    () => {},
  );
  const first = readAloud.next(owner, reading, undefined);
  await expect(readAloud.next(owner, reading, undefined)).rejects.toMatchObject({
    code: "conflict",
  });
  await expect(first).resolves.toMatchObject({ piece: 0 });
});

describe("a voice with a runtime to download", () => {
  const settled = async (readAloud: ReadAloud) =>
    vi.waitFor(() => expect(["ready", "failed"]).toContain(readAloud.state().model.download.state));

  test("downloads its archive with the model, unpacks the library beside it and drops the archive", async () => {
    const runtime = testVoiceRuntime("runtime library");
    const dataDir = mkdtempSync(join(tmpdir(), "read-aloud-"));
    const models = join(dataDir, "read-aloud", "models");
    const { readAloud, states, logs } = setup(
      { libraryPath: models },
      { ...files, runtime },
      dataDir,
    );
    expect(readAloud.state().model.bytes).toBe(15 + runtime.archive.bytes);
    await readAloud.download();
    await settled(readAloud);
    expect(readAloud.state().model.download).toEqual({ state: "ready" });
    expect(states.map((state) => state.model.download).at(-2)).toEqual({
      state: "downloading",
      received: 15 + runtime.archive.bytes,
      total: 15 + runtime.archive.bytes,
    });
    expect(readFileSync(join(models, "libonnxruntime.so.1"), "utf8")).toBe("runtime library");
    expect(readdirSync(models)).not.toContain(runtime.archive.file);
    expect(logs).toContain("Unpacked libonnxruntime.so.1");
    const { reading } = readAloud.start(owner, { text: "Hi.", voice: "one", speed: 1 }, () => {});
    expect(await readAloud.next(owner, reading, undefined)).toMatchObject({ last: true });
  });

  test("a model downloaded before needs only the runtime, and deleting removes the library", async () => {
    const before = await ready();
    before.readAloud.close();
    const runtime = testVoiceRuntime();
    const { readAloud, states } = setup({}, { ...files, runtime }, before.dataDir);
    expect(readAloud.state().model.download).toEqual({ state: "absent" });
    await readAloud.download();
    expect(states[0]?.model.download).toEqual({
      state: "downloading",
      received: 0,
      total: runtime.archive.bytes,
    });
    await settled(readAloud);
    expect(readAloud.state().model.download).toEqual({ state: "ready" });
    readAloud.deleteModel();
    expect(existsSync(join(before.dataDir, "read-aloud", "models", "libonnxruntime.so.1"))).toBe(
      false,
    );
  });

  test("a library that does not match leaves read-aloud off with a message and keeps no part of it", async () => {
    const runtime = testVoiceRuntime("runtime library", "another library");
    const { readAloud, dataDir } = setup({}, { ...files, runtime });
    await readAloud.download();
    await settled(readAloud);
    expect(readAloud.state().model.download).toEqual({
      state: "failed",
      code: "checksum_mismatch",
      message: "The archive's libonnxruntime.so.1 does not match its checksum",
    });
    expect(
      readdirSync(join(dataDir, "read-aloud", "models")).filter(
        (name) => name.startsWith("lib") || name.startsWith("runtime"),
      ),
    ).toEqual([]);
    expect(() => readAloud.start(owner, { text: "Hi.", voice: "one", speed: 1 }, () => {})).toThrow(
      expect.objectContaining({ code: "model_missing" }),
    );
  });
});
