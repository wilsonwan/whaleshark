import {
  cloudProviders,
  dictationStateSchema,
  encodeMessage,
  errorCode,
  maxDictationModels,
  maxDictationModelIdLength,
  maxDictationModelTextLength,
  maxDownloadCodeLength,
  maxDownloadMessageLength,
  maxEngineMessageLength,
  type DictationDevice,
  type DictationState,
} from "@whaleshark/protocol";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { openCloudKeys } from "../cloud-keys.ts";
import type { EngineProgram } from "./child-engine.ts";
import { Dictation } from "./dictation.ts";
import type { DownloadSource } from "./download-source.ts";
import { fakeGpu, fakeLibraryVersion, type FakeScript } from "./fake-backend.ts";
import { modelList, type HubFile, type ModelEntry, type ModelList } from "./models.ts";
import { StepServer } from "./engine-test-support.ts";
import { EngineClosed } from "./speech-engine.ts";
import {
  TestClock,
  filePath,
  randomContent,
  serveContent,
  startLocalServer,
  testFile,
} from "./test-downloads.ts";

const contents = {
  first: randomContent(4096),
  second: randomContent(2048),
  voice: randomContent(1024),
};

const entry = (id: string, file: HubFile, liveText = false): ModelEntry => ({
  ...file,
  id,
  name: `Model ${id}`,
  licence: "MIT",
  languages: "English",
  hears: ["en"],
  wordList: liveText,
  liveText,
});

const list: ModelList = {
  models: [
    entry("first", testFile("first", contents.first)),
    entry("second", testFile("second", contents.second)),
  ],
  voiceDetection: testFile("voice", contents.voice),
};

const idleCloseMs = 15 * 60_000;

const noNetwork: DownloadSource = {
  get: () => Promise.reject(new Error("This test downloads nothing")),
};

const folders: string[] = [];
const dictations: Dictation[] = [];

afterEach(async () => {
  await Promise.all(dictations.splice(0).map((dictation) => dictation.close()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

interface SetupOptions {
  scripts?: FakeScript[];
  models?: ModelList;
  device?: DictationDevice;
  downloaded?: boolean;
  source?: DownloadSource;
  dataDir?: string;
}

function dataFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "ws-dictation-"));
  folders.push(folder);
  return folder;
}

function modelsFolder(dataDir: string): string {
  return join(dataDir, "dictation", "models");
}

function placeFiles(dataDir: string): void {
  mkdirSync(modelsFolder(dataDir), { recursive: true });
  writeFileSync(join(modelsFolder(dataDir), list.models[0]!.file), contents.first);
  writeFileSync(join(modelsFolder(dataDir), list.models[1]!.file), contents.second);
  writeFileSync(join(modelsFolder(dataDir), list.voiceDetection.file), contents.voice);
}

function setup(options: SetupOptions = {}) {
  const dataDir = options.dataDir ?? dataFolder();
  if (options.downloaded ?? true) placeFiles(dataDir);
  const scripts = options.scripts ?? [{ name: "echo" }];
  let starts = 0;
  const program = (): EngineProgram => ({
    backend: "fake",
    script: scripts[Math.min(starts++, scripts.length - 1)]!,
  });
  const clock = new TestClock();
  const logs: string[] = [];
  const dictation = new Dictation({
    dataDir,
    keys: openCloudKeys(dataDir, (line) => logs.push(line)).dictation,
    list: options.models ?? list,
    program,
    source: options.source ?? noNetwork,
    clock,
    log: (line) => logs.push(line),
  });
  dictations.push(dictation);
  if (options.device !== undefined) dictation.configure({ device: options.device });
  const states: DictationState[] = [];
  dictation.subscribe((state) => states.push(state));
  return {
    dataDir,
    dictation,
    clock,
    logs,
    states,
    pids: () =>
      logs.flatMap((line) => {
        const match = /^Started the speech engine process (\d+)$/.exec(line);
        return match ? [Number(match[1])] : [];
      }),
    gpuFailures: () => logs.filter((line) => line.startsWith("The GPU failed")).length,
    gpuFile: () => join(dataDir, "dictation", "gpu.json"),
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number): Promise<void> {
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 5 });
}

async function stopped(dictation: Dictation): Promise<void> {
  await vi.waitFor(() => expect(dictation.state().engine).toEqual({ state: "stopped" }), {
    timeout: 10_000,
    interval: 5,
  });
}

function speech(milliseconds: number): Int16Array {
  return new Int16Array((milliseconds * 16000) / 1000).fill(8000);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("the engine's process", () => {
  test("it ends 15 minutes after the last call, and not while a dictation holds it, and the next use starts a new one", async () => {
    const { dictation, clock, pids } = setup();
    const hold = await dictation.open();
    const [pid] = pids();
    clock.advance(idleCloseMs * 2);
    await hold.transcribe(speech(100), { wordList: [] });
    clock.advance(idleCloseMs * 2);
    expect(await hold.transcribe(speech(100), { wordList: [] })).toBe("piece 2: 100 ms");
    expect(alive(pid!)).toBe(true);
    hold.release();
    clock.advance(idleCloseMs - 1);
    expect(dictation.state().engine).toEqual({ state: "ready" });
    clock.advance(1);
    await stopped(dictation);
    await gone(pid!);
    expect(dictation.state().using).toBeNull();
    const next = await dictation.open();
    expect(pids()).toHaveLength(2);
    expect(await next.transcribe(speech(100), { wordList: [] })).toBe("piece 1: 100 ms");
    next.release();
  });
});

describe("a close", () => {
  let steps: StepServer;
  const slow = () => ({ name: "slow", steps: steps.path }) as const;

  beforeEach(async () => {
    steps = await StepServer.start();
  });

  afterEach(async () => {
    await steps.stop();
  });

  test("during a call on the GPU settles the call, remembers no GPU failure and starts nothing", async () => {
    const { dictation, pids, gpuFile } = setup({ scripts: [slow()] });
    const opening = dictation.open();
    steps.release(await steps.waiting());
    const hold = await opening;
    expect(dictation.state().using).toBe("gpu");
    const call = rejection(hold.transcribe(speech(100), { wordList: [] }));
    await steps.waiting();
    await dictation.close();
    expect(await call).toBeInstanceOf(EngineClosed);
    expect(existsSync(gpuFile())).toBe(false);
    expect(pids()).toHaveLength(1);
    await gone(pids()[0]!);
    expect(dictation.state()).toMatchObject({ engine: { state: "stopped" }, using: null });
    expect(dictation.state().gpu).toEqual({ state: "available" });
    hold.release();
  });

  test("a close while the files are checked ends the check, and nothing is written after it", async () => {
    const { dataDir, dictation, pids } = setup();
    const opening = rejection(dictation.open());
    await dictation.close();
    rmSync(dataDir, { recursive: true });
    expect(await opening).toBeInstanceOf(EngineClosed);
    expect(existsSync(dataDir)).toBe(false);
    expect(pids()).toEqual([]);
  });

  test("is final: a use after it starts no process, on the auto and the cpu setting", async () => {
    for (const device of ["auto", "cpu"] as const) {
      const { dictation, pids } = setup({ device });
      await dictation.close();
      expect(await rejection(dictation.open())).toBeInstanceOf(EngineClosed);
      expect(pids()).toEqual([]);
      expect(dictation.state().engine).toEqual({ state: "stopped" });
    }
  });
});

describe("the GPU", () => {
  test("a GPU that fails on the gpu setting: the CPU is used, the failure remembered, and a reset tries the GPU again", async () => {
    const { dictation, clock, gpuFailures, gpuFile } = setup({
      device: "gpu",
      scripts: [{ name: "gpu-fails" }],
    });
    const hold = await dictation.open();
    expect(dictation.state()).toMatchObject({
      engine: { state: "ready" },
      using: "cpu",
      gpu: { state: "failed" },
    });
    expect(await hold.transcribe(speech(200), { wordList: [] })).toBe("piece 1: 200 ms");
    hold.release();
    expect(JSON.parse(readFileSync(gpuFile(), "utf8"))).toMatchObject({
      device: fakeGpu.id,
      library: fakeLibraryVersion,
    });
    expect(statSync(gpuFile()).mode & 0o777).toBe(0o600);
    expect(gpuFailures()).toBe(1);

    clock.advance(idleCloseMs);
    await stopped(dictation);
    (await dictation.open()).release();
    expect(dictation.state().using).toBe("cpu");
    expect(gpuFailures()).toBe(1);

    dictation.resetGpu();
    expect(dictation.state().gpu).toEqual({ state: "available" });
    clock.advance(idleCloseMs);
    await stopped(dictation);
    (await dictation.open()).release();
    expect(gpuFailures()).toBe(2);
    expect(dictation.state().using).toBe("cpu");
  });

  test("a remembered failure is read at start and sends the load straight to the CPU", async () => {
    const dataDir = dataFolder();
    const failure = {
      device: fakeGpu.id,
      library: fakeLibraryVersion,
      at: "2026-12-01T10:00:00.000Z",
      message: "The GPU failed: out of device memory",
    };
    mkdirSync(join(dataDir, "dictation"), { recursive: true });
    writeFileSync(join(dataDir, "dictation", "gpu.json"), JSON.stringify(failure));
    const { dictation, logs } = setup({ dataDir, scripts: [{ name: "gpu-crashes" }] });
    expect(dictation.state().gpu).toEqual({ state: "failed", message: failure.message });
    (await dictation.open()).release();
    expect(dictation.state().using).toBe("cpu");
    expect(logs.filter((line) => line.startsWith("The GPU failed"))).toEqual([]);
  });

  test.each([
    ["another library version", { device: fakeGpu.id, library: "fake-0.9.0" }],
    ["another device", { device: "another-gpu", library: fakeLibraryVersion }],
  ])("a failure remembered for %s tries the GPU again", async (_name, remembered) => {
    const dataDir = dataFolder();
    mkdirSync(join(dataDir, "dictation"), { recursive: true });
    writeFileSync(
      join(dataDir, "dictation", "gpu.json"),
      JSON.stringify({ ...remembered, at: "2026-12-01T10:00:00.000Z", message: "The GPU failed" }),
    );
    const { dictation } = setup({ dataDir });
    (await dictation.open()).release();
    expect(dictation.state()).toMatchObject({ using: "gpu", gpu: { state: "available" } });
  });

  test("with no GPU, auto uses the CPU and remembers nothing", async () => {
    const { dictation, gpuFile } = setup({ scripts: [{ name: "no-gpu" }] });
    (await dictation.open()).release();
    expect(dictation.state()).toMatchObject({ using: "cpu", gpu: { state: "none" } });
    expect(() => statSync(gpuFile())).toThrow();
  });

  test("cpu never tries the GPU", async () => {
    const { dictation, gpuFile, gpuFailures } = setup({
      device: "cpu",
      scripts: [{ name: "gpu-crashes" }],
    });
    (await dictation.open()).release();
    expect(dictation.state().using).toBe("cpu");
    expect(gpuFailures()).toBe(0);
    expect(() => statSync(gpuFile())).toThrow();
  });

  test("a crash on the GPU in a call is a GPU failure, and the transcription is tried again on the CPU", async () => {
    const { dictation, gpuFailures } = setup({
      scripts: [{ name: "crash-on-transcribe" }, { name: "echo" }],
    });
    const hold = await dictation.open();
    expect(dictation.state().using).toBe("gpu");
    expect(await hold.transcribe(speech(300), { wordList: [] })).toBe("piece 1: 300 ms");
    expect(dictation.state()).toMatchObject({ using: "cpu", gpu: { state: "failed" } });
    expect(gpuFailures()).toBe(1);
    hold.release();
  });
});

describe("the settings", () => {
  const settingsFile = (dataDir: string) => join(dataDir, "dictation", "settings.json");

  test.each([
    ["a file that cannot be read", "{ not json", { model: "first", device: "auto" }, 1],
    [
      "an unknown value next to a known one",
      JSON.stringify({ model: "second", device: "tpu" }),
      { model: "second", device: "auto" },
      1,
    ],
  ])(
    "%s gives the defaults for what is missing, and logs once per bad file",
    (_name, content, state, lines) => {
      const dataDir = dataFolder();
      if (content !== undefined) {
        mkdirSync(join(dataDir, "dictation"), { recursive: true });
        writeFileSync(settingsFile(dataDir), content);
      }
      const { dictation, logs } = setup({ dataDir, downloaded: false });
      expect(dictation.state()).toMatchObject(state);
      expect(logs).toHaveLength(lines);
    },
  );

  test("a change is kept in the file with mode 0600, and read again at start", () => {
    const { dataDir, dictation, states } = setup({ downloaded: false });
    const umask = process.umask(0);
    try {
      dictation.configure({ model: "second" });
      dictation.configure({ device: "cpu" });
    } finally {
      process.umask(umask);
    }
    expect(states.at(-1)).toMatchObject({ model: "second", device: "cpu" });
    expect(statSync(settingsFile(dataDir)).mode & 0o777).toBe(0o600);
    expect(statSync(join(dataDir, "dictation")).mode & 0o777).toBe(0o700);
    const again = setup({ dataDir, downloaded: false });
    expect(again.dictation.state()).toMatchObject({ model: "second", device: "cpu" });
  });

  test("instructions and cues survive a restart on this computer and can be cleared independently", () => {
    const { dictation, dataDir } = setup({ downloaded: false });
    expect(dictation.state()).toMatchObject({
      cleanUp: false,
      cleanUpInstructions: "",
      correctionPhrase: "",
    });
    dictation.configure({
      cleanUpInstructions: "Use full stops",
      correctionPhrase: "replace that",
    });
    const next = setup({ dataDir, downloaded: false }).dictation;
    expect(next.state()).toMatchObject({
      cleanUp: false,
      cleanUpInstructions: "Use full stops",
      correctionPhrase: "replace that",
    });
    next.configure({ cleanUpInstructions: "" });
    expect(next.state()).toMatchObject({
      cleanUpInstructions: "",
      correctionPhrase: "replace that",
    });
    next.configure({ correctionPhrase: "" });
    expect(setup({ dataDir, downloaded: false }).dictation.state()).toMatchObject({
      cleanUpInstructions: "",
      correctionPhrase: "",
    });
  });

  test("clean-up is opt-in, survives restart and preserves cloud consent and a loaded engine", async () => {
    const { dictation, dataDir, pids, states } = setup();
    expect(dictation.state().cleanUp).toBe(false);
    dictation.configure({
      model: "second",
      device: "cpu",
      cloudModels: { groq: "speech" },
      cloudFallback: true,
      cleanUp: true,
    });
    dictation.consent({ provider: "groq", given: true });
    (await dictation.open()).release();
    const before = dictation.state();
    expect(before.cloud?.providers.find(({ id }) => id === "groq")?.consented).toBe(true);
    dictation.configure({ cleanUp: false });
    expect(states.at(-1)).toEqual({ ...before, cleanUp: false });
    (await dictation.open()).release();
    expect(pids()).toHaveLength(1);
    dictation.configure({ cleanUp: true });
    dictation.configure({ cloudFallback: false });
    expect(dictation.state().cleanUp).toBe(true);
    expect(setup({ dataDir, downloaded: false }).dictation.state()).toMatchObject({
      cleanUp: true,
      model: "second",
      device: "cpu",
      cloud: { cloudFallback: false },
    });
    for (const cleanUp of [undefined, "true", 1, null]) {
      writeFileSync(
        settingsFile(dataDir),
        JSON.stringify({ model: "second", device: "cpu", cleanUp }),
      );
      expect(setup({ dataDir, downloaded: false }).dictation.state().cleanUp).toBe(false);
    }
  });

  test("a model somebody chose is the one recommended, also after a restart", () => {
    const dataDir = dataFolder();
    const languages = ["th"];
    const { dictation } = setup({ dataDir, downloaded: false });
    expect(dictation.recommend(languages)).toBeNull();
    dictation.configure({ device: "cpu" });
    expect(dictation.recommend(languages)).toBeNull();
    dictation.configure({ model: "first" });
    expect(dictation.recommend(languages)).toBe("first");
    expect(setup({ dataDir, downloaded: false }).dictation.recommend(languages)).toBe("first");
    writeFileSync(settingsFile(dataDir), JSON.stringify({ model: "second", device: "cpu" }));
    expect(setup({ dataDir, downloaded: false }).dictation.recommend(languages)).toBe("second");
  });

  test("a change while a dictation holds the engine waits until it is released", async () => {
    const { dictation, pids } = setup();
    const hold = await dictation.open();
    dictation.configure({ model: "second" });
    expect(await hold.transcribe(speech(100), { wordList: [] })).toBe("piece 1: 100 ms");
    expect(alive(pids()[0]!)).toBe(true);
    hold.release();
    await stopped(dictation);
    const next = await dictation.open();
    expect(next.model.id).toBe("second");
    next.release();
  });
});

describe("the models", () => {
  test("the library's answer replaces the list's claim after a load, and the difference is logged", async () => {
    const { dictation, logs } = setup({ scripts: [{ name: "stream" }] });
    expect(dictation.state().models[0]).toMatchObject({ liveText: false, wordList: false });
    const hold = await dictation.open();
    expect(hold.model).toEqual({ id: "first", liveText: true, wordList: true });
    expect(dictation.state().models[0]).toMatchObject({ liveText: true, wordList: true });
    expect(logs.filter((line) => line.startsWith("The library reports"))).toHaveLength(1);
    hold.release();
  });

  test("a model file deleted by hand is found missing at the next load and shows as absent", async () => {
    const { dataDir, dictation } = setup();
    expect(dictation.state().models[0]!.download).toEqual({ state: "ready" });
    rmSync(join(modelsFolder(dataDir), list.models[0]!.file));
    const error = await rejection(dictation.open());
    expect(error).toMatchObject({ code: errorCode.notFound });
    expect(dictation.state().models[0]!.download).toEqual({ state: "absent" });
  });

  test("a model is ready only with the voice detection file", () => {
    const dataDir = dataFolder();
    placeFiles(dataDir);
    rmSync(join(modelsFolder(dataDir), list.voiceDetection.file));
    const { dictation } = setup({ dataDir, downloaded: false });
    expect(dictation.state().models[0]!.download).toEqual({ state: "absent" });
  });

  test("a model held by a dictation cannot be deleted; an idle one can, and its engine ends", async () => {
    const { dataDir, dictation, pids } = setup();
    const hold = await dictation.open();
    expect(await rejection(dictation.deleteModel("first"))).toMatchObject({
      code: errorCode.dictationBusy,
    });
    hold.release();
    await dictation.deleteModel("first");
    await gone(pids()[0]!);
    expect(dictation.state().models[0]!.download).toEqual({ state: "absent" });
    expect(() => statSync(join(modelsFolder(dataDir), list.models[0]!.file))).toThrow();
    expect(statSync(join(modelsFolder(dataDir), list.voiceDetection.file)).isFile()).toBe(true);
  });
});

describe("downloads", () => {
  test("the first model brings the voice detection file, and a second download is busy", async () => {
    const server = await startLocalServer();
    try {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.route(
        `/${list.voiceDetection.repository}/resolve/${list.voiceDetection.revision}/${list.voiceDetection.file}`,
        (request, response) => serveContent(contents.voice, request, response),
      );
      const first = list.models[0]!;
      server.route(
        `/${first.repository}/resolve/${first.revision}/${first.file}`,
        async (request, response) => {
          await released;
          await serveContent(contents.first, request, response);
        },
      );
      const { dictation } = setup({ downloaded: false, source: server.source });
      await dictation.download("first");
      expect(dictation.state().models[0]!.download).toMatchObject({ state: "downloading" });
      expect(await rejection(dictation.download("second"))).toMatchObject({
        code: errorCode.downloadBusy,
      });
      release();
      await vi.waitFor(
        () => expect(dictation.state().models[0]!.download).toEqual({ state: "ready" }),
        { timeout: 10_000, interval: 5 },
      );
      expect(server.requests.map((request) => request.path)).toEqual([
        expect.stringContaining(list.voiceDetection.file),
        expect.stringContaining(first.file),
      ]);
    } finally {
      await server.close();
    }
  });

  test("a cancel stops the download and the model shows as absent", async () => {
    const server = await startLocalServer();
    try {
      const first = list.models[0]!;
      server.route(
        `/${list.voiceDetection.repository}/resolve/${list.voiceDetection.revision}/${list.voiceDetection.file}`,
        (request, response) => serveContent(contents.voice, request, response, { holdAfter: 100 }),
      );
      const { dictation } = setup({ downloaded: false, source: server.source });
      await dictation.download(first.id);
      dictation.cancelDownload(first.id);
      await vi.waitFor(
        () => expect(dictation.state().models[0]!.download).toEqual({ state: "absent" }),
        { timeout: 10_000, interval: 5 },
      );
      await dictation.download("second");
      expect(dictation.state().models[1]!.download).toMatchObject({ state: "downloading" });
    } finally {
      await server.close();
    }
  });

  test("not enough free space refuses the download before it starts", async () => {
    const dataDir = dataFolder();
    const dictation = new Dictation({
      dataDir,
      keys: openCloudKeys(dataDir, () => {}).dictation,
      list,
      program: () => ({ backend: "fake", script: { name: "echo" } }),
      source: noNetwork,
      freeSpace: async () => 1024,
      log: () => {},
    });
    dictations.push(dictation);
    expect(await rejection(dictation.download("first"))).toMatchObject({
      code: errorCode.noSpace,
    });
    expect(dictation.state().models[0]!.download).toEqual({ state: "absent" });
    await expect(dictation.download("second")).rejects.toMatchObject({ code: errorCode.noSpace });
  });
});

describe("the state", () => {
  test("the largest subscription reply and change event fit in one frame each", () => {
    const longest = (length: number) => '"'.repeat(length);
    const failure = {
      state: "failed",
      code: errorCode.checksumMismatch,
      message: longest(maxDownloadMessageLength),
    };
    const local = {
      models: modelList.models.map((model) => ({
        id: model.id,
        name: model.name,
        bytes: model.bytes,
        licence: model.licence,
        languages: model.languages,
        wordList: model.wordList,
        liveText: model.liveText,
        measured: model.measured,
        download: failure,
      })),
      model: "parakeet-unified-en",
      device: "auto",
      engine: { state: "failed", message: longest(maxEngineMessageLength) },
      using: null,
      gpu: { state: "failed", message: longest(maxEngineMessageLength) },
      dictating: false,
    };
    expect(Buffer.byteLength(JSON.stringify(local))).toBeLessThan(9 * 1024);
    const prefix = "https://a/";
    const state = {
      ...local,
      cleanUp: false,
      cloud: {
        provider: "openrouter",
        cloudFallback: false,
        customAddress: prefix + "\u0001".repeat(2048 - prefix.length),
        providers: cloudProviders.map((id) => ({
          id,
          keySet: false,
          consented: false,
          model: "m".repeat(200),
        })),
        voiceDetection: failure,
      },
    };
    const previous = {
      ...state,
      models: state.models
        .filter(({ id }) => id !== "whisper-small")
        .map((model) =>
          model.id === "parakeet-tdt-v3"
            ? { ...model, name: "Parakeet TDT 0.6B v3 (25 languages)" }
            : model,
        ),
    };
    for (const [data, replyBytes, eventBytes] of [
      [previous, 22_779, 22_782],
      [state, 23_581, 23_584],
    ] as const) {
      expect(dictationStateSchema.parse(data)).toEqual(data);
      const reply = encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result: data });
      const event = encodeMessage({ type: "event", name: "dictation.changed", data });
      expect(reply.byteLength).toBe(replyBytes);
      expect(event.byteLength).toBe(eventBytes);
    }
    const escaped = (length: number) => "\u0001".repeat(length);
    const download = {
      state: "failed",
      code: escaped(maxDownloadCodeLength),
      message: escaped(maxDownloadMessageLength),
    };
    const id = "m".repeat(maxDictationModelIdLength);
    const name = escaped(maxDictationModelTextLength);
    const failed = { state: "failed", message: escaped(maxEngineMessageLength) };
    const largest = dictationStateSchema.parse({
      ...state,
      model: id,
      engine: failed,
      gpu: failed,
      using: "cpu",
      models: Array.from({ length: maxDictationModels }, () => ({
        id,
        name,
        licence: name,
        languages: name,
        bytes: Number.MAX_SAFE_INTEGER,
        wordList: false,
        liveText: false,
        download,
      })),
      cloud: { ...state.cloud, customAddress: escaped(2048), voiceDetection: download },
    });
    expect(largest.models).toHaveLength(64);
    expect(largest.cloud?.providers).toHaveLength(5);
    for (const frame of [
      encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result: largest }),
      encodeMessage({ type: "event", name: "dictation.changed", data: largest }),
    ])
      expect(frame.byteLength).toBeLessThan(512 * 1024);
  });
});

test.each([true, false])(
  "cloud setup downloads only the detector and checks its digest (valid %s)",
  async (valid) => {
    const server = await startLocalServer();
    try {
      const path = filePath(list.voiceDetection);
      server.route(path, (req, res) =>
        serveContent(valid ? contents.voice : Buffer.alloc(contents.voice.length), req, res),
      );
      const { dictation, states, logs, dataDir } = setup({
        downloaded: false,
        source: server.source,
      });
      dictation.configure({ provider: "groq" });
      dictation.consent({ provider: "groq", given: true });
      dictation.setKey("groq", "example-only");
      if (valid) {
        const hold = await dictation.open();
        expect(await hold.detectVoice(new Int16Array(512))).toHaveLength(1);
        expect(hold.model).toEqual({ id: "cloud.groq", liveText: false, wordList: true });
        hold.release();
        expect(dictation.state().cloud?.voiceDetection.state).toBe("ready");
        expect(dictation.state().using).toBe("cpu");
      } else {
        await expect(dictation.open()).rejects.toMatchObject({ code: "checksum_mismatch" });
        expect(dictation.state().cloud?.voiceDetection).toMatchObject({
          state: "failed",
          code: "checksum_mismatch",
        });
        expect(existsSync(join(modelsFolder(dataDir), list.voiceDetection.file))).toBe(false);
      }
      expect(states.some((state) => state.cloud?.voiceDetection.state === "downloading")).toBe(
        true,
      );
      expect(server.requests.map((request) => request.path)).toEqual([path]);
      expect(logs.some((line) => line.includes("Loaded the speech model"))).toBe(false);
    } finally {
      await server.close();
    }
  },
);

test("a cloud begin cannot start a second download of the detector", async () => {
  const server = await startLocalServer();
  try {
    server.route(filePath(list.voiceDetection), (req, res) =>
      serveContent(contents.voice, req, res, { holdAfter: 100 }),
    );
    const { dictation } = setup({ downloaded: false, source: server.source });
    await dictation.download("first");
    dictation.configure({ provider: "openai" });
    dictation.consent({ provider: "openai", given: true });
    dictation.setKey("openai", "example-only");
    await expect(dictation.open()).rejects.toMatchObject({ code: "download_busy" });
    dictation.cancelDownload("first");
    await vi.waitFor(() => expect(dictation.state().models[0]?.download.state).toBe("absent"), {
      timeout: 10_000,
      interval: 5,
    });
  } finally {
    await server.close();
  }
});

test.each(["download", "verify"])(
  "a successful detector %s clears a previous checksum failure",
  async (recovery) => {
    const server = await startLocalServer();
    try {
      const path = filePath(list.voiceDetection);
      server.route(path, (req, res) => serveContent(Buffer.alloc(contents.voice.length), req, res));
      const { dictation, dataDir, states } = setup({ downloaded: false, source: server.source });
      dictation.configure({ provider: "groq" });
      dictation.consent({ provider: "groq", given: true });
      dictation.setKey("groq", "example-only");
      await expect(dictation.open()).rejects.toMatchObject({ code: "checksum_mismatch" });
      expect(dictation.state().cloud?.voiceDetection.state).toBe("failed");
      if (recovery === "download") {
        server.route(path, (req, res) => serveContent(contents.voice, req, res));
        let detectorAtModelRequest: string | undefined;
        server.route(filePath(list.models[0]!), (req, res) => {
          detectorAtModelRequest = states.at(-1)?.cloud?.voiceDetection.state;
          return serveContent(contents.first, req, res);
        });
        await dictation.download("first");
        await vi.waitFor(() => expect(dictation.state().models[0]?.download.state).toBe("ready"), {
          timeout: 10_000,
          interval: 5,
        });
        expect(detectorAtModelRequest).toBe("ready");
        expect(states.at(-1)?.cloud?.voiceDetection).toEqual({ state: "ready" });
      } else {
        writeFileSync(join(modelsFolder(dataDir), list.voiceDetection.file), contents.voice);
      }
      const hold = await dictation.open();
      expect(await hold.detectVoice(new Int16Array(512))).toHaveLength(1);
      expect(dictation.state().cloud?.voiceDetection).toEqual({ state: "ready" });
      expect(states.at(-1)?.cloud?.voiceDetection).toEqual({ state: "ready" });
      hold.release();
    } finally {
      await server.close();
    }
  },
);

describe("recognition options", () => {
  test("the last release renews two minutes and changing the delay counts time already idle", async () => {
    const { dictation, clock, pids } = setup();
    expect(dictation.state().unloadAfterMinutes).toBe(15);
    (await dictation.open()).release();
    clock.advance(60_000);
    dictation.configure({ unloadAfterMinutes: 2 });
    clock.advance(59_999);
    const again = await dictation.open();
    clock.advance(120_000);
    again.release();
    clock.advance(119_999);
    expect(dictation.state().engine.state).toBe("ready");
    expect(pids()).toHaveLength(1);
    clock.advance(1);
    await stopped(dictation);
    const next = await dictation.open();
    next.release();
    dictation.configure({ unloadAfterMinutes: null });
    clock.advance(90_000);
    dictation.configure({ unloadAfterMinutes: 2 });
    clock.advance(30_000);
    await stopped(dictation);
    expect(pids()).toHaveLength(2);
  });
  test("a call that completes after release gets the whole delay", async () => {
    const { dictation, clock } = setup();
    dictation.configure({ unloadAfterMinutes: 2 });
    const hold = await dictation.open();
    const result = hold.transcribe(speech(100), { wordList: [] });
    hold.release();
    clock.advance(5000);
    await result;
    clock.advance(119999);
    expect(dictation.state()).toMatchObject({ engine: { state: "ready" }, engineBusy: false });
    clock.advance(1);
    await stopped(dictation);
  });
  test("never, manual unload, busy loading and held, immediate release after an outstanding call and reuse", async () => {
    const { dictation, clock, states } = setup();
    await dictation.unload();
    dictation.configure({ unloadAfterMinutes: null });
    const opening = dictation.open();
    await expect(dictation.unload()).rejects.toMatchObject({ code: errorCode.dictationBusy });
    const hold = await opening;
    await expect(dictation.unload()).rejects.toMatchObject({ code: errorCode.dictationBusy });
    hold.release();
    clock.advance(24 * 60 * 60_000);
    expect(dictation.state().engine.state).toBe("ready");
    await dictation.unload();
    expect(states.at(-1)).toMatchObject({
      engine: { state: "stopped" },
      using: null,
      unloadAfterMinutes: null,
    });
    const next = await dictation.open();
    dictation.configure({ unloadAfterMinutes: 0 });
    const call = next.transcribe(speech(100), { wordList: [] });
    next.release();
    expect(dictation.state()).toMatchObject({ engineBusy: true, dictating: false });
    await expect(dictation.unload()).rejects.toMatchObject({ code: errorCode.dictationBusy });
    expect(await call).toBe("piece 1: 100 ms");
    await stopped(dictation);
    expect(dictation.state().models[0]?.download.state).toBe("ready");
  });
  const models = {
    ...list,
    models: [
      {
        ...list.models[0]!,
        languageCodes: ["fr", "en"],
        hears: ["fr", "en"],
        canTranslateToEnglish: true,
      },
      list.models[1]!,
    ],
  };
  test("partial updates survive restart, model changes reset incompatible choices together and explicit mistakes fail", () => {
    const { dictation, dataDir, states } = setup({ models });
    dictation.configure({
      language: "fr",
      translateToEnglish: true,
      removeFillers: false,
      unloadAfterMinutes: null,
    });
    dictation.configure({ liveText: false, filterSilence: false });
    expect(setup({ models, dataDir }).dictation.recognition).toEqual({
      language: "fr",
      translateToEnglish: true,
      filterSilence: false,
      removeFillers: false,
      liveText: false,
      unloadAfterMinutes: null,
    });
    dictation.configure({ model: "second" });
    expect(states).toHaveLength(3);
    expect(states.at(-1)).toMatchObject({
      model: "second",
      language: null,
      translateToEnglish: false,
    });
    expect(() => dictation.configure({ language: "fr" })).toThrow(/language/);
    expect(() => dictation.configure({ translateToEnglish: true })).toThrow(/translate/);
    writeFileSync(
      join(dataDir, "dictation", "settings.json"),
      JSON.stringify({
        language: "zz",
        unloadAfterMinutes: 12,
        filterSilence: 0,
        liveText: "no",
        removeFillers: null,
      }),
    );
    expect(setup({ dataDir }).dictation.recognition).toEqual({
      language: null,
      translateToEnglish: false,
      filterSilence: true,
      removeFillers: true,
      liveText: true,
      unloadAfterMinutes: 15,
    });
  });
  test("the child receives language and translation only when the loaded model supports them", async () => {
    for (const translate of [true, false]) {
      const { dictation } = setup({
        models,
        scripts: [{ name: "options", languages: translate ? ["fr"] : [], translate }],
      });
      dictation.configure({ language: "fr", translateToEnglish: true });
      const snapshot = dictation.recognition;
      const hold = await dictation.open();
      const language = translate ? "fr" : null;
      expect(dictation.state()).toMatchObject({ language, translateToEnglish: translate });
      dictation.configure({ language: null, translateToEnglish: false });
      expect(await hold.transcribe(speech(100), { wordList: [], ...snapshot })).toBe(
        JSON.stringify([language, translate]),
      );
      hold.release();
    }
  });
});

test.each([true, false])(
  "the translation download uses the catalogue revision and checks the bytes (valid %s)",
  async (valid) => {
    const { bytes, sha256 } = testFile("translated", contents.first);
    const translation = {
      ...modelList.models.find((model) => model.id === "whisper-small")!,
      bytes,
      sha256,
    };
    const models = { ...list, models: [...list.models, translation] };
    const paths: string[] = [];
    const source: DownloadSource = {
      async get(url) {
        paths.push(url.pathname);
        const content = valid ? contents.first : Buffer.alloc(bytes);
        return {
          status: 200,
          location: undefined,
          contentRange: undefined,
          body: (async function* () {
            yield content;
          })(),
        };
      },
    };
    const { dictation, dataDir } = setup({ models, source });
    await dictation.download(translation.id);
    await vi.waitFor(() =>
      expect(dictation.state().models.at(-1)?.download.state).toBe(valid ? "ready" : "failed"),
    );
    expect(paths).toEqual([
      `/${translation.repository}/resolve/${translation.revision}/${translation.file}`,
    ]);
    if (!valid) {
      expect(dictation.state().models.at(-1)?.download).toMatchObject({
        code: "checksum_mismatch",
      });
      return;
    }
    dictation.configure({ model: translation.id, language: "fr", translateToEnglish: true });
    const again = setup({ dataDir, models, downloaded: false });
    expect(again.dictation.state()).toMatchObject({
      model: translation.id,
      language: "fr",
      translateToEnglish: true,
    });
    (await again.dictation.open()).release();
    await again.dictation.unload();
    expect(again.dictation.state().models.at(-1)?.download.state).toBe("ready");
  },
);
