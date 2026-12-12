import { record } from "./record";
import type { DictationState } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readServer } from "../desktop/server";
import { appFailures } from "../sessions/project-actions";
import { connectedState, fakeServer, onLocal } from "../test/server";
import { chooseDictationSource } from "./choose";
import { createMockDictationSource, sampleDictation } from "./mock-source";
import { createDictationServerSource, resubscribeMs } from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const withDictation = (connection: number) => connectedState(connection, "0.0.0", ["dictation"]);

function machineState(change: Partial<DictationState> = {}): DictationState {
  return { ...sampleDictation(), ...change };
}

async function subscribed(state = machineState()) {
  const fake = fakeServer(withDictation(1));
  const source = createDictationServerSource(fake.server);
  await flush();
  fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: state });
  await flush();
  return { fake, source };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("subscribing", () => {
  test("subscribes once the hello lists dictation, and holds the state it replies", async () => {
    const fake = fakeServer(withDictation(1));
    const source = createDictationServerSource(fake.server);
    await flush();
    expect(fake.waiting()).toEqual(["dictation.subscribe"]);
    expect(source.state()).toEqual({ status: "unavailable", reason: "subscribing" });
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 1,
      result: machineState(),
    });
    await flush();
    expect(source.state()).toEqual({
      status: "available",
      state: { ...machineState(), dictating: false },
    });
    expect(source.sample).toBe(false);
  });

  test("does not subscribe when the hello does not list dictation", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createDictationServerSource(fake.server);
    await flush();
    expect(fake.waiting()).toEqual([]);
    expect(source.state()).toEqual({ status: "unavailable", reason: "no-dictation" });
  });

  test("is unavailable while not connected, and subscribes again after a reconnect", async () => {
    const { fake, source } = await subscribed();
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    expect(source.state()).toEqual({ status: "unavailable", reason: "not-connected" });
    fake.setState(withDictation(2));
    expect(fake.waiting()).toEqual(["dictation.subscribe"]);
    const later = machineState({ device: "cpu" });
    fake.replyTo("dictation.subscribe", { outcome: "result", connection: 2, result: later });
    await flush();
    expect(source.state()).toMatchObject({ status: "available", state: { device: "cpu" } });
  });

  test("keeps the state of each dictation.changed on its connection, and ignores other connections", async () => {
    const { fake, source } = await subscribed();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.emit({
      kind: "event",
      connection: 1,
      name: "dictation.changed",
      data: machineState({ model: "cohere-2" }),
    });
    expect(source.state()).toMatchObject({ state: { model: "cohere-2" } });
    expect(listener).toHaveBeenCalledOnce();
    fake.emit({
      kind: "event",
      connection: 7,
      name: "dictation.changed",
      data: machineState({ model: "qwen3-asr-0.6b" }),
    });
    expect(source.state()).toMatchObject({ state: { model: "cohere-2" } });
  });

  test("a reply older than an event that came while it was on its way is dropped", async () => {
    const fake = fakeServer(withDictation(1));
    const source = createDictationServerSource(fake.server);
    await flush();
    fake.emit({
      kind: "event",
      connection: 1,
      name: "dictation.changed",
      data: machineState({ device: "gpu" }),
    });
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 1,
      result: machineState(),
    });
    await flush();
    expect(source.state()).toMatchObject({ state: { device: "gpu" } });
  });

  test("reads dictating from the state", async () => {
    const { fake, source } = await subscribed();
    fake.emit({
      kind: "event",
      connection: 1,
      name: "dictation.changed",
      data: machineState({ dictating: true }),
    });
    expect(source.state()).toMatchObject({ state: { dictating: true } });
    fake.emit({ kind: "event", connection: 1, name: "dictation.changed", data: machineState() });
    expect(source.state()).toMatchObject({ state: { dictating: false } });
  });

  test("a reply it cannot read is a failure: it says so and asks again after a pause", async () => {
    vi.useFakeTimers();
    const fake = fakeServer(withDictation(1));
    const source = createDictationServerSource(fake.server);
    await vi.advanceTimersByTimeAsync(0);
    fake.replyTo("dictation.subscribe", { outcome: "failure", reason: "invalid" });
    await vi.advanceTimersByTimeAsync(0);
    expect(source.state()).toEqual({ status: "unavailable", reason: "unreadable" });
    expect(fake.waiting()).toEqual([]);
    await vi.advanceTimersByTimeAsync(resubscribeMs);
    expect(fake.waiting()).toEqual(["dictation.subscribe"]);
  });
});

describe("an event that fails its schema", () => {
  function rawBridge(initial: unknown) {
    const events = new Set<(value: unknown) => void>();
    const requests: { method: string; resolve: (value: unknown) => void }[] = [];
    return {
      bridge: {
        getState: async () => initial,
        request: (method: string) =>
          new Promise((resolve) => {
            requests.push({ method, resolve });
          }),
        upload: () => {},
        dropUpload: () => {},
        retry: () => {},
        onStateChange: () => () => {},
        onEvent: (listener: (value: unknown) => void) => {
          events.add(listener);
          return () => events.delete(listener);
        },
      },
      requests,
      emit: (value: unknown) => {
        for (const listener of events) listener(value);
      },
    };
  }

  test("is not taken as state, and the source asks for the whole state again", async () => {
    const raw = rawBridge(withDictation(1));
    const server = readServer(raw.bridge)!;
    const source = createDictationServerSource(server);
    await flush();
    raw.requests
      .shift()!
      .resolve({ outcome: "result", connection: 1, result: machineState({ device: "cpu" }) });
    await flush();
    raw.emit({
      connection: 1,
      name: "dictation.changed",
      data: { ...machineState(), device: "quantum" },
    });
    expect(source.state()).toMatchObject({ status: "available", state: { device: "cpu" } });
    expect(raw.requests.map((request) => request.method)).toEqual(["dictation.subscribe"]);
  });
});

describe("actions", () => {
  test("call the methods with their params, and turn the replies into outcomes", async () => {
    const { fake, source } = await subscribed();
    const configured = source.configure({ device: "gpu" });
    expect(fake.requests.at(-1)).toMatchObject({
      method: "dictation.configure",
      params: { device: "gpu" },
    });
    fake.replyTo("dictation.configure", { outcome: "result", connection: 1, result: {} });
    expect(await configured).toEqual({ ok: true, value: undefined });

    const downloaded = source.download("cohere-2");
    fake.replyTo("dictation.download", {
      outcome: "error",
      code: "download_busy",
      message: "Another model is downloading, so this one cannot start",
    });
    expect(await downloaded).toEqual({
      ok: false,
      failure: {
        message: "Another model is downloading, so this one cannot start",
        code: "download_busy",
      },
    });

    const cancelled = source.cancelDownload("cohere-2");
    fake.replyTo("dictation.cancelDownload", { outcome: "failure", reason: "timeout" });
    expect(await cancelled).toEqual({ ok: false, failure: { message: appFailures.timeout } });

    void source.deleteModel("cohere-2-nano");
    void source.resetGpu();
    expect(fake.requests.slice(-2)).toMatchObject([
      { method: "dictation.deleteModel", params: { model: "cohere-2-nano" } },
      { method: "dictation.resetGpu", params: {} },
    ]);
  });

  test("fail at once, with no request, while dictation is unavailable", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createDictationServerSource(fake.server);
    await flush();
    expect(await source.download("cohere-2")).toEqual({
      ok: false,
      failure: { message: appFailures.not_connected },
    });
    expect(fake.waiting()).toEqual([]);
  });
});

describe("choosing the source", () => {
  test("the server's when the desktop has a server part, and the mock otherwise", () => {
    const mock = vi.fn(() => createMockDictationSource({ ticker: () => () => {} }));
    expect(chooseDictationSource({}, mock).sample).toBe(true);
    expect(mock).toHaveBeenCalledOnce();
    const server = chooseDictationSource({ server: fakeServer().server }, mock);
    expect(server.sample).toBe(false);
    expect(mock).toHaveBeenCalledOnce();
  });
});

test("a recording gets only its own events on its original connection through ended", async () => {
  const { fake, source } = await subscribed();
  const listener = vi.fn();
  const begin = source.begin(listener);
  fake.emit({
    kind: "event",
    connection: 1,
    name: "dictation.ended",
    data: { dictation: "theirs", reason: "finished", message: null },
  });
  const result = { dictation: "ours", model: "cohere-2-nano", liveText: false };
  fake.replyTo("dictation.begin", { outcome: "result", connection: 1, result });
  expect(await begin).toEqual({ ok: true, value: result });
  const piece = { dictation: "ours", piece: 0, text: "Hello" };
  const send = (connection: number, dictation: string) =>
    fake.emit({ kind: "event", connection, name: "dictation.text", data: { ...piece, dictation } });
  send(2, "ours");
  send(1, "theirs");
  expect(listener).not.toHaveBeenCalled();
  send(1, "ours");
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({ name: "dictation.text", data: piece }),
  );
  const params = { dictation: "ours", seq: 0, pcm: "AAA=" };
  const audio = source.audio(params);
  expect(fake.requests.at(-1)).toMatchObject({ method: "dictation.audio", params });
  fake.replyTo("dictation.audio", { outcome: "failure", reason: "timeout" });
  expect(await audio).toEqual({ ok: false, failure: { message: appFailures.timeout } });
  void source.finish("ours");
  expect(fake.requests.at(-1)).toMatchObject({
    method: "dictation.finish",
    params: { dictation: "ours" },
  });
  fake.emit({
    kind: "event",
    connection: 1,
    name: "dictation.ended",
    data: { dictation: "ours", reason: "finished", message: null },
  });
  send(1, "ours");
  expect(listener).toHaveBeenCalledTimes(2);
});

test("a new connection drops a recording even if the next server reuses the id", async () => {
  const { fake, source } = await subscribed();
  const listener = vi.fn();
  const begin = source.begin(listener);
  fake.replyTo("dictation.begin", {
    outcome: "result",
    connection: 1,
    result: { dictation: "ours", model: "nano", liveText: true },
  });
  await begin;
  fake.setState(withDictation(2));
  for (const connection of [1, 2])
    fake.emit({
      kind: "event",
      connection,
      name: "dictation.preview",
      data: { dictation: "ours", piece: 0, committed: "new", tentative: "" },
    });
  expect(listener).not.toHaveBeenCalled();
  expect(source.state()).toEqual({ status: "unavailable", reason: "subscribing" });
});

async function capturing() {
  const { source, fake } = await subscribed();
  vi.useFakeTimers();
  const release = vi.fn(async () => {});
  let chunk!: () => void;
  const started = vi.fn();
  const ended = vi.fn();
  const start = async (_device: string, emit: (pcm: Int16Array) => void) => {
    chunk = () => emit(new Int16Array([1]));
    return release;
  };
  record(
    { ...source, microphone: { ...source.microphone, start } },
    {
      machine: "forge",
      started,
      ended,
      preview: vi.fn(),
      text: vi.fn(),
      transcribing: vi.fn(),
      missing: vi.fn(),
    },
  );
  await Promise.resolve();
  const answer = () =>
    fake.replyTo("dictation.begin", {
      outcome: "result",
      connection: 1,
      result: { dictation: "mine", model: "nano", liveText: false },
    });
  return { fake, answer, started, ended, release, chunk };
}

test("a failed end alongside the begin reply releases the microphone and reports the error", async () => {
  const { fake, answer, started, ended, release } = await capturing();
  answer();
  fake.emit({
    kind: "event",
    connection: 1,
    name: "dictation.ended",
    data: { dictation: "mine", reason: "failed", message: "Cannot load the engine" },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(started).toHaveBeenCalledExactlyOnceWith("nano");
  expect(ended).toHaveBeenCalledExactlyOnceWith("error", "Cannot load the engine");
  expect(release).toHaveBeenCalledOnce();
});

test.each(["begin", "outstanding", "next"])(
  "losing the socket during %s identifies the machine even before the state event",
  async (where) => {
    const { fake, answer, ended, release, chunk } = await capturing();
    if (where === "begin")
      fake.replyTo("dictation.begin", { outcome: "failure", reason: "connection_lost" });
    else {
      answer();
      await vi.advanceTimersByTimeAsync(0);
      chunk();
      fake.replyTo("dictation.audio", {
        outcome: "failure",
        reason: where === "next" ? "not_connected" : "connection_lost",
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    expect(ended).toHaveBeenCalledExactlyOnceWith(
      "error",
      "Lost the connection to forge. Dictation stopped.",
    );
    expect(release).toHaveBeenCalledOnce();
  },
);
