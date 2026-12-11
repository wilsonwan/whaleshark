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
};

describe("reading the server part", () => {
  test("is left out when it is missing or malformed", () => {
    expect(readDesktop({}).server).toBeUndefined();
    expect(readDesktop({ server: "server" }).server).toBeUndefined();
    for (const name of ["getState", "request", "retry", "onStateChange", "onEvent"]) {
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
    pushState({ state: "not-running", connectedBefore: true, socket });
    pushState({ state: "not-running", socket });
    pushState({ state: "listening", socket });
    pushState(null);
    expect(states).toEqual([
      { state: "not-running", connectedBefore: true, socket },
      unreadableState,
      unreadableState,
      unreadableState,
    ]);
  });

  test("reads each kind of state", async () => {
    const { raw } = rawServer();
    const server = readServer(raw)!;
    const states = [
      { state: "connecting", socket },
      connected,
      { state: "not-running", connectedBefore: false, socket },
      {
        state: "incompatible",
        server: { name: "whaleshark-server", version: "3.0.0" },
        serverProtocol: 2,
        appProtocol: 1,
        socket,
      },
      { state: "unavailable", message: "Permission denied", connectedBefore: false, socket },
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
    expect(raw.request).toHaveBeenLastCalledWith("directory.subscribe", {}, undefined);
    raw.request.mockResolvedValueOnce({ outcome: "result", connection: 1, result });
    await server.request("directory.subscribe", {}, { timeoutMs: 60_000 });
    expect(raw.request).toHaveBeenLastCalledWith("directory.subscribe", {}, { timeoutMs: 60_000 });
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
