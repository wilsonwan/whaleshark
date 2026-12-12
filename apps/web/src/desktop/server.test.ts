import { maxFileBytes } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "./desktop";
import { maxErrorTextLength, readServer, unreadableState, type ServerEventMessage } from "./server";

const socket = "~/.whaleshark/server.sock";

/** A raw `server` part, as the preload exposes it, that passes on whatever the test gives. */
function rawServer() {
  let stateListener: (value: unknown) => void = () => {};
  let eventListener: (value: unknown) => void = () => {};
  const raw = {
    getState: vi.fn(async (): Promise<unknown> => ({ state: "connecting", socket })),
    request: vi.fn(async (_method: unknown, _params: unknown): Promise<unknown> => undefined),
    upload: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    dropUpload: vi.fn(),
    retry: vi.fn(),
    onStateChange: vi.fn((listener: (value: unknown) => void) => {
      stateListener = listener;
      return () => {};
    }),
    onEvent: vi.fn((listener: (value: unknown) => void) => {
      eventListener = listener;
      return () => {};
    }),
  };
  return {
    raw,
    pushState: (value: unknown) => stateListener(value),
    pushEvent: (value: unknown) => eventListener(value),
  };
}

const connected = {
  state: "connected",
  connection: 2,
  server: { name: "whaleshark-server", version: "0.0.0" },
  protocol: 1,
  features: [],
  socket,
  machine: "local",
};

describe("reading the server part", () => {
  test("is left out when it is missing or malformed", () => {
    expect(readDesktop({}).server).toBeUndefined();
    expect(readDesktop({ server: "server" }).server).toBeUndefined();
    for (const name of [
      "getState",
      "request",
      "upload",
      "dropUpload",
      "retry",
      "onStateChange",
      "onEvent",
    ]) {
      const { raw } = rawServer();
      expect(readDesktop({ server: { ...raw, [name]: 42 } }).server).toBeUndefined();
    }
    const throwing = {
      get server() {
        throw new Error("blocked");
      },
    };
    expect(readDesktop(throwing)).toEqual({});
  });

  test("is read with the window part, each on its own", () => {
    const { raw } = rawServer();
    const desktop = readDesktop({ server: raw, window: "broken" });
    expect(desktop.server).toBeDefined();
    expect(desktop.window).toBeUndefined();
  });

  test("passes on a well-formed state, and turns a malformed one into a failure", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    raw.getState.mockResolvedValueOnce(connected);
    expect(await server.getState()).toEqual(connected);
    raw.getState.mockResolvedValueOnce({ state: "connected", connection: "2", socket });
    expect(await server.getState()).toEqual(unreadableState);
    raw.getState.mockRejectedValueOnce(new Error("bridge"));
    expect(await server.getState()).toEqual(unreadableState);
    const states: unknown[] = [];
    server.onStateChange((state) => states.push(state));
    pushState({ state: "not-running", connectedBefore: true, socket, machine: "local" });
    pushState({ state: "not-running", socket });
    pushState({ state: "listening", socket });
    pushState(null);
    expect(states).toEqual([
      { state: "not-running", connectedBefore: true, socket, machine: "local" },
      unreadableState,
      unreadableState,
      unreadableState,
    ]);
  });

  test("reads each kind of state", async () => {
    const { raw } = rawServer();
    const server = readServer(raw)!;
    const machine = "0123456789ab";
    const states = [
      { state: "connecting", socket, machine },
      connected,
      { state: "not-running", connectedBefore: false, socket, machine },
      {
        state: "incompatible",
        server: { name: "whaleshark-server", version: "3.0.0" },
        serverProtocol: 2,
        appProtocol: 1,
        socket,
        machine,
      },
      {
        state: "unavailable",
        message: "Permission denied",
        connectedBefore: false,
        socket,
        machine,
      },
      { state: "needs-person", reason: "auth", message: "Permission denied", socket, machine },
      { state: "needs-person", reason: "host-key-unknown", message: "No key", socket, machine },
      { state: "needs-person", reason: "host-key-changed", message: "Changed", socket, machine },
      { state: "not-installed", reason: "missing", socket, machine },
      { state: "not-installed", reason: "old", socket, machine },
    ];
    for (const state of states) {
      raw.getState.mockResolvedValueOnce(state);
      expect(await server.getState()).toEqual(state);
    }
  });

  test("checks a result against the method's schema, and treats anything malformed as a failure", async () => {
    const { raw } = rawServer();
    const server = readServer(raw)!;
    const result = { epoch: "e", seq: 1, reset: true, entities: [] };
    raw.request.mockResolvedValueOnce({ outcome: "result", connection: 1, result });
    expect(await server.request("directory.subscribe", {})).toEqual({
      outcome: "result",
      connection: 1,
      result,
    });
    expect(raw.request).toHaveBeenLastCalledWith("directory.subscribe", {}, undefined, undefined);
    raw.request.mockResolvedValueOnce({ outcome: "result", connection: 1, result });
    await server.request("directory.subscribe", {}, { timeoutMs: 60_000 });
    expect(raw.request).toHaveBeenLastCalledWith(
      "directory.subscribe",
      {},
      { timeoutMs: 60_000 },
      undefined,
    );
    const invalid = { outcome: "failure", reason: "invalid" };
    for (const outcome of [
      { outcome: "result", connection: 1, result: { epoch: "e" } },
      { outcome: "result", connection: 0, result },
      { outcome: "error", code: 7, message: "x" },
      { outcome: "failure", reason: "gone" },
      { outcome: "maybe" },
      undefined,
    ]) {
      raw.request.mockResolvedValueOnce(outcome);
      expect(await server.request("directory.subscribe", {})).toEqual(invalid);
    }
    raw.request.mockRejectedValueOnce(new Error("bridge"));
    expect(await server.request("ping", {})).toEqual(invalid);
    raw.request.mockResolvedValueOnce({ outcome: "error", code: "unknown_method", message: "No" });
    expect(await server.request("ping", {})).toEqual({
      outcome: "error",
      code: "unknown_method",
      message: "No",
    });
    for (const reason of ["not_connected", "connection_lost", "timeout"]) {
      raw.request.mockResolvedValueOnce({ outcome: "failure", reason });
      expect(await server.request("ping", {})).toEqual({ outcome: "failure", reason });
    }
  });

  test("cuts a server error's message and code to the limit", async () => {
    const { raw } = rawServer();
    const server = readServer(raw)!;
    const long = "é".repeat(maxErrorTextLength + 50);
    raw.request.mockResolvedValueOnce({ outcome: "error", code: long, message: long });
    expect(await server.request("ping", {})).toEqual({
      outcome: "error",
      code: "é".repeat(maxErrorTextLength),
      message: "é".repeat(maxErrorTextLength),
    });
    const exact = "x".repeat(maxErrorTextLength);
    raw.request.mockResolvedValueOnce({ outcome: "error", code: "e", message: exact });
    expect(await server.request("ping", {})).toMatchObject({ message: exact });
  });

  test("checks events against the event table, ignores an unknown name, and reports a malformed one", () => {
    const { raw, pushEvent } = rawServer();
    const server = readServer(raw)!;
    const events: ServerEventMessage[] = [];
    server.onEvent((event) => events.push(event));
    const data = { epoch: "e", previous: 1, seq: 2, entities: [] };
    pushEvent({ connection: 1, name: "directory.changed", data });
    pushEvent({ connection: 1, name: "session.changed", data: {} });
    pushEvent({ connection: 1, name: "directory.changed", data: { ...data, seq: 1 } });
    pushEvent({ connection: "1", name: "directory.changed", data });
    pushEvent("event");
    expect(events).toEqual([
      { kind: "event", connection: 1, name: "directory.changed", data },
      { kind: "invalid" },
      { kind: "invalid" },
      { kind: "invalid" },
    ]);
  });

  test("passes try again on", () => {
    const { raw } = rawServer();
    readServer(raw)!.retry();
    expect(raw.retry).toHaveBeenCalledOnce();
  });
});

const forge = "0123456789ab";
const anvil = "ba9876543210";
const directoryData = { epoch: "e", previous: 1, seq: 2, entities: [] };
const ping = { outcome: "result", connection: 1, result: {} };

const connecting = (machine?: string) => ({
  state: "connecting",
  socket,
  ...(machine === undefined ? {} : { machine }),
});

describe("machines in states", () => {
  test("a state with no machine is this computer's", async () => {
    const { raw } = rawServer();
    raw.getState.mockResolvedValueOnce({ state: "connecting", socket });
    expect(await readServer(raw)!.getState()).toEqual({
      state: "connecting",
      socket,
      machine: "local",
    });
  });

  test("a machine that is not text makes the state unreadable", async () => {
    const { raw } = rawServer();
    raw.getState.mockResolvedValueOnce({ state: "connecting", socket, machine: 7 });
    expect(await readServer(raw)!.getState()).toEqual(unreadableState);
  });

  test.each([
    [
      "a needs-person state with an unknown reason",
      { state: "needs-person", reason: "luck", message: "m" },
    ],
    ["a needs-person state with no message", { state: "needs-person", reason: "auth" }],
    ["a not-installed state with an unknown reason", { state: "not-installed", reason: "gone" }],
  ])("%s is unreadable, and keeps its machine", (_name, body) => {
    const { raw, pushState } = rawServer();
    const states: unknown[] = [];
    readServer(raw)!.onStateChange((state) => states.push(state));
    pushState({ ...body, socket, machine: forge });
    expect(states).toEqual([{ ...unreadableState, machine: forge }]);
  });

  test("a state that names no machine at all stays on the machine chosen", () => {
    const { raw, pushState } = rawServer();
    const states: unknown[] = [];
    readServer(raw)!.onStateChange((state) => states.push(state));
    pushState(connecting(forge));
    pushState(null);
    expect(states).toEqual([
      { state: "connecting", socket, machine: forge },
      { ...unreadableState, machine: forge },
    ]);
  });

  test("subscribes to the raw states once, whoever listens", () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    expect(raw.onStateChange).toHaveBeenCalledOnce();
    const first = vi.fn();
    const second = vi.fn();
    const stop = server.onStateChange(first);
    server.onStateChange(second);
    pushState(connecting(forge));
    stop();
    pushState(connecting(anvil));
    expect(raw.onStateChange).toHaveBeenCalledOnce();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledTimes(2);
  });
});

describe("the chosen machine", () => {
  test("is the machine of the newest state, and an event from another machine is dropped", () => {
    const { raw, pushState, pushEvent } = rawServer();
    const events: ServerEventMessage[] = [];
    readServer(raw)!.onEvent((event) => events.push(event));
    pushState(connecting(forge));
    pushEvent({ connection: 1, machine: anvil, name: "directory.changed", data: directoryData });
    expect(events).toEqual([]);
    pushEvent({ connection: 1, machine: forge, name: "directory.changed", data: directoryData });
    expect(events).toHaveLength(1);
    pushState(connecting(anvil));
    pushEvent({ connection: 1, machine: forge, name: "directory.changed", data: directoryData });
    pushEvent({ connection: 1, machine: anvil, name: "directory.changed", data: directoryData });
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ kind: "event", name: "directory.changed" });
  });

  test("an event with no machine comes from this computer", () => {
    const { raw, pushState, pushEvent } = rawServer();
    const events: ServerEventMessage[] = [];
    readServer(raw)!.onEvent((event) => events.push(event));
    pushState(connecting(forge));
    pushEvent({ connection: 1, name: "directory.changed", data: directoryData });
    expect(events).toEqual([]);
    pushState(connecting());
    pushEvent({ connection: 1, name: "directory.changed", data: directoryData });
    expect(events).toHaveLength(1);
  });

  test("an invalid event is not judged by its machine when it names none", () => {
    const { raw, pushState, pushEvent } = rawServer();
    const events: ServerEventMessage[] = [];
    readServer(raw)!.onEvent((event) => events.push(event));
    pushState(connecting(forge));
    pushEvent("event");
    pushEvent({ connection: 1, machine: 7, name: "directory.changed", data: directoryData });
    expect(events).toEqual([{ kind: "invalid" }, { kind: "invalid" }]);
  });

  test("is not known before the first state, and then every event passes", () => {
    const { raw, pushEvent } = rawServer();
    const events: ServerEventMessage[] = [];
    readServer(raw)!.onEvent((event) => events.push(event));
    pushEvent({ connection: 1, machine: anvil, name: "directory.changed", data: directoryData });
    expect(events).toHaveLength(1);
  });

  test("is learned from the state read when none has been pushed, and a pushed one wins", async () => {
    const { raw, pushState, pushEvent } = rawServer();
    const server = readServer(raw)!;
    const events: ServerEventMessage[] = [];
    server.onEvent((event) => events.push(event));
    raw.getState.mockResolvedValueOnce(connecting(forge));
    await server.getState();
    pushEvent({ connection: 1, machine: anvil, name: "directory.changed", data: directoryData });
    expect(events).toEqual([]);
    pushState(connecting(anvil));
    raw.getState.mockResolvedValueOnce(connecting(forge));
    await server.getState();
    pushEvent({ connection: 1, machine: anvil, name: "directory.changed", data: directoryData });
    expect(events).toHaveLength(1);
  });

  test("names the machine of the newest state in each request", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    raw.getState.mockResolvedValueOnce(connecting(forge));
    await server.getState();
    await server.request("ping", {});
    expect(raw.request).toHaveBeenLastCalledWith("ping", {}, undefined, forge);
    pushState(connecting(anvil));
    await server.request("ping", {});
    expect(raw.request).toHaveBeenLastCalledWith("ping", {}, undefined, anvil);
  });

  test("turns a reply from another machine, at the time it arrives, into a lost connection", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState(connecting(forge));
    let reply: (value: unknown) => void = () => {};
    raw.request.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
    const pending = server.request("ping", {});
    pushState(connecting(anvil));
    reply({ ...ping, machine: forge });
    expect(await pending).toEqual({ outcome: "failure", reason: "connection_lost" });
  });

  test.each([
    ["a result", { ...ping, machine: anvil }],
    ["an error", { outcome: "error", machine: anvil, code: "c", message: "m" }],
    ["a failure", { outcome: "failure", machine: anvil, reason: "timeout" }],
    ["a reply that cannot be read", { outcome: "maybe", machine: anvil }],
  ])("turns %s from another machine into a lost connection", async (_name, outcome) => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState(connecting(forge));
    raw.request.mockResolvedValueOnce(outcome);
    expect(await server.request("ping", {})).toEqual({
      outcome: "failure",
      reason: "connection_lost",
    });
  });

  test("passes a reply from the chosen machine, and one with no machine when this computer is chosen", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState(connecting(forge));
    raw.request.mockResolvedValueOnce({
      outcome: "error",
      machine: forge,
      code: "c",
      message: "m",
    });
    expect(await server.request("ping", {})).toEqual({
      outcome: "error",
      code: "c",
      message: "m",
    });
    pushState(connecting());
    raw.request.mockResolvedValueOnce({ outcome: "failure", reason: "timeout" });
    expect(await server.request("ping", {})).toEqual({ outcome: "failure", reason: "timeout" });
  });

  test("judges no reply before the first state", async () => {
    const { raw } = rawServer();
    raw.request.mockResolvedValueOnce({ outcome: "failure", machine: anvil, reason: "timeout" });
    expect(await readServer(raw)!.request("ping", {})).toEqual({
      outcome: "failure",
      reason: "timeout",
    });
  });

  test("reads a reply whose machine is not text as invalid", async () => {
    const { raw, pushState } = rawServer();
    pushState(connecting(forge));
    raw.request.mockResolvedValueOnce({ outcome: "failure", machine: 3, reason: "timeout" });
    expect(await readServer(raw)!.request("ping", {})).toEqual({
      outcome: "failure",
      reason: "invalid",
    });
  });
});

describe("uploading through the preload", () => {
  const params = { name: "n", size: 1 };
  const attachment = { ...params, id: "a1", kind: "file", mediaType: null };
  const answer = { outcome: "result", machine: forge, connection: 2, result: { attachment } };
  const lost = { outcome: "failure", reason: "connection_lost" };
  const bytes = new Uint8Array([1]);
  const invalid = { outcome: "failure", reason: "invalid" };

  test("forwards only the bytes in the view and validates the result", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState(connecting(forge));
    const signal = new AbortController().signal;
    raw.upload.mockResolvedValueOnce(answer);
    expect(await server.upload(params, Buffer.from([3, 1, 4]).subarray(1, 2), signal)).toEqual({
      outcome: "result",
      connection: 2,
      result: { attachment },
    });
    expect(raw.upload).toHaveBeenCalledWith(params, bytes.buffer, 1, forge);
    raw.upload.mockResolvedValueOnce({ ...answer, result: {} });
    expect(await server.upload(params, bytes, signal)).toEqual(invalid);
    raw.upload.mockRejectedValueOnce(new Error("bridge"));
    expect(await server.upload(params, bytes, signal)).toEqual(invalid);
    raw.upload.mockResolvedValueOnce({ ...answer, machine: anvil });
    expect(await server.upload(params, bytes, signal)).toEqual(lost);
  });

  test("ties a cancellation to one call and drops replies after switching away and back", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState(connecting(forge));
    const cancelled = new AbortController();
    const switched = new AbortController();
    raw.upload.mockResolvedValue(answer);
    const first = server.upload(params, bytes, cancelled.signal);
    const second = server.upload(params, bytes, switched.signal);
    cancelled.abort();
    expect(raw.dropUpload.mock.calls).toEqual([[1, forge]]);
    expect(await first).toEqual(lost);
    expect(await second).toMatchObject({ outcome: "result" });
    switched.abort();
    expect(raw.dropUpload).toHaveBeenCalledOnce();
    const late = server.upload(params, bytes, new AbortController().signal);
    pushState(connecting(anvil));
    pushState(connecting(forge));
    expect(await late).toEqual(lost);
  });

  test("refuses a missing machine, pre-cancelled call, oversized file or changed size before the bridge", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    const signal = new AbortController().signal;
    expect(await server.upload(params, bytes, signal)).toMatchObject({ outcome: "failure" });
    pushState(connecting(forge));
    expect(await server.upload(params, bytes, AbortSignal.abort())).toEqual(lost);
    const size = maxFileBytes + 1;
    expect(await server.upload({ ...params, size }, new Uint8Array(size), signal)).toEqual(invalid);
    expect(await server.upload({ ...params, size: 0 }, bytes, signal)).toEqual(invalid);
    expect(raw.upload).not.toHaveBeenCalled();
  });
});

test("data for the chosen machine is checked and isolated from ordinary events", () => {
  const { raw, pushState } = rawServer();
  const listeners = new Set<(value: unknown) => void>();
  raw.onEvent.mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const push = (value: unknown) => {
    for (const listener of listeners) listener(value);
  };
  const server = readServer(raw)!;
  const ordinary = vi.fn();
  const data = vi.fn();
  server.onEvent(ordinary);
  const stop = server.onData!(data);
  pushState(connected);
  const frame = {
    kind: "data",
    connection: 1,
    machine: "local",
    transfer: 1,
    bytes: Uint8Array.of(3),
  };
  push({ ...frame, machine: "away" });
  expect(data).not.toHaveBeenCalled();
  push(frame);
  expect(data).toHaveBeenCalledWith(frame);
  const max = {
    ...frame,
    connection: Number.MAX_SAFE_INTEGER,
    transfer: 4294967295,
    bytes: new Uint8Array(1048576),
  };
  push(max);
  expect(data.mock.calls[1]?.[0].bytes).toBe(max.bytes);
  for (const bad of [
    { machine: null },
    { connection: 0 },
    { connection: 1.5 },
    { connection: 2 ** 53 },
    { transfer: 0 },
    { transfer: 1.5 },
    { transfer: 4294967296 },
    { bytes: [] },
    { bytes: new Uint8Array() },
    { bytes: new Uint8Array(1048577) },
  ]) {
    data.mockClear();
    push({ ...frame, ...bad });
    expect(data).toHaveBeenCalledExactlyOnceWith({ kind: "invalid" });
  }
  expect(ordinary).not.toHaveBeenCalled();
  stop();
  data.mockClear();
  push(frame);
  expect(data).not.toHaveBeenCalled();
});
