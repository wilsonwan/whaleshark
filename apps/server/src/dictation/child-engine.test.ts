import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { engineProgramPath } from "./child-engine.ts";
import {
  closeHarnesses,
  createHarness,
  expectLimit,
  isGone,
  modelPaths,
  StepServer,
  tone,
  waitGone,
} from "./engine-test-support.ts";
import { fakeGpu, fakeLibraryVersion } from "./fake-backend.ts";

const noWords = { wordList: [] };

afterEach(closeHarnesses);

describe("starting", () => {
  test("a child that does not send ready within the limit is ended as a timeout", async () => {
    const harness = createHarness({ name: "hang-on-start" });
    const described = harness.engine.describe();
    const loaded = harness.engine.load(modelPaths, "cpu");
    loaded.catch(() => {});
    await expectLimit(harness, described, 30_000);
    await expect(loaded).rejects.toMatchObject({ code: "engine_timeout" });
    expect(harness.exits).toEqual(["The speech engine did not start within 30 seconds"]);
  });

  test("the start limit does not end a child that sent ready, and requests queued together run in order", async () => {
    const harness = createHarness({ name: "echo" });
    const { engine } = harness;
    await engine.load(modelPaths, "cpu");
    harness.clock.advance(30_000 * 2);
    expect(harness.kills()).toEqual([]);
    const pieces = await Promise.all(
      [10, 20, 30].map((ms) => engine.transcribe(tone(ms), noWords)),
    );
    expect(pieces).toEqual(["piece 1: 10 ms", "piece 2: 20 ms", "piece 3: 30 ms"]);
  });
});

describe("limits on what the child sends", () => {
  test("a reply carries the largest text the limit allows, and one character more ends the child as failed", async () => {
    const largest = createHarness({ name: "text", length: 8000 });
    await largest.engine.load(modelPaths, "cpu");
    expect((await largest.engine.transcribe(tone(10), noWords)).length).toBe(8000);
    expect(largest.exits).toEqual([]);

    const harness = createHarness({ name: "text", length: 8000 + 1 }, { name: "echo" });
    await harness.engine.load(modelPaths, "cpu");
    const [pid] = harness.pids();
    await expect(harness.engine.transcribe(tone(10), noWords)).rejects.toMatchObject({
      code: "engine_failed",
    });
    await waitGone(pid as number);
    expect(harness.kills()).toHaveLength(1);
    expect(harness.exits).toEqual([
      "The speech engine sent a transcribe reply with an invalid or too long text",
    ]);
    await expect(harness.engine.transcribe(tone(10), noWords)).rejects.toMatchObject({
      code: "engine_failed",
    });
    await harness.engine.load(modelPaths, "cpu");
    expect(await harness.engine.transcribe(tone(10), noWords)).toBe("piece 1: 10 ms");
  });

  test("a reply over 1 MiB ends the child as failed, one under it passes", async () => {
    const under = createHarness({ name: "probabilities", count: 250_000 });
    await under.engine.load(modelPaths, "cpu");
    expect((await under.engine.detectVoice(tone(10))).length).toBe(250_000);

    const over = createHarness({ name: "probabilities", count: 262_144 });
    await over.engine.load(modelPaths, "cpu");
    await expect(over.engine.detectVoice(tone(10))).rejects.toMatchObject({
      code: "engine_failed",
    });
    expect(over.exits).toEqual(["The speech engine sent a message over 1 MiB"]);
    await waitGone(over.pids()[0] as number);
  });

  test("a line of 2,000 characters is logged whole, a longer one is cut, and at most 20 lines are logged, then the count", async () => {
    const whole = createHarness({ name: "lines", count: 1, length: 2000, to: "stderr" });
    await whole.engine.load(modelPaths, "cpu");
    await whole.engine.transcribe(tone(10), noWords);
    await whole.engine.close();
    expect(whole.logs.filter((line) => / stderr: "x{2000}"$/.test(line))).toHaveLength(1);

    const cut = createHarness({ name: "lines", count: 25, length: 2001, to: "stdout" });
    await cut.engine.load(modelPaths, "cpu");
    await cut.engine.transcribe(tone(10), noWords);
    await cut.engine.close();
    expect(cut.logs.filter((line) => line.includes(" stdout: "))).toHaveLength(20);
    expect(cut.logs.filter((line) => / stdout: "x{2000}" \(line cut\)$/.test(line))).toHaveLength(
      20,
    );
    expect(cut.logs.filter((line) => line.includes("5 more lines"))).toHaveLength(1);
  });
});

describe("crashes", () => {
  test("a crash on load fails the call, and the next load starts a new child that works", async () => {
    const harness = createHarness({ name: "crash-on-load" }, { name: "echo" });
    const { engine } = harness;
    await expect(engine.load(modelPaths, "cpu")).rejects.toMatchObject({ code: "engine_failed" });
    expect(harness.exits).toEqual(["The speech engine stopped unexpectedly: exit code 9"]);
    expect(harness.logs).toContain(
      `The speech engine process ${harness.pids()[0]} ended with exit code 9`,
    );
    await expect(engine.transcribe(tone(10), noWords)).rejects.toMatchObject({
      code: "engine_failed",
    });
    await engine.load(modelPaths, "cpu");
    expect(harness.pids()).toHaveLength(2);
    expect(await engine.transcribe(tone(10), noWords)).toBe("piece 1: 10 ms");
    expect(harness.exits).toHaveLength(1);
  });

  test("a crash on transcribe fails the call in flight and the ones queued", async () => {
    const harness = createHarness({ name: "crash-on-transcribe" }, { name: "echo" });
    const { engine } = harness;
    await engine.load(modelPaths, "cpu");
    const results = await Promise.allSettled([
      engine.transcribe(tone(10), noWords),
      engine.transcribe(tone(10), noWords),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ status: "rejected", reason: { code: "engine_failed" } });
    }
    await expect(engine.resetVoice()).rejects.toMatchObject({ code: "engine_failed" });
    await engine.load(modelPaths, "cpu");
    expect(await engine.transcribe(tone(10), noWords)).toBe("piece 1: 10 ms");
    await waitGone(harness.pids()[0] as number);
  });

  test("a failure the child reports fails the call and keeps the child", async () => {
    const harness = createHarness({ name: "gpu-fails" });
    await expect(harness.engine.load(modelPaths, "gpu")).rejects.toMatchObject({
      code: "engine_failed",
      message: "The fake GPU cannot load the model",
    });
    expect(harness.exits).toEqual([]);
    expect(harness.pids()).toHaveLength(1);
  });
});

describe("time limits", () => {
  test("a transcribe that never answers is ended at its limit with the call queued behind it, and the child is gone", async () => {
    const harness = createHarness({ name: "hang" });
    await harness.engine.load(modelPaths, "cpu");
    const first = harness.engine.transcribe(tone(1000), noWords);
    const second = harness.engine.transcribe(tone(1000), noWords);
    second.catch(() => {});
    await expectLimit(harness, first, 30_000);
    await expect(second).rejects.toMatchObject({ code: "engine_timeout" });
    expect(harness.exits).toEqual(["The speech engine did not answer within 30 seconds"]);
    expect(isGone(harness.pids()[0] as number)).toBe(true);
    await expect(harness.engine.transcribe(tone(1), noWords)).rejects.toMatchObject({
      code: "engine_failed",
    });
  });

  describe("on a call that waits for its step", () => {
    let steps: StepServer;
    const slow = () => ({ name: "slow", steps: steps.path }) as const;

    afterEach(async () => {
      await closeHarnesses();
      await steps.stop();
    });

    async function ready() {
      steps = await StepServer.start();
      const harness = createHarness(slow());
      await harness.engine.describe();
      return harness;
    }

    test("a load on the CPU has 120 seconds", async () => {
      const harness = await ready();
      const call = harness.engine.load(modelPaths, "cpu");
      await steps.waiting();
      await expectLimit(harness, call, 120_000);
    });

    test("a load on the GPU has 60 seconds", async () => {
      const harness = await ready();
      const call = harness.engine.load(modelPaths, "gpu");
      await steps.waiting();
      await expectLimit(harness, call, 60_000);
    });

    test.each([
      ["20 seconds of audio, three times which is 60 seconds", 20_000, 60_000],
      ["1 second of audio", 1000, 30_000],
    ])(
      "a transcribe of %s has %i ms of audio and a limit of %i ms",
      async (_name, audioMs, limit) => {
        const harness = await ready();
        const call = harness.engine.transcribe(tone(audioMs), noWords);
        await steps.waiting();
        await expectLimit(harness, call, limit);
      },
    );

    test("detectVoice has 10 seconds", async () => {
      const harness = await ready();
      const pending = harness.engine.detectVoice(tone(10));
      await steps.waiting();
      await expectLimit(harness, pending, 10_000);
    });
  });
});

describe("closing", () => {
  test("close ends the child within the grace, and a later load starts a new one", async () => {
    const harness = createHarness({ name: "echo" });
    await harness.engine.load(modelPaths, "cpu");
    const [pid] = harness.pids();
    await harness.engine.close();
    expect(isGone(pid as number)).toBe(true);
    expect(harness.logs).toContain(`The speech engine process ${pid} ended with exit code 0`);
    expect(harness.kills()).toEqual([]);
    expect(harness.exits).toEqual([]);
    expect(harness.clock.pending).toBe(0);
    await expect(harness.engine.transcribe(tone(10), noWords)).rejects.toMatchObject({
      code: "engine_failed",
    });
    await harness.engine.load(modelPaths, "cpu");
    expect(await harness.engine.transcribe(tone(10), noWords)).toBe("piece 1: 10 ms");
    expect(harness.pids()).toHaveLength(2);
  });

  test("close gives SIGKILL to a child that ignores it, after the grace and not before", async () => {
    const harness = createHarness({ name: "ignore-close" });
    await harness.engine.load(modelPaths, "cpu");
    const [pid] = harness.pids();
    const closing = harness.engine.close();
    harness.clock.advance(5000 - 1);
    expect(harness.logs.filter((line) => line.includes("did not end within"))).toEqual([]);
    harness.clock.advance(1);
    expect(harness.logs.filter((line) => line.includes("did not end within"))).toHaveLength(1);
    await closing;
    expect(isGone(pid as number)).toBe(true);
    expect(harness.logs).toContain(`The speech engine process ${pid} ended with signal SIGKILL`);
  });

  test("close while a call waits fails that call and ends the child", async () => {
    const steps = await StepServer.start();
    try {
      const harness = createHarness({ name: "slow", steps: steps.path });
      await harness.engine.describe();
      const call = harness.engine.transcribe(tone(10), noWords);
      call.catch(() => {});
      await steps.waiting();
      await harness.engine.close();
      await expect(call).rejects.toMatchObject({ code: "engine_failed" });
      expect(isGone(harness.pids()[0] as number)).toBe(true);
      expect(harness.exits).toEqual([]);
    } finally {
      await steps.stop();
    }
  });

  test("close with no child, or twice, resolves", async () => {
    const harness = createHarness({ name: "echo" });
    await harness.engine.close();
    await harness.engine.load(modelPaths, "cpu");
    await Promise.all([harness.engine.close(), harness.engine.close()]);
    expect(harness.pids()).toHaveLength(1);
  });

  test("closing while the child starts ends it without a limit firing", async () => {
    const harness = createHarness({ name: "hang-on-start" });
    harness.engine.describe().catch(() => {});
    await harness.engine.close();
    expect(isGone(harness.pids()[0] as number)).toBe(true);
    expect(harness.kills()).toEqual([]);
    expect(harness.clock.pending).toBe(0);
  });
});

describe("the child program", () => {
  const programs: ChildProcess[] = [];

  afterEach(() => {
    for (const child of programs.splice(0)) child.kill("SIGKILL");
  });

  test("it sends ready, and exits on its own when its channel closes", async () => {
    const child = fork(engineProgramPath, ["fake", JSON.stringify({ name: "timer" })], {
      serialization: "advanced",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execArgv: [],
    });
    programs.push(child);
    const exited = once(child, "exit");
    const [ready] = await once(child, "message");
    expect(ready).toEqual({ type: "ready", system: { library: fakeLibraryVersion, gpu: fakeGpu } });
    expect(child.pid).toBeGreaterThan(0);
    child.disconnect();
    const [code, signal] = await exited;
    expect([code, signal]).toEqual([0, null]);
  });
});

test("voice detection alone replaces the speech model and its preview", async () => {
  const { engine } = createHarness({ name: "stream" });
  const pcm = new Int16Array(512).fill(8000);
  await engine.loadVoiceDetection(modelPaths.voiceDetection);
  expect(await engine.detectVoice(pcm)).toHaveLength(1);
  await engine.load(modelPaths, "cpu");
  await engine.startPreview();
  const loading = engine.loadVoiceDetection(modelPaths.voiceDetection);
  const queued = expect(engine.transcribe(pcm, noWords)).rejects.toMatchObject({
    code: "engine_failed",
  });
  await Promise.all([loading, queued]);
  await engine.detectVoice(pcm.subarray(0, 1));
  await engine.resetVoice();
  expect(await engine.detectVoice(pcm.subarray(1))).toHaveLength(0);
  expect((await engine.detectVoice(pcm))[0]).toBeGreaterThan(0.5);
  const failure = { code: "engine_failed" };
  await expect(engine.transcribe(pcm, noWords)).rejects.toMatchObject(failure);
  await expect(engine.startPreview()).rejects.toMatchObject(failure);
  await expect(engine.feedPreview(pcm)).rejects.toMatchObject(failure);
  await expect(engine.endPreview()).rejects.toMatchObject(failure);
  await engine.load(modelPaths, "cpu");
  expect(await engine.transcribe(pcm, noWords)).toContain("piece 1");
});
