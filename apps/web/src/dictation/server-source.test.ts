import { record } from "./record";
import type { DictationState } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readServer, readOutcome } from "../desktop/server";
import { appFailures } from "../sessions";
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
      engines: false,
    });
    expect(source.sample).toBe(false);
  });

  test("says whether the server takes an engine and terms on begin", async () => {
    const fake = fakeServer(connectedState(1, "0.0.0", ["dictation", "dictation-engines"]));
    const source = createDictationServerSource(fake.server);
    await flush();
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 1,
      result: machineState(),
    });
    await flush();
    expect(source.state()).toMatchObject({ status: "available", engines: true });
    fake.emit({ kind: "event", connection: 1, name: "dictation.changed", data: machineState() });
    expect(source.state()).toMatchObject({ status: "available", engines: true });
  });

  test("only offers draft context to a capable computer with clean-up enabled", async () => {
    for (const supported of [false, true]) {
      for (const cleanUp of [false, true]) {
        const features = supported ? ["dictation", "dictation-corrections"] : ["dictation"];
        const fake = fakeServer(connectedState(1, "0.0.0", features));
        const source = createDictationServerSource(fake.server);
        await flush();
        fake.replyTo("dictation.subscribe", {
          outcome: "result",
          connection: 1,
          result: machineState({ cleanUp, cleanUpInstructions: "custom" }),
        });
        await flush();
        const state = source.state();
        expect(state.status === "available" && state.state.cleanUpInstructions).toBe(
          supported ? "custom" : undefined,
        );
        const options = { finalCleanUp: true as const, context: { before: "one", after: "three" } };
        void source.begin(vi.fn(), options);
        expect(fake.requests.at(-1)?.params).toEqual(supported && cleanUp ? options : {});
        source.close();
      }
    }
  });

  test("marks voice replies only for servers that support them", async () => {
    for (const supported of [false, true]) {
      const features = supported ? ["dictation", "voice-replies"] : ["dictation"];
      const fake = fakeServer(connectedState(1, "0.0.0", features));
      const source = createDictationServerSource(fake.server);
      await flush();
      fake.replyTo("dictation.subscribe", {
        outcome: "result",
        connection: 1,
        result: machineState(),
      });
      await flush();
      void source.begin(vi.fn(), { voiceReply: true });
      expect(fake.requests.at(-1)?.params).toEqual(supported ? { voiceReply: true } : {});
      source.close();
    }
  });

  test("asks a newer server which model suits the languages, and takes the one an older server uses", async () => {
    const { source: older } = await subscribed();
    expect(await older.recommend(["en"])).toEqual({ ok: true, value: machineState().model });

    const fake = fakeServer(connectedState(1, "0.0.0", ["dictation", "dictation-recommend"]));
    const source = createDictationServerSource(fake.server);
    await flush();
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 1,
      result: machineState(),
    });
    await flush();
    const reply = source.recommend(["pt-BR", "en"]);
    expect(fake.requests.at(-1)).toMatchObject({
      method: "dictation.recommend",
      params: { languages: ["pt-BR", "en"] },
    });
    fake.replyTo("dictation.recommend", {
      outcome: "result",
      connection: 1,
      result: { model: null },
    });
    expect(await reply).toEqual({ ok: true, value: null });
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
  test("gates new options and unload on the connected server feature", async () => {
    for (const supported of [false, true]) {
      const fake = fakeServer(
        connectedState(1, "0.0.0", supported ? ["dictation", "dictation-options"] : ["dictation"]),
      );
      const source = createDictationServerSource(fake.server);
      await flush();
      fake.replyTo("dictation.subscribe", {
        outcome: "result",
        connection: 1,
        result: machineState(),
      });
      await flush();
      const change = source.configure({ language: null, liveText: false });
      const unload = source.unload();
      if (supported) {
        expect(fake.requests.slice(-2)).toMatchObject([
          { method: "dictation.configure", params: { language: null, liveText: false } },
          { method: "dictation.unload", params: {} },
        ]);
        fake.replyTo("dictation.configure", { outcome: "result", connection: 1, result: {} });
        fake.replyTo("dictation.unload", { outcome: "result", connection: 1, result: {} });
      } else expect(fake.requests).toHaveLength(0);
      expect((await change).ok).toBe(supported);
      expect((await unload).ok).toBe(supported);
      source.close();
    }
  });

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
  const target = { project: "p1", agent: "fake" };
  const begin = source.begin(listener, target);
  expect(fake.requests[0]?.params).toStrictEqual(target);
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
  const revision = { ...piece, text: "Revised" };
  fake.emit({ kind: "event", connection: 1, name: "dictation.revised", data: revision });
  expect(listener).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: "dictation.revised", data: revision }),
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
  expect(listener).toHaveBeenCalledTimes(3);
});

test("a new connection drops a recording even if the next server reuses the id", async () => {
  const { fake, source } = await subscribed();
  const listener = vi.fn();
  const begin = source.begin(listener, {});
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
  const start = async (_devices: readonly string[], emit: (pcm: Int16Array) => void) => {
    chunk = () => emit(new Int16Array([1]));
    return release;
  };
  record(
    { ...source, microphone: { ...source.microphone, start } },
    {
      machine: "forge",
      params: { project: "p1", agent: "fake" },
      started,
      ended,
      preview: vi.fn(),
      text: vi.fn(),
      transcribing: vi.fn(),
      missing: vi.fn(),
      notice: vi.fn(),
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
  expect(ended).toHaveBeenCalledExactlyOnceWith(
    "error",
    "Cannot load the engine",
    undefined,
    undefined,
  );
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
      undefined,
      undefined,
    );
    expect(release).toHaveBeenCalledOnce();
  },
);

test("cloud actions send only the requested settings and never repeat a key or consent", async () => {
  const { fake, source } = await subscribed();
  const address = "https://example.test/v1";
  const changes = [
    { provider: "custom" },
    { cloudModels: { custom: "my/model" } },
    { customAddress: address },
    { cloudFallback: false },
  ] as const;
  for (const change of changes) {
    const saving = source.configure(change);
    expect(fake.requests[0]?.params).toStrictEqual(change);
    fake.replyTo("dictation.configure", { outcome: "result", connection: 1, result: {} });
    expect((await saving).ok).toBe(true);
  }
  const key = "dummy-only";
  const setting = source.setKey({ provider: "custom", key });
  expect(fake.requests.map(({ method, params }) => [method, params])).toEqual([
    ["dictation.setKey", { provider: "custom", key }],
  ]);
  fake.replyTo("dictation.setKey", { outcome: "error", code: "invalid_params", message: key });
  const refusal = await setting;
  expect(refusal.ok).toBe(false);
  expect(JSON.stringify(refusal).includes(key)).toBe(false);
  const removing = source.removeKey({ provider: "custom" });
  expect(fake.requests[0]?.params).toStrictEqual({ provider: "custom" });
  fake.replyTo("dictation.removeKey", { outcome: "result", connection: 1, result: {} });
  expect((await removing).ok).toBe(true);
  const params = { provider: "custom", given: true, address } as const;
  const consenting = source.consent(params);
  expect(fake.requests[0]?.params).toStrictEqual(params);
  fake.setState(withDictation(2));
  fake.replyTo("dictation.consent", { outcome: "result", connection: 1, result: {} });
  expect(await consenting).toMatchObject({ ok: false, failure: { code: "connection_lost" } });
  fake.replyTo("dictation.subscribe", { outcome: "result", connection: 2, result: machineState() });
  await flush();
  expect(fake.waiting()).toEqual([]);
  expect(source.state()).toMatchObject({ state: { cloud: { provider: "local" } } });
  const cloud = { ...sampleDictation().cloud!, provider: "xai" as const };
  fake.emit({
    kind: "event",
    connection: 2,
    name: "dictation.changed",
    data: machineState({ cloud }),
  });
  expect(source.state()).toMatchObject({ state: { cloud } });
});

test("only the current recording receives a fallback notice", async () => {
  const { fake, source } = await subscribed();
  const listener = vi.fn();
  const begin = source.begin(listener, {});
  fake.replyTo("dictation.begin", {
    outcome: "result",
    connection: 1,
    result: { dictation: "ours", model: "cloud.groq", liveText: false },
  });
  await begin;
  const notice = (connection: number, dictation: string) =>
    fake.emit({
      kind: "event",
      connection,
      name: "dictation.notice",
      data: { dictation, text: "Using local" },
    });
  notice(2, "ours");
  notice(1, "theirs");
  expect(listener).not.toHaveBeenCalled();
  notice(1, "ours");
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "dictation.notice",
      data: { dictation: "ours", text: "Using local" },
    }),
  );
  fake.emit({
    kind: "event",
    connection: 1,
    name: "dictation.ended",
    data: { dictation: "ours", reason: "finished", message: null },
  });
  notice(1, "ours");
  expect(listener).toHaveBeenCalledTimes(2);
});

test("older servers receive local changes only", async () => {
  const { source, fake } = await subscribed(machineState({ cloud: undefined }));
  expect((await source.configure({ provider: "openai" })).ok).toBe(false);
  expect((await source.consent({ provider: "openai", given: true })).ok).toBe(false);
  expect((await source.setKey({ provider: "openai", key: "dummy" })).ok).toBe(false);
  expect((await source.removeKey({ provider: "openai" })).ok).toBe(false);
  void source.configure({ model: "cohere-2" });
  expect(fake.waiting()).toEqual(["dictation.configure"]);
  expect(fake.requests[0]?.params).toStrictEqual({ model: "cohere-2" });
});

test.each([true, false])(
  "clean-up alone can be switched either way with cloud support %s",
  async (supported) => {
    const { source, fake } = await subscribed(machineState(supported ? {} : { cloud: undefined }));
    for (const cleanUp of [true, false]) {
      const saving = source.configure({ cleanUp });
      expect(fake.requests[0]?.params).toStrictEqual({ cleanUp });
      fake.replyTo("dictation.configure", { outcome: "result", connection: 1, result: {} });
      expect((await saving).ok).toBe(true);
    }
  },
);

describe("per-machine word lists", () => {
  const entry = { term: "Alpha", id: "shared", heardAs: ["Al pha"], updated: 10 };
  const project = "p1";
  const result = { project, limit: 500 as const, terms: [entry] };
  const change = {
    kind: "event",
    connection: 1,
    name: "dictation.wordListChanged",
    data: { project },
  } as const;

  test("only active lists are read, readers share a pending request and changes coalesce", async () => {
    const { source, fake } = await subscribed();
    const first = source.wordList(project);
    const second = source.wordList(project);
    expect(fake.waiting()).toEqual([]);
    const update = vi.fn();
    const stop = first.subscribe(update);
    const other = second.subscribe(vi.fn());
    expect(fake.requests.map((request) => request.params)).toEqual([{ project }]);
    fake.emit(change);
    fake.emit(change);
    expect(fake.waiting()).toEqual(["dictation.wordList"]);
    fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 1,
      result: { ...result, terms: [] },
    });
    await flush();
    expect(update).not.toHaveBeenCalled();
    expect(second.snapshot()).toBeNull();
    expect(fake.waiting()).toEqual(["dictation.wordList"]);
    fake.replyTo("dictation.wordList", { outcome: "result", connection: 1, result });
    await flush();
    expect(update).toHaveBeenCalledOnce();
    expect(first.snapshot()).toEqual({ ok: true, value: result });
    stop();
    expect(second.snapshot()).toBe(first.snapshot());
    fake.emit({ ...change, connection: 2 });
    fake.emit({ ...change, data: { project: null } });
    expect(fake.waiting()).toEqual([]);
    fake.emit(change);
    expect(fake.waiting()).toEqual(["dictation.wordList"]);
    other();
    expect(second.snapshot()).toBeNull();
    fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 1,
      result: { ...result, terms: [] },
    });
    await flush();
    fake.emit(change);
    expect(second.snapshot()).toBeNull();
    expect(fake.waiting()).toEqual([]);
  });

  test("matching ids on two machines never share snapshots, pending replies or changes", async () => {
    const first = await subscribed();
    const second = await subscribed();
    const left = first.source.wordList(project);
    const right = second.source.wordList(project);
    const stop = left.subscribe(vi.fn());
    const off = right.subscribe(vi.fn());
    stop();
    first.fake.emit(change);
    const again = left.subscribe(vi.fn());
    first.fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 1,
      result: { ...result, terms: [] },
    });
    second.fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 1,
      result: { ...result, terms: [{ ...entry, term: "Other" }] },
    });
    await flush();
    expect(left.snapshot()).toBeNull();
    expect(first.fake.waiting()).toEqual(["dictation.wordList"]);
    expect(second.fake.waiting()).toEqual([]);
    first.fake.replyTo("dictation.wordList", { outcome: "result", connection: 1, result });
    await flush();
    expect(left.snapshot()).toEqual({ ok: true, value: result });
    expect(right.snapshot()).toMatchObject({ value: { terms: [{ id: entry.id, term: "Other" }] } });
    again();
    off();
  });

  test("read failures, mismatched projects, retries and stale replies after reconnect", async () => {
    const { source, fake } = await subscribed();
    const list = source.wordList(null);
    const stop = list.subscribe(vi.fn());
    expect(fake.requests[0]?.params).toStrictEqual({ project: null });
    fake.replyTo("dictation.wordList", {
      outcome: "error",
      code: "unknown_method",
      message: "Update",
    });
    await flush();
    expect(list.snapshot()).toEqual({
      ok: false,
      failure: { code: "unknown_method", message: "Update" },
    });
    list.refresh();
    fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 1,
      result: { ...result, terms: [] },
    });
    await flush();
    expect(list.snapshot()).toEqual({ ok: false, failure: { message: appFailures.invalid } });
    list.refresh();
    fake.setState(withDictation(2));
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 2,
      result: machineState(),
    });
    await flush();
    expect(fake.waiting()).toEqual(["dictation.wordList", "dictation.wordList"]);
    fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 1,
      result: { project: null, limit: 500, terms: [] },
    });
    await flush();
    expect(list.snapshot()).toBeNull();
    fake.replyTo("dictation.wordList", {
      outcome: "result",
      connection: 2,
      result: { project: null, limit: 500, terms: [entry] },
    });
    await flush();
    expect(list.snapshot()).toMatchObject({ ok: true, value: { terms: [entry] } });
    list.refresh();
    source.close();
    await flush();
    expect(list.snapshot()).toMatchObject({ ok: false });
    stop();
  });

  test("word edits negotiate checked-word-edits again after reconnecting", async () => {
    const { source, fake } = await subscribed();
    const target = { id: entry.id, original: { term: entry.term, heardAs: entry.heardAs } };
    const update = { ...target, heardAs: [] };
    async function write(connection: number) {
      const editing = source.updateTerm(update);
      const deleting = source.removeTerm(target);
      const sent = fake.requests.map(({ method, params }) => [method, params]);
      fake.replyTo("dictation.updateTerm", { outcome: "result", connection, result: entry });
      fake.replyTo("dictation.removeTerm", { outcome: "result", connection, result: {} });
      await Promise.all([editing, deleting]);
      return sent;
    }
    const before = await write(1);
    fake.setState(connectedState(2, "0.0.0", ["dictation", "checked-word-edits"]));
    fake.replyTo("dictation.subscribe", {
      outcome: "result",
      connection: 2,
      result: machineState(),
    });
    await flush();
    const after = await write(2);
    source.close();
    expect(before).toStrictEqual([
      ["dictation.updateTerm", { id: entry.id, heardAs: [] }],
      ["dictation.removeTerm", { id: entry.id }],
    ]);
    expect(after).toStrictEqual([
      ["dictation.updateTerm", update],
      ["dictation.removeTerm", target],
    ]);
  });

  test("writes send the specified fields and return the server result or failure", async () => {
    const { source, fake } = await subscribed();
    const add = { term: entry.term, heardAs: entry.heardAs, project };
    const update = { id: entry.id, heardAs: [] };
    const append = { project, term: entry.term, heardAs: entry.heardAs[0]! };
    const remove = { id: entry.id };
    const adding = source.addTerm(add);
    const editing = source.updateTerm(update);
    const learning = source.addHeardAs(append);
    const deleting = source.removeTerm(remove);
    expect(fake.requests.map(({ method, params }) => [method, params])).toEqual([
      ["dictation.addTerm", add],
      ["dictation.updateTerm", update],
      ["dictation.addHeardAs", append],
      ["dictation.removeTerm", remove],
    ]);
    fake.replyTo("dictation.addTerm", { outcome: "result", connection: 1, result: entry });
    fake.replyTo("dictation.updateTerm", { outcome: "error", code: "not_found", message: "Gone" });
    fake.replyTo("dictation.addHeardAs", { outcome: "result", connection: 1, result: entry });
    await flush();
    fake.setState(withDictation(2));
    fake.replyTo("dictation.removeTerm", { outcome: "result", connection: 1, result: {} });
    expect(await adding).toEqual({ ok: true, value: entry });
    expect(await editing).toEqual({ ok: false, failure: { message: "Gone", code: "not_found" } });
    expect(await learning).toEqual({ ok: true, value: entry });
    expect(await deleting).toMatchObject({ ok: false, failure: { code: "connection_lost" } });
  });

  test("a fully escaped list with maximum-length ids, terms and spellings fits one reply", () => {
    const terms = Array.from({ length: 500 }, (_, i) => ({
      id: String(i).padStart(200, "界"),
      term: String(i).padStart(64, "語"),
      heardAs: Array.from({ length: 8 }, (_, j) => String(8 * i + j).padStart(64, "字")),
      updated: i,
    }));
    const reply = { outcome: "result", connection: 1, result: { project, terms, limit: 500 } };
    const escaped = JSON.stringify(reply).replace(
      /[界語字]/gu,
      (character) => "\\u" + character.charCodeAt(0).toString(16),
    );
    expect(escaped.length).toBeLessThan(3 * 1024 * 1024);
    expect(readOutcome("dictation.wordList", JSON.parse(escaped))).toEqual(reply);
  });
});
