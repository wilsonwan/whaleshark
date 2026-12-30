import { setImmediate } from "node:timers/promises";
import { createServerSource } from "../sessions/server-source";
import { fakeMachines, localSummary, sshSummary } from "../test/machines";
import { maxFileBytes } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "./desktop";
import { maxErrorTextLength, readServer, unreadableState, type ServerEventMessage } from "./server";

const socket = "~/.whaleshark/server.sock";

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
    const machine = "local";
    const states = [
      { state: "connecting", socket, machine },
      { state: "connecting", starting: true, socket, machine },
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
      {
        state: "needs-person",
        reason: "auth",
        pairingEnded: true,
        message: "Pair again.",
        socket,
        machine,
      },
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

  test("webhook replies cross the bridge only with the right fields", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState({ ...connected, features: ["webhooks"] });
    for (const on of [true, "yes"]) {
      raw.request.mockResolvedValueOnce({ outcome: "result", connection: 2, result: { on } });
      const reply = await server.request("webhooks.status", {});
      if (on === true) expect(reply).toMatchObject({ outcome: "result", result: { on } });
      else expect(reply).toMatchObject({ outcome: "failure", reason: "invalid" });
    }
  });

  test("checks a result against the method's schema, and treats anything malformed as a failure", async () => {
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState({ ...connected, connection: 1 });
    const result = { epoch: "e", seq: 1, reset: true, entities: [] };
    raw.request.mockResolvedValueOnce({ outcome: "result", connection: 1, result });
    expect(await server.request("directory.subscribe", {})).toEqual({
      outcome: "result",
      connection: 1,
      result,
    });
    expect(raw.request).toHaveBeenLastCalledWith(
      "directory.subscribe",
      {},
      undefined,
      "local",
      1,
      undefined,
    );
    raw.request.mockResolvedValueOnce({ outcome: "result", connection: 1, result });
    await server.request("directory.subscribe", {}, { timeoutMs: 60_000 });
    expect(raw.request).toHaveBeenLastCalledWith(
      "directory.subscribe",
      {},
      { timeoutMs: 60_000 },
      "local",
      1,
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
    const { raw, pushState } = rawServer();
    const server = readServer(raw)!;
    pushState({ ...connected, connection: 1 });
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
    const { raw, pushState, pushEvent } = rawServer();
    const server = readServer(raw)!;
    pushState({ ...connected, connection: 1 });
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

const local = {
  id: "local",
  kind: "local",
  name: "Here",
  route: 10,
  active: true,
  state: { ...connected, connection: 1 },
};
const remote = (id: string, connection: number) => ({
  id,
  kind: "ssh",
  host: "box",
  name: "Box",
  route: connection + 10,
  active: true,
  state: { ...connected, machine: id, connection },
});
const box = remote(forge, 2);
const lost = { outcome: "failure", reason: "connection_lost" };
const offline = { outcome: "failure", reason: "not_connected" };
const changed = (machine: string, connection: number) => ({
  machine,
  connection,
  name: "directory.changed",
  data: directoryData,
});

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function desktop(list: Promise<unknown> = Promise.resolve([])) {
  const bridge = rawServer();
  let update!: (list: unknown) => void;
  const install = vi.fn(async () => ({ ok: true }));
  const machines = {
    list: () => list,
    onChange: (listener: typeof update) => {
      update = listener;
      return () => {};
    },
    save: vi.fn(),
    remove: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    retry: vi.fn(),
    choose: vi.fn(),
    chosen: vi.fn(),
    describe: vi.fn(),
    reached: vi.fn(),
    storeProblem: vi.fn(),
  };
  const checked = readDesktop({
    instance: { kind: "default" },
    carriedServer: { version: "1.0.0" },
    machines,
    server: { ...bridge.raw, install },
  });
  function choose(id: string, selection: number) {
    update(
      [local, box, remote(anvil, 3)].map((row) => (row.id === id ? { ...row, selection } : row)),
    );
  }
  return {
    ...bridge,
    install,
    update,
    choose,
    server: checked.server!,
    machines: checked.machines!,
  };
}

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
    const { machines, choose, pushState } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    const states: unknown[] = [];
    server.onStateChange((state) => states.push(state));
    pushState({ ...body, socket, machine: forge });
    expect(states).toEqual([{ ...unreadableState, machine: forge }]);
  });

  test("a multi-machine bridge never assumes a missing id means local", async () => {
    const { server, choose, pushState, pushEvent, raw } = desktop();
    choose("local", 1);
    const listener = vi.fn();
    server.onStateChange(listener);
    server.onEvent(listener);
    pushState({ state: "connecting", socket });
    pushState(null);
    pushEvent({ connection: 1, name: "directory.changed", data: directoryData });
    expect(listener).not.toHaveBeenCalled();
    raw.request.mockResolvedValueOnce(ping);
    expect(await server.request("ping", {})).toEqual(lost);
    raw.getState.mockResolvedValueOnce({ state: "connecting", socket });
    expect(await server.getState()).toEqual(unreadableState);
    expect(await server.request("ping", {})).toEqual(offline);
  });

  test("only the local fallback accepts unlabelled states, replies and events", async () => {
    const { raw, pushState, pushEvent } = rawServer();
    const server = readServer(raw)!;
    pushState({ ...connected, connection: 1, machine: undefined });
    raw.request.mockResolvedValueOnce(ping);
    expect(await server.request("ping", {})).toEqual(ping);
    const listener = vi.fn();
    server.onEvent(listener);
    pushEvent({ ...changed("local", 1), machine: undefined });
    pushEvent(changed(forge, 1));
    expect(listener).toHaveBeenCalledOnce();
    pushState(box.state);
    expect(await server.request("ping", {})).toEqual(offline);
  });
});

describe("machines sharing one bridge", () => {
  test("keeps the default server local alongside two listeners", () => {
    const { raw, server, machines, choose, pushEvent, pushState } = desktop();
    choose(forge, 1);
    const here = machines.server("local");
    const there = machines.server(forge);
    expect(machines.server(forge)).toBe(there);
    const selected = vi.fn();
    const left = vi.fn();
    const right = vi.fn();
    const stop = here.onEvent(left);
    there.onEvent(right);
    server.onEvent(selected);
    const states = vi.fn();
    const localStates = vi.fn();
    server.onStateChange(states);
    here.onStateChange(localStates);
    pushEvent(changed("local", 1));
    pushEvent(changed(forge, 2));
    pushEvent(changed(forge, 1));
    pushEvent({ ...changed("local", 1), data: {} });
    pushEvent({ ...changed(forge, 2), name: "unknown.event" });
    expect(left).toHaveBeenCalledTimes(2);
    expect(left).toHaveBeenLastCalledWith({ kind: "invalid" });
    expect(right).toHaveBeenCalledOnce();
    expect(selected.mock.calls).toEqual(left.mock.calls);
    stop();
    pushState({ ...connected, connection: 4 });
    expect(states).toHaveBeenCalledOnce();
    expect(localStates).toHaveBeenCalledOnce();
    choose("local", 2);
    expect(states).toHaveBeenCalledExactlyOnceWith({ ...connected, connection: 4 });
    pushEvent(changed(forge, 2));
    pushEvent(changed("local", 1));
    pushEvent(changed("local", 4));
    expect(selected).toHaveBeenCalledTimes(3);
    expect(selected).toHaveBeenLastCalledWith(expect.objectContaining({ connection: 4 }));
    expect(left).toHaveBeenCalledTimes(2);
    expect(right).toHaveBeenCalledTimes(2);
    expect(raw.onStateChange).toHaveBeenCalledOnce();
    expect(raw.onEvent).toHaveBeenCalledOnce();
  });

  test("a bound source subscribes once when the first list follows a push", async () => {
    const initial = deferred();
    const { raw, machines, pushState } = desktop(initial.promise);
    raw.getState.mockResolvedValue(box.state);
    raw.request.mockImplementation(async (method) => ({
      outcome: "result",
      machine: forge,
      connection: 2,
      result:
        method === "directory.subscribe"
          ? { epoch: "e", seq: 1, reset: true, entities: [] }
          : { agents: [] },
    }));
    const bound = machines.server(forge);
    const sources = [createServerSource(bound)];
    const listener = vi.fn();
    bound.onStateChange(listener);
    try {
      pushState(box.state);
      const early = listener.mock.calls.length;
      initial.resolve([{ ...box, selection: 1 }, local]);
      await setImmediate();
      for (const source of sources) expect(source.getConnection()).toMatchObject({ live: true });
      expect(early).toBe(0);
      expect(listener).toHaveBeenCalledExactlyOnceWith(box.state);
      for (const method of ["directory.subscribe", "agents.list"])
        expect(raw.request.mock.calls.filter(([name]) => name === method)).toHaveLength(1);
    } finally {
      for (const source of sources) source.close();
    }
  });

  test.each(["before", "during"])(
    "a push %s the initial read beats a stale answer",
    async (when) => {
      const initial = deferred();
      const { raw, machines, pushState, pushEvent } = desktop(initial.promise);
      const bound = machines.server(forge);
      const latest = { ...box.state, connection: 5 };
      const event = vi.fn();
      bound.onEvent(event);
      raw.getState.mockResolvedValue(box.state);
      if (when === "before") pushState(latest);
      const reads = [bound.getState(), machines.server(forge).getState()];
      if (when === "during") pushState(latest);
      initial.resolve([{ ...box, selection: 1 }, local]);
      expect(await Promise.all(reads)).toEqual([latest, latest]);
      pushEvent(changed(forge, 2));
      pushEvent(changed(forge, 5));
      expect(event).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ connection: 5 }));
    },
  );

  test("unsubscribing one state listener leaves the other in place", () => {
    const { choose, machines, pushState } = desktop();
    choose(forge, 1);
    const bound = machines.server(forge);
    const first = vi.fn();
    const second = vi.fn();
    const stop = bound.onStateChange(first);
    bound.onStateChange(second);
    pushState(box.state);
    stop();
    pushState({ ...box.state, connection: 5 });
    expect(first).toHaveBeenCalledExactlyOnceWith(box.state);
    expect(second).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenLastCalledWith({ ...box.state, connection: 5 });
  });

  test("a malformed reply id is invalid only for the caller", async () => {
    const { choose, raw, machines } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    raw.request
      .mockResolvedValueOnce({ ...ping, machine: 3, connection: 2 })
      .mockResolvedValueOnce({ ...ping, machine: "local" });
    expect(await server.request("ping", {})).toEqual({ outcome: "failure", reason: "invalid" });
    expect(await machines.server("local").request("ping", {})).toEqual(ping);
  });

  test("a matching reply arriving after the connection ended or changed is lost", async () => {
    const { machines, choose, raw, pushState } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    raw.request.mockResolvedValue({ ...ping, machine: forge, connection: 2 });
    const disconnected = server.request("ping", {});
    pushState({ machine: forge, state: "connecting", socket });
    expect(await disconnected).toEqual(lost);
    pushState(box.state);
    const replaced = server.request("ping", {});
    pushState({ ...box.state, connection: 3 });
    expect(await replaced).toEqual(lost);
  });

  test.each(["state", "event"])("removal during %s delivery stops remaining callbacks", (kind) => {
    const { choose, machines, update, pushEvent, pushState } = desktop();
    choose("local", 1);
    const bound = machines.server(forge);
    const listener = vi.fn();
    const remove = () => update([{ ...local, selection: 1 }]);
    if (kind === "state") {
      bound.onStateChange((state) => {
        if (state.state === "connected") remove();
      });
      bound.onStateChange(listener);
      pushState(box.state);
      expect(listener).toHaveBeenCalledExactlyOnceWith({ ...unreadableState, machine: forge });
    } else {
      bound.onEvent(remove);
      bound.onEvent(listener);
      pushEvent(changed(forge, 2));
      expect(listener).not.toHaveBeenCalled();
    }
  });

  test("before the list only local and 32 valid saved ids can retain listeners", () => {
    const { machines, update } = desktop();
    const invalid = vi.fn();
    machines.server("ABCDEFGHIJKL").onStateChange(invalid);
    const saved = vi.fn();
    for (let i = 0; i < 32; i++)
      machines.server(i.toString(16).padStart(12, "0")).onStateChange(saved);
    const overflow = vi.fn();
    machines.server(forge).onStateChange(overflow);
    update([local]);
    expect(invalid).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledTimes(32);
    expect(overflow).not.toHaveBeenCalled();
  });

  test("without local the list still stops at 32 saved machines", async () => {
    const rows = Array.from({ length: 33 }, (_, i) => ({
      ...remote(i.toString(16).padStart(12, "0"), i + 1),
      name: `Box ${i}`,
    }));
    expect(await desktop(Promise.resolve(rows)).machines.list()).toEqual(rows.slice(0, 32));
  });

  test("retry uses the bound route, even while offline", () => {
    const { update, server, machines, raw } = desktop();
    update([
      local,
      { ...box, selection: 4, state: { state: "connecting", machine: forge, socket } },
    ]);
    server.retry();
    machines.server(forge).retry();
    expect(raw.retry.mock.calls).toEqual([
      ["local", local.route, undefined],
      [forge, 12, undefined],
    ]);
  });

  test("a missing or malformed route cannot authorize a retry", () => {
    const { update, machines, raw } = desktop();
    for (const route of [undefined, "1", 0, 1.5, 2 ** 53]) {
      update([{ ...box, selection: 1, route }]);
      machines.server(forge).retry();
    }
    expect(raw.retry).not.toHaveBeenCalled();
    update([{ ...box, selection: 1, route: Number.MAX_SAFE_INTEGER }]);
    machines.server(forge).retry();
    expect(raw.retry).toHaveBeenCalledExactlyOnceWith(forge, Number.MAX_SAFE_INTEGER, undefined);
  });

  test("fake machine parts follow their own state and retire on removal", async () => {
    const row = sshSummary(forge, "Forge");
    const fake = fakeMachines([localSummary(), row]);
    const { part } = fake;
    const bound = part.server(forge);
    expect(part.server(forge)).toBe(bound);
    expect(await part.server(anvil).getState()).toEqual({ ...unreadableState, machine: anvil });
    const states = vi.fn();
    bound.onStateChange(states);
    fake.set([
      localSummary(),
      sshSummary(forge, "Forge", { ...localSummary().state, machine: forge }),
    ]);
    expect(await bound.getState()).toMatchObject({ state: "connected", machine: forge });
    const pending = bound.request("ping", {});
    fake.set([localSummary()]);
    expect(await pending).toEqual(lost);
    expect(await bound.request("ping", {})).toEqual(offline);
    expect(await bound.getState()).toEqual({ ...unreadableState, machine: forge });
    fake.set([localSummary(), row]);
    expect(part.server(forge)).not.toBe(bound);
    expect(states).toHaveBeenCalledTimes(2);
  });

  test("a pushed state wins even before the first list arrives", async () => {
    const initial = deferred();
    const { machines, raw, pushState } = desktop(initial.promise);
    const server = machines.server(forge);
    pushState({ ...box.state, connection: 5 });
    const selected = deferred();
    server.onStateChange(selected.resolve);
    initial.resolve([{ ...box, selection: 1 }, local]);
    expect(await selected.promise).toMatchObject({ machine: forge, connection: 5 });
    raw.request.mockResolvedValueOnce({ ...ping, machine: forge, connection: 5 });
    expect(await server.request("ping", {})).toMatchObject({ connection: 5 });
    expect(raw.request).toHaveBeenCalledExactlyOnceWith("ping", {}, undefined, forge, 5, undefined);
  });

  test("late list and state reads cannot restore a previous connection or choice", async () => {
    const initial = deferred();
    const { raw, server, machines, choose, pushState } = desktop(initial.promise);
    choose(forge, 1);
    const other = deferred();
    const selected = deferred();
    raw.getState.mockReturnValueOnce(other.promise).mockReturnValueOnce(selected.promise);
    const a = machines.server("local").getState();
    const b = machines.server(forge).getState();
    expect(raw.getState.mock.calls).toEqual([["local"], [forge]]);
    const next = { ...connected, connection: 4 };
    pushState(next);
    choose("local", 2);
    initial.resolve([{ ...box, selection: 1 }]);
    selected.resolve(box.state);
    other.resolve(local.state);
    expect(await a).toEqual(next);
    expect(await b).toEqual(box.state);
    raw.request.mockResolvedValueOnce({ ...ping, machine: "local", connection: 4 });
    expect(await server.request("ping", {})).toMatchObject({ connection: 4 });
    expect(raw.request).toHaveBeenCalledWith("ping", {}, undefined, "local", 4, undefined);
  });

  test("filter changes leave both calls alone", async () => {
    const { raw, server, machines, choose } = desktop();
    choose(forge, 1);
    raw.request
      .mockResolvedValueOnce({ ...ping, machine: "local", connection: 1 })
      .mockResolvedValueOnce({ ...ping, machine: forge, connection: 2 });
    const write = server.request("ping", {});
    const bound = machines.server(forge).request("ping", {});
    choose(anvil, 2);
    choose(forge, 3);
    expect(await write).toMatchObject({ outcome: "result" });
    expect(await bound).toMatchObject({ outcome: "result" });
    expect(raw.request.mock.calls).toEqual([
      ["ping", {}, undefined, "local", 1, undefined],
      ["ping", {}, undefined, forge, 2, undefined],
    ]);
  });

  test.each([
    { ...ping, machine: anvil },
    { ...ping, machine: forge, connection: 3 },
    { outcome: "error", machine: anvil, code: "c", message: "m" },
    { outcome: "failure", machine: anvil, reason: "timeout" },
    { outcome: "maybe", machine: anvil },
  ])("loses a reply from another link %j", async (reply) => {
    const { machines, raw, choose } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    raw.request.mockResolvedValueOnce(reply);
    expect(await server.request("ping", {})).toEqual(lost);
  });

  test("disconnect and reconnect discard errors too, and an offline call is never replayed", async () => {
    const { machines, raw, choose, pushState } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    raw.request.mockResolvedValue({
      outcome: "error",
      code: "c",
      message: "m",
      machine: forge,
      connection: 3,
    });
    const call = server.request("ping", {});
    pushState({ machine: forge, state: "connecting", socket });
    expect(await server.request("ping", {})).toEqual(offline);
    pushState({ ...box.state, connection: 3 });
    expect(await call).toEqual(lost);
    expect(raw.request).toHaveBeenCalledOnce();
    expect(await server.request("ping", {})).toEqual({ outcome: "error", code: "c", message: "m" });
  });

  test("an invalid state affects only its link and server messages have a code point limit", async () => {
    const { machines, choose, pushState, raw } = desktop();
    choose(forge, 1);
    const here = machines.server("local");
    const there = machines.server(forge);
    const states = vi.fn();
    there.onStateChange(states);
    pushState({
      machine: forge,
      state: "unavailable",
      socket,
      connectedBefore: true,
      message: "🐋".repeat(2001),
    });
    expect(states).toHaveBeenCalledWith(expect.objectContaining({ message: "🐋".repeat(2000) }));
    pushState({ machine: forge, state: "bad" });
    expect(states).toHaveBeenLastCalledWith({ ...unreadableState, machine: forge });
    expect(await there.request("ping", {})).toEqual(offline);
    raw.request.mockResolvedValueOnce({ ...ping, machine: "local" });
    expect(await here.request("ping", {})).toEqual(ping);
    raw.request.mockResolvedValueOnce({ machine: "local", outcome: "failure", reason: "timeout" });
    expect(await here.request("ping", {})).toMatchObject({ reason: "invalid" });
  });

  test("only listed active machines can send, only local can install and removed listeners retire", async () => {
    const { raw, install, machines, server, update, pushEvent } = desktop();
    update([
      { ...local, selection: 1 },
      { ...box, active: false },
    ]);
    const bound = machines.server(forge);
    expect(bound.install).toBeUndefined();
    expect(await machines.server("local").install!()).toEqual({ ok: true });
    expect(install).toHaveBeenCalledOnce();
    expect(
      await server.request("browser.announce", {
        session: "s",
        generation: "a".repeat(32),
        shared: true,
      }),
    ).toMatchObject({ reason: "invalid" });
    expect(await server.request("pages.read", { page: "p", session: "s" })).toMatchObject({
      reason: "invalid",
    });
    for (const id of [forge, anvil, "LOCAL", "", "ABCDEFGHIJKL", "a".repeat(13)]) {
      const part = machines.server(id);
      expect(await part.request("ping", {})).toEqual(offline);
      part.retry();
    }
    expect(raw.retry).not.toHaveBeenCalled();
    expect(raw.request).not.toHaveBeenCalled();
    update([{ ...local, selection: 1 }, box]);
    bound.retry();
    expect(raw.retry).toHaveBeenCalledExactlyOnceWith(forge, 12, undefined);
    const listener = vi.fn();
    bound.onEvent(listener);
    const pending = bound.request("ping", {});
    update([{ ...local, selection: 1 }]);
    expect(await pending).toEqual(lost);
    expect(await bound.request("ping", {})).toEqual(offline);
    update([{ ...local, selection: 1 }, box]);
    pushEvent(changed(forge, 2));
    expect(listener).not.toHaveBeenCalled();
    expect(machines.server(forge)).not.toBe(bound);
  });

  test("accepts 32 saved ids alongside local and bounds the displayed names", async () => {
    const rows = Array.from({ length: 33 }, (_, i) => ({
      ...remote(i.toString(16).padStart(12, "0"), i + 2),
      name: `Box ${i}`,
    }));
    rows[31]!.name = "🐋".repeat(64);
    const list = [{ ...local, selection: 1 }, ...rows];
    const { machines, raw, server, update } = desktop(Promise.resolve(list));
    expect(await machines.list()).toEqual(list.slice(0, 33));
    server.retry();
    for (const row of rows) machines.server(row.id).retry();
    expect(raw.retry.mock.calls.map(([id]) => id)).toEqual(list.slice(0, 33).map((row) => row.id));
    expect(await machines.server(rows[32]!.id).request("ping", {})).toEqual(offline);
    rows[31]!.name += "a";
    update(list);
    expect(await machines.list()).toHaveLength(32);
  });
});

test("answers on a transfer go to its own connection, and need a desktop app that has them", async () => {
  const sendData = vi.fn();
  const { raw, pushState } = rawServer();
  const server = readServer({ ...raw, sendData })!;
  const bytes = Uint8Array.of(2);
  server.sendData!(7, bytes, 2);
  pushState(connected);
  server.sendData!(7, bytes, 1);
  expect(sendData).not.toHaveBeenCalled();
  server.sendData!(7, bytes, 2);
  expect(sendData).toHaveBeenCalledExactlyOnceWith(7, bytes, "local", 2);
  expect("sendData" in readServer(raw)!).toBe(false);
});

describe("uploading through the preload", () => {
  const params = { name: "n", size: 1 };
  const attachment = { ...params, id: "a1", kind: "file", mediaType: null };
  const answer = { outcome: "result", machine: forge, connection: 2, result: { attachment } };
  const bytes = new Uint8Array([1]);
  const invalid = { outcome: "failure", reason: "invalid" };

  test("reads only the requested part of a large remote attachment", async () => {
    const { machines, raw, choose } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    const file = new File(["abc"], "film.mp4");
    const slice = vi.spyOn(file, "slice");
    raw.upload.mockImplementationOnce(async (_, read) => {
      if (typeof read !== "function") throw new Error();
      expect(
        new Uint8Array(await (read as (at: number, size: number) => Promise<ArrayBuffer>)(1, 2)),
      ).toEqual(Uint8Array.of(98, 99));
      return answer;
    });
    await server.upload({ name: file.name, size: 3 }, file, new AbortController().signal);
    expect(slice).toHaveBeenCalledWith(1, 3);
  });

  test("forwards only the bytes in the view and validates the result", async () => {
    const { machines, raw, choose } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    const signal = new AbortController().signal;
    raw.upload.mockResolvedValueOnce(answer);
    expect(await server.upload(params, Buffer.from([3, 1, 4]).subarray(1, 2), signal)).toEqual({
      outcome: "result",
      connection: 2,
      result: { attachment },
    });
    expect(raw.upload).toHaveBeenCalledWith(params, bytes.buffer, 1, forge, 2, undefined);
    raw.upload.mockResolvedValueOnce({ ...answer, result: {} });
    expect(await server.upload(params, bytes, signal)).toEqual(invalid);
    raw.upload.mockRejectedValueOnce(new Error("bridge"));
    expect(await server.upload(params, bytes, signal)).toEqual(invalid);
    raw.upload.mockResolvedValueOnce({ ...answer, machine: anvil });
    expect(await server.upload(params, bytes, signal)).toEqual(lost);
  });

  test("equal upload ids and their signals stay on the original connections", async () => {
    const { raw, machines, choose, pushState } = desktop();
    choose(forge, 1);
    const one = new AbortController();
    const two = new AbortController();
    raw.upload
      .mockResolvedValueOnce(answer)
      .mockResolvedValueOnce({ ...answer, machine: "local", connection: 1 });
    const a = machines.server(forge).upload(params, bytes, one.signal);
    const b = machines.server("local").upload(params, bytes, two.signal);
    expect(raw.upload.mock.calls.map((call) => call.slice(2))).toEqual([
      [1, forge, 2, undefined],
      [1, "local", 1, undefined],
    ]);
    pushState({ ...box.state, connection: 4 });
    one.abort();
    expect(raw.dropUpload).toHaveBeenCalledExactlyOnceWith(1, forge, 2);
    expect(await a).toEqual(lost);
    expect(await b).toMatchObject({ outcome: "result", connection: 1 });
  });

  test("ties a cancellation to one call and preserves uploads when filtering", async () => {
    const { machines, raw, choose } = desktop();
    const server = machines.server(forge);
    choose(forge, 1);
    const cancelled = new AbortController();
    const switched = new AbortController();
    raw.upload.mockResolvedValue(answer);
    const first = server.upload(params, bytes, cancelled.signal);
    const second = server.upload(params, bytes, switched.signal);
    expect(raw.upload.mock.calls.map((call) => call[2])).toEqual([1, 2]);
    cancelled.abort();
    expect(raw.dropUpload.mock.calls).toEqual([[1, forge, 2]]);
    expect(await first).toEqual(lost);
    expect(await second).toMatchObject({ outcome: "result" });
    switched.abort();
    expect(raw.dropUpload).toHaveBeenCalledOnce();
    const late = server.upload(params, bytes, new AbortController().signal);
    choose(anvil, 2);
    choose(forge, 3);
    expect(await late).toMatchObject({ outcome: "result" });
  });

  test("refuses a missing machine, pre-cancelled call, oversized file or changed size before the bridge", async () => {
    const { raw, choose, server } = desktop();
    const signal = new AbortController().signal;
    expect(await server.upload(params, bytes, signal)).toMatchObject({ outcome: "failure" });
    choose(forge, 1);
    expect(await server.upload(params, bytes, AbortSignal.abort())).toEqual(lost);
    const size = maxFileBytes + 1;
    expect(await server.upload({ ...params, size }, new Uint8Array(size), signal)).toEqual(invalid);
    expect(await server.upload({ ...params, size: 0 }, bytes, signal)).toEqual(invalid);
    expect(raw.upload).not.toHaveBeenCalled();
  });
});

test("data for the chosen machine is checked and isolated from ordinary events", () => {
  const { raw, pushState, pushEvent: push } = rawServer();
  const server = readServer(raw)!;
  const ordinary = vi.fn();
  const data = vi.fn();
  server.onEvent(ordinary);
  const stop = server.onData!(data);
  pushState(connected);
  const frame = {
    kind: "data",
    connection: 2,
    machine: "local",
    transfer: 1,
    bytes: Uint8Array.of(3),
  };
  push({ ...frame, machine: "away" });
  push({ ...frame, connection: 1 });
  expect(data).not.toHaveBeenCalled();
  push(frame);
  expect(data).toHaveBeenCalledWith(frame);
  const max = {
    ...frame,
    connection: Number.MAX_SAFE_INTEGER,
    transfer: 4294967295,
    bytes: new Uint8Array(1048576),
  };
  pushState({ ...connected, connection: max.connection });
  push(max);
  expect(data.mock.calls[1]?.[0].bytes).toBe(max.bytes);
  pushState(connected);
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

test("binary frames share the event subscription and follow only their own live link", () => {
  const { server, machines, choose, raw, pushEvent, update } = desktop();
  choose(forge, 1);
  const bound = machines.server(forge);
  const selected = vi.fn();
  const remote = vi.fn();
  const here = vi.fn();
  const ordinary = vi.fn();
  server.onData!(selected);
  bound.onData!(remote);
  machines.server("local").onData!(here);
  bound.onEvent(ordinary);
  expect(raw.onEvent).toHaveBeenCalledOnce();
  const frame = {
    kind: "data",
    machine: forge,
    connection: 2,
    transfer: 1,
    bytes: Uint8Array.of(1),
  };
  pushEvent({ ...frame, machine: undefined });
  pushEvent({ ...frame, connection: 1 });
  pushEvent(changed(forge, 2));
  pushEvent(frame);
  expect(selected).not.toHaveBeenCalled();
  expect(remote).toHaveBeenCalledExactlyOnceWith(frame);
  choose("local", 2);
  pushEvent({ ...frame, bytes: null });
  expect(remote).toHaveBeenLastCalledWith({ kind: "invalid" });
  expect(here).not.toHaveBeenCalled();
  expect(selected).not.toHaveBeenCalled();
  const localFrame = { ...frame, machine: "local", connection: 1 };
  pushEvent(localFrame);
  expect(here).toHaveBeenCalledExactlyOnceWith(localFrame);
  expect(selected).toHaveBeenLastCalledWith(localFrame);
  expect(ordinary).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "event" }));
  bound.onData!(() => update([{ ...local, selection: 2 }]));
  const retired = vi.fn();
  bound.onData!(retired);
  pushEvent(frame);
  expect(remote).toHaveBeenCalledTimes(3);
  expect(retired).not.toHaveBeenCalled();
});

test("a client has no implicit target before selection or after removal", async () => {
  const { raw, pushState, pushEvent } = rawServer();
  const fake = fakeMachines([]);
  const denial = vi.fn(async () => true);
  const api = readDesktop({
    platform: "windows",
    localServer: false,
    microphoneDenied: denial,
    instance: { kind: "default" },
    carriedServer: { version: "1.0.0" },
    machines: fake.part,
    server: { ...raw, install: vi.fn() },
  });
  expect(api.platform).toBe("windows");
  expect(api.localServer).toBe(false);
  expect(api.carriedServer).toBeUndefined();
  expect(denial).not.toHaveBeenCalled();
  expect(await api.microphoneDenied!()).toBe(true);
  expect(denial).toHaveBeenCalledExactlyOnceWith();
  expect(
    readDesktop({ platform: "linux", microphoneDenied: denial }).microphoneDenied,
  ).toBeUndefined();
  const server = api.server!;
  const machines = api.machines!;
  const listener = vi.fn();
  server.onEvent(listener);
  const empty = async () => {
    expect(await machines.chosen()).toBeNull();
    expect(await server.getState()).toEqual({ state: "no-machine", machine: null, socket: "" });
    expect(server.install).toBeUndefined();
    expect(await server.request("ping", {})).toEqual(offline);
    expect(
      await server.upload({ name: "n", size: 1 }, new Uint8Array(1), new AbortController().signal),
    ).toEqual(offline);
    expect(await machines.server("local").getState()).toEqual(await server.getState());
    expect(await machines.server("local").request("ping", {})).toEqual(offline);
    server.retry();
    expect(raw.retry).not.toHaveBeenCalled();
    expect(raw.upload).not.toHaveBeenCalled();
  };
  pushState(connected);
  await empty();
  expect(raw.getState).not.toHaveBeenCalled();
  const row = sshSummary(
    forge,
    "Box",
    { ...connected, state: "connected", machine: forge },
    { route: 3, selection: 7 },
  );
  fake.set([row]);
  const reply = deferred();
  raw.request.mockReturnValueOnce(reply.promise);
  expect(await server.request("ping", {})).toEqual(offline);
  const pending = machines.server(forge).request("ping", {});
  expect(raw.request).toHaveBeenCalledExactlyOnceWith("ping", {}, undefined, forge, 2, undefined);
  fake.set([]);
  pushState(row.state);
  pushEvent(changed(forge, 2));
  reply.resolve({ ...ping, machine: forge, connection: 2 });
  expect(await pending).toEqual(lost);
  expect(listener).not.toHaveBeenCalled();
  await empty();
});
