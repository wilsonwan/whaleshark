import { errorCode } from "@whaleshark/protocol";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  base64,
  begin,
  closeDictations,
  join16,
  setup,
  silence,
  speech,
  type SetupOptions,
} from "./dictate-support.ts";
import { StepServer, waitGone } from "./engine-test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

function world(options: SetupOptions = {}) {
  const made = setup({ device: "cpu", ...options });
  return { ...made, client: made.connect() };
}

const error = (reply: { error?: { code: string } }) => reply.error?.code;

function audioParams(dictation: string, seq: number, pcm: string) {
  return { dictation, seq, pcm };
}

describe("on one loaded engine", () => {
  let shared: ReturnType<typeof setup>;
  beforeAll(() => {
    shared = setup({ device: "cpu" });
  });
  afterAll(closeDictations);

  function onOneEngine() {
    return { ...shared, client: shared.connect() };
  }

  test("beginning a second dictation, from the same or another connection, is dictation_busy", async () => {
    const { client, connect } = onOneEngine();
    const first = begin(client);
    expect(error(client.call("dictation.begin"))).toBe(errorCode.dictationBusy);
    expect(error(connect().call("dictation.begin"))).toBe(errorCode.dictationBusy);
    first.send(speech(1000));
    first.finish();
    await first.untilEnded();
    const second = begin(connect());
    expect(second.id).not.toBe(first.id);
    second.cancel();
    await second.untilEnded();
  });

  test("a call on a dictation that does not exist, has ended or belongs to another connection is not_found", async () => {
    const { client, connect } = onOneEngine();
    const other = connect();
    const dictation = begin(client);
    const params = audioParams(dictation.id, 0, base64(speech(200)));
    for (const [method, body] of [
      ["dictation.audio", params],
      ["dictation.finish", { dictation: dictation.id }],
      ["dictation.cancel", { dictation: dictation.id }],
    ] as const) {
      expect(error(other.call(method, body))).toBe(errorCode.notFound);
      expect(error(client.call(method, { ...body, dictation: "no-such-dictation" }))).toBe(
        errorCode.notFound,
      );
    }
    expect(dictation.ended()).toEqual([]);
    dictation.cancel();
    await dictation.untilEnded();
    for (const [method, body] of [
      ["dictation.audio", params],
      ["dictation.finish", { dictation: dictation.id }],
      ["dictation.cancel", { dictation: dictation.id }],
    ] as const) {
      expect(error(client.call(method, body))).toBe(errorCode.notFound);
    }
  });

  test("a call on a dictation: a bad chunk is invalid_params and leaves the dictation running", async () => {
    const { client } = onOneEngine();
    const dictation = begin(client);
    const odd = Buffer.alloc(3).toString("base64");
    const big = Buffer.alloc(16_001 * 2).toString("base64");
    for (const pcm of ["", odd, big, "not base64!", "AAA"]) {
      const reply = client.call("dictation.audio", audioParams(dictation.id, 0, pcm));
      expect(error(reply)).toBe(errorCode.invalidParams);
    }
    const largest = Buffer.alloc(16_000 * 2).toString("base64");
    expect(client.call("dictation.audio", audioParams(dictation.id, 0, largest)).result).toEqual(
      {},
    );
    expect(dictation.ended()).toEqual([]);
    dictation.cancel();
    await dictation.untilEnded();
  });

  test("a call on a dictation: a chunk out of order is audio_out_of_order, and cancels the dictation", async () => {
    const { client, dictation: machine, recording } = onOneEngine();
    const dictation = begin(client);
    dictation.send(speech(200));
    const reply = client.call("dictation.audio", audioParams(dictation.id, 2, base64(speech(200))));
    expect(error(reply)).toBe(errorCode.audioOutOfOrder);
    expect(await dictation.untilEnded()).toEqual({
      dictation: dictation.id,
      cleanUp: null,
      reason: "cancelled",
      message: null,
    });
    expect(recording()).toBeUndefined();
    expect(machine.state().dictating).toBe(false);
    expect(client.connection.subscriptions).toEqual([]);
    const next = begin(client);
    expect(next.id).not.toBe(dictation.id);
    next.cancel();
    await next.untilEnded();
  });

  test("a call on a dictation: the reply to a cancel comes before its end", async () => {
    const { client } = onOneEngine();
    const dictation = begin(client);
    dictation.cancel();
    await dictation.untilEnded();
    const names = client.sent.map((message) =>
      message.type === "event" ? message.name : message.type,
    );
    expect(names.indexOf("reply", names.length - 3)).toBeLessThan(names.indexOf("dictation.ended"));
  });
});

describe("beginning", () => {
  afterEach(closeDictations);

  test("never waits for the engine", async () => {
    const steps = await StepServer.start();
    try {
      const { client } = world({ scripts: [{ name: "slow", steps: steps.path }] });
      expect(client.call("dictation.begin").result).toBeDefined();
      expect(steps.callOf(await steps.waiting())).toBe("load");
    } finally {
      await steps.stop();
    }
  });

  test("with no model downloaded is model_missing, and starts nothing", () => {
    const { client, dictation, pids } = world({ files: false });
    const reply = client.call("dictation.begin");
    expect(reply.error).toEqual({
      code: errorCode.modelMissing,
      message: "The model Small model is not downloaded",
    });
    expect(dictation.state().dictating).toBe(false);
    expect(pids()).toEqual([]);
  });
});

describe("a connection that ends", () => {
  afterEach(closeDictations);

  test("cancels its dictation at once, and another connection can begin one", async () => {
    const steps = await StepServer.start();
    try {
      const {
        client,
        connect,
        recording,
        dictation: machine,
      } = world({
        scripts: [{ name: "slow", steps: steps.path }],
      });
      const first = begin(client);
      first.send(speech(200));
      for (const call of ["load", "resetVoice"]) {
        const socket = await steps.waiting();
        expect(steps.callOf(socket)).toBe(call);
        steps.release(socket);
      }
      const detecting = await steps.waiting();
      expect(steps.callOf(detecting)).toBe("detectVoice");
      client.connection.closed();
      expect(recording()).toBeUndefined();
      expect(machine.state().dictating).toBe(false);
      steps.release(detecting);
      const second = begin(connect());
      const calls: string[] = [];
      let pumping = true;
      const pump = (async () => {
        while (pumping) {
          const socket = await steps.waiting();
          calls.push(steps.callOf(socket));
          steps.release(socket);
        }
      })();
      second.send(speech(1000));
      second.finish();
      await second.untilEnded();
      pumping = false;
      void pump.catch(() => {});
      expect(second.pieces()).toHaveLength(1);
      expect(calls.filter((call) => call === "transcribe")).toHaveLength(1);
      expect(calls[0]).toBe("resetVoice");
      expect(first.ended()).toEqual([]);
    } finally {
      await steps.stop();
    }
  });
});

describe("a failure of the engine", () => {
  afterEach(closeDictations);

  test("ends the dictation as failed after the text already sent, and the next dictation works", async () => {
    const { client, logs } = world({
      scripts: [{ name: "crash-on-transcribe", after: 1 }, { name: "echo" }],
    });
    const first = begin(client);
    first.send(join16(speech(4000), silence(700), speech(2000)));
    first.finish();
    const ended = await first.untilEnded();
    expect(first.pieces()).toEqual(["piece 1: 4200 ms"]);
    expect(ended).toMatchObject({ reason: "failed" });
    expect(ended.message).toMatch(/^The speech engine stopped unexpectedly/);
    expect(logs.some((line) => line.includes("ended: failed, The speech engine stopped"))).toBe(
      true,
    );
    const second = begin(client);
    second.send(speech(1000));
    second.finish();
    expect((await second.untilEnded()).reason).toBe("finished");
    expect(second.pieces()).toEqual(["piece 1: 1000 ms"]);
  });
});

describe("the server stops", () => {
  afterEach(closeDictations);

  test("during a dictation that is loading on the GPU: no GPU failure, and no engine process", async () => {
    const steps = await StepServer.start();
    try {
      const {
        client,
        stops,
        pids,
        logs,
        dataDir,
        dictation: machine,
      } = world({
        scripts: [{ name: "slow", steps: steps.path }],
        device: "auto",
      });
      const dictation = begin(client);
      dictation.send(speech(1000));
      const describing = await steps.waiting();
      expect(steps.callOf(describing)).toBe("load");
      await Promise.all(stops.map((stop) => stop()));
      expect(await dictation.untilEnded()).toMatchObject({ reason: "cancelled" });
      expect(existsSync(join(dataDir, "dictation", "gpu.json"))).toBe(false);
      expect(logs.filter((line) => line.startsWith("The GPU failed"))).toEqual([]);
      expect(machine.state().dictating).toBe(false);
      for (const pid of pids()) await waitGone(pid);
    } finally {
      await steps.stop();
    }
  });
});
