import { protocolMajor } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { FakeSocket } from "./fake-socket";
import {
  checkGapMs,
  checkTimeoutMs,
  localBackoff,
  notInstalledRecheckMs,
  ServerConnection,
  sshBackoff,
  startLimitMs,
  startRetryMs,
  type Backoff,
  type ServerEvent,
} from "./server-connection";
import { describeState, type ConnectionState, type FailureOutcome } from "./server-state";

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(
  options: {
    machine?: string;
    backoff?: Backoff;
    random?: () => number;
    socket?: string;
    startsServer?: () => boolean;
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const states: ConnectionState[] = [];
  const events: ServerEvent[] = [];
  const log: string[] = [];
  const connection = new ServerConnection({
    socket: options.socket ?? "ssh://box",
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    machine: options.machine,
    backoff: options.backoff,
    random: options.random ?? (() => 0),
    startsServer: options.startsServer,
    log: (line) => log.push(line),
    openCarrier: (carrierEvents) => {
      const socket = new FakeSocket(carrierEvents);
      sockets.push(socket);
      return {
        unsentBytes: () => 0,
        write: (bytes) => socket.write(bytes),
        close: () => void (socket.closed = true),
      };
    },
  });
  connection.attachPage({
    state: (state) => states.push(state),
    event: (event) => events.push(event),
  });
  const last = () => sockets.at(-1)!;
  const fail = (outcome: FailureOutcome, socket = last()) =>
    socket.events.failed({ message: "", outcome });
  return { connection, sockets, states, events, log, last, fail };
}

const unavailable = (message = "Connection refused"): FailureOutcome => ({
  state: "unavailable",
  message,
});

test.each<[string, object]>([
  ["connected", { state: "connected", connection: 1, protocol: 1, features: [] }],
  ["incompatible", { state: "incompatible", serverProtocol: 2, appProtocol: 1 }],
])("the server's name and version keep the %s log line whole", (_name, body) => {
  const server = { name: "a\nforged\u001b[2J", version: "1\r\u0085\u0007" };
  const line = describeState({ ...body, server, socket: "ssh://box", machine: "m" } as never);
  expect(line).toContain("a?forged?[2J 1???");
  expect(line).not.toMatch(/\p{Cc}/u);
});

describe("an SSH machine's connection", () => {
  test("carries the machine id in its states, events and request outcomes", async () => {
    const { connection, last, states, events } = setup({ machine: "0123456789ab" });
    connection.start();
    expect(connection.state).toEqual({
      state: "connecting",
      socket: "ssh://box",
      machine: "0123456789ab",
    });
    expect(await connection.request("ping", {})).toEqual({
      outcome: "failure",
      machine: "0123456789ab",
      reason: "not_connected",
    });
    last().hello();
    await settle();
    expect(states.at(-1)).toMatchObject({ state: "connected", machine: "0123456789ab" });
    last().send({
      type: "event",
      name: "directory.changed",
      data: { epoch: "e", previous: 0, seq: 1, entities: [] },
    });
    expect(events[0]).toMatchObject({
      machine: "0123456789ab",
      connection: 1,
      name: "directory.changed",
    });
    expect(await connection.request("nope", {})).toMatchObject({
      outcome: "error",
      machine: "0123456789ab",
    });
    const ping = connection.request("ping", {});
    await settle();
    last().send({ type: "reply", id: last().requests()[0]!.id, result: {} });
    expect(await ping).toEqual({
      outcome: "result",
      connection: 1,
      machine: "0123456789ab",
      result: {},
    });
    last().end();
    expect(await connection.request("ping", {})).toEqual({
      outcome: "failure",
      machine: "0123456789ab",
      reason: "not_connected",
    });
  });

  test("logs the machine id, and for an SSH machine never the message", () => {
    const { connection, last, fail, log } = setup({ machine: "0123456789ab" });
    connection.start();
    fail(unavailable("alice@box: Permission denied (token hunter2)"));
    connection.retry();
    fail({ state: "needs-person", reason: "auth", message: "secret text" }, last());
    expect(log).toEqual([
      "Server connection 0123456789ab: connecting to ssh://box",
      "Server connection 0123456789ab: unavailable",
      "Server connection 0123456789ab: needs the person (auth)",
    ]);
    const local = setup({ socket: "~/s" });
    local.connection.start();
    local.last().events.failed({ code: "EACCES", message: "" });
    expect(local.log.at(-1)).toContain("Permission denied: this user cannot open ~/s");
  });
});

describe("the waits between attempts", () => {
  async function waits(
    options: Parameters<typeof setup>[0],
    count: number,
    outcome = unavailable(),
  ) {
    const { connection, sockets, fail } = setup(options);
    connection.start();
    const found: number[] = [];
    for (let index = 0; index < count; index++) {
      fail(outcome);
      const before = sockets.length;
      let waited = 0;
      while (sockets.length === before) {
        await vi.advanceTimersByTimeAsync(1);
        waited++;
        if (waited > 100_000) throw new Error("no attempt");
      }
      found.push(waited);
    }
    return found;
  }

  test("this computer keeps its waits: 250 ms doubling to 5 s", async () => {
    expect(localBackoff).toEqual({ firstWaitMs: 250, longestWaitMs: 5000, stableMs: 10_000 });
    expect(await waits({ machine: "local" }, 7)).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000]);
  });

  test("an SSH machine waits 1 s doubling to 30 s", async () => {
    expect(sshBackoff).toEqual({ firstWaitMs: 1000, longestWaitMs: 30_000, stableMs: 60_000 });
    expect(await waits({ machine: "m", backoff: sshBackoff }, 8)).toEqual([
      1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000,
    ]);
  });

  test("each wait is shortened at random by up to 20%", async () => {
    expect(await waits({ machine: "m", backoff: sshBackoff, random: () => 0.5 }, 3)).toEqual([
      900, 1800, 3600,
    ]);
    expect(await waits({ machine: "m", backoff: sshBackoff, random: () => 0.9999 }, 2)).toEqual([
      800, 1600,
    ]);
  });

  test("a connection that lasts the stable time resets the waits; a shorter one does not", async () => {
    for (const [lasted, next] of [
      [59_999, 2000],
      [60_000, 1000],
    ] as const) {
      const { connection, sockets, last, fail } = setup({ machine: "m", backoff: sshBackoff });
      connection.start();
      fail(unavailable());
      await vi.advanceTimersByTimeAsync(1000);
      last().hello();
      await settle();
      await vi.advanceTimersByTimeAsync(lasted);
      last().end();
      const before = sockets.length;
      await vi.advanceTimersByTimeAsync(next - 1);
      expect(sockets.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.length).toBe(before + 1);
    }
  });

  test("a server that is not compatible is looked at again after the longest wait", async () => {
    for (const [backoff, longest] of [
      [undefined, 5000],
      [sshBackoff, 30_000],
    ] as const) {
      const { connection, sockets, last } = setup({ backoff });
      connection.start();
      last().hello(protocolMajor + 1);
      await settle();
      expect(connection.state.state).toBe("incompatible");
      const before = sockets.length;
      await vi.advanceTimersByTimeAsync(longest - 1);
      expect(sockets.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.length).toBe(before + 1);
    }
  });
});

describe("a failure only a person can fix", () => {
  const needsPerson: FailureOutcome = {
    state: "needs-person",
    reason: "auth",
    message: "Permission denied",
  };

  test("stops the attempts until retry", async () => {
    const { connection, sockets, fail, states } = setup({ machine: "m", backoff: sshBackoff });
    connection.start();
    fail(needsPerson);
    expect(connection.state).toMatchObject({
      state: "needs-person",
      reason: "auth",
      message: "Permission denied",
    });
    expect(connection.waiting).toBe(false);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(sockets).toHaveLength(1);
    connection.retry();
    expect(sockets).toHaveLength(2);
    expect(states.map((state) => state.state)).toEqual(["needs-person"]);
  });

  test("a retry while an attempt runs starts no second attempt", async () => {
    const { connection, sockets, fail, last } = setup({ machine: "m", backoff: sshBackoff });
    connection.start();
    fail(needsPerson);
    connection.retry();
    connection.retry();
    connection.retry();
    expect(sockets).toHaveLength(2);
    last().hello();
    await settle();
    connection.retry();
    expect(sockets).toHaveLength(2);
  });

  describe("a check", () => {
    const pings = (socket: FakeSocket) =>
      socket.requests().filter((message) => message.method === "ping");
    const answer = (socket: FakeSocket) =>
      socket.send({ type: "reply", id: pings(socket).at(-1)!.id, result: {} });

    async function open() {
      const made = setup({ machine: "m", backoff: sshBackoff });
      made.connection.start();
      made.last().hello();
      await settle();
      return made;
    }

    test("leaves a connection that answers", async () => {
      const { connection, sockets, last } = await open();
      connection.check(true);
      expect(pings(last())).toHaveLength(1);
      answer(last());
      await vi.advanceTimersByTimeAsync(checkTimeoutMs * 2);
      expect(last().closed).toBe(false);
      expect(sockets).toHaveLength(1);
    });

    test("leaves a connection as long as something else comes before the answer", async () => {
      const { connection, last } = await open();
      connection.check(true);
      for (let i = 0; i < 3; i++) {
        last().send({ type: "event", name: "later", data: {} });
        await vi.advanceTimersByTimeAsync(checkTimeoutMs);
        expect(last().closed).toBe(false);
      }
      await vi.advanceTimersByTimeAsync(checkTimeoutMs);
      expect(last().closed).toBe(true);
    });

    test("replaces a connection that says nothing", async () => {
      const { connection, sockets, last } = await open();
      connection.check(true);
      await vi.advanceTimersByTimeAsync(checkTimeoutMs - 1);
      expect(sockets[0]!.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets[0]!.closed).toBe(true);
      await vi.advanceTimersByTimeAsync(sshBackoff.firstWaitMs);
      expect(sockets).toHaveLength(2);
      last().hello();
      await settle();
      expect(connection.state).toMatchObject({ state: "connected", connection: 2 });
    });

    test("asks once however often the app comes to the front", async () => {
      const { connection, last } = await open();
      for (let i = 0; i < 20; i++) connection.check(false);
      answer(last());
      await settle();
      connection.check(false);
      expect(pings(last())).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(checkGapMs);
      connection.check(false);
      expect(pings(last())).toHaveLength(2);
    });

    test("ends a long wait, with a pause between the attempts it asks for", async () => {
      const { connection, sockets, fail } = setup({ machine: "m", backoff: sshBackoff });
      connection.start();
      for (const wait of [1, 2, 4, 8, 16]) {
        fail(unavailable());
        await vi.advanceTimersByTimeAsync(wait * 1000);
      }
      fail(unavailable());
      expect(sockets).toHaveLength(6);
      for (let i = 0; i < 20; i++) connection.check(false);
      expect(sockets).toHaveLength(6);
      await vi.advanceTimersByTimeAsync(checkGapMs);
      expect(sockets).toHaveLength(7);
      fail(unavailable());
      await vi.advanceTimersByTimeAsync(checkGapMs * 2);
      expect(sockets).toHaveLength(7);
      connection.check(false);
      expect(sockets).toHaveLength(8);
    });

    test("after a wake the waits begin again at the shortest", async () => {
      const { connection, sockets, fail } = setup({ machine: "m", backoff: sshBackoff });
      connection.start();
      for (const wait of [1, 2, 4, 8]) {
        fail(unavailable());
        await vi.advanceTimersByTimeAsync(wait * 1000);
      }
      fail(unavailable());
      await vi.advanceTimersByTimeAsync(checkGapMs);
      connection.check(true);
      expect(sockets).toHaveLength(6);
      fail(unavailable());
      await vi.advanceTimersByTimeAsync(sshBackoff.firstWaitMs);
      expect(sockets).toHaveLength(7);
    });

    test("never asks a person again, and starts nothing that is stopped", async () => {
      const { connection, sockets, fail } = setup({ machine: "m", backoff: sshBackoff });
      connection.check(true);
      expect(sockets).toHaveLength(0);
      connection.start();
      connection.check(true);
      expect(sockets).toHaveLength(1);
      fail(needsPerson);
      await vi.advanceTimersByTimeAsync(checkGapMs);
      connection.check(true);
      connection.stop();
      connection.check(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(1);
    });
  });

  test("a retry during a wait attempts now and the waits start again", async () => {
    const { connection, sockets, fail } = setup({ machine: "m", backoff: sshBackoff });
    connection.start();
    fail(unavailable());
    await vi.advanceTimersByTimeAsync(1000);
    fail(unavailable());
    expect(connection.waiting).toBe(true);
    connection.retry();
    expect(sockets).toHaveLength(3);
    expect(connection.waiting).toBe(false);
    fail(unavailable());
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(4);
  });
});

describe("a machine with no usable server", () => {
  test("is looked at again every 5 minutes, and at once on retry", async () => {
    expect(notInstalledRecheckMs).toBe(300_000);
    const { connection, sockets, fail } = setup({ machine: "m", backoff: sshBackoff });
    connection.start();
    for (let round = 1; round <= 3; round++) {
      fail({ state: "not-installed", reason: "missing" });
      expect(connection.state).toMatchObject({ state: "not-installed", reason: "missing" });
      await vi.advanceTimersByTimeAsync(299_999);
      expect(sockets).toHaveLength(round);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(round + 1);
    }
    fail({ state: "not-installed", reason: "old" });
    connection.retry();
    expect(sockets).toHaveLength(5);
  });

  test("not-running and unavailable from a carrier keep whether it connected before", async () => {
    const { connection, last, fail } = setup({ machine: "m" });
    connection.start();
    fail({ state: "not-running" });
    expect(connection.state).toMatchObject({ state: "not-running", connectedBefore: false });
    await vi.advanceTimersByTimeAsync(250);
    last().hello();
    await settle();
    last().end();
    await vi.advanceTimersByTimeAsync(500);
    fail(unavailable("Cannot find box"));
    expect(connection.state).toMatchObject({
      state: "unavailable",
      message: "Cannot find box",
      connectedBefore: true,
    });
  });
});

describe("stopping and starting again", () => {
  test("stop ends the attempt, reports Not connected and makes no attempt until start", async () => {
    const { connection, sockets, last, states } = setup({ machine: "m" });
    connection.start();
    last().hello();
    await settle();
    connection.stop();
    expect(last().closed).toBe(true);
    expect(connection.state).toEqual({
      state: "unavailable",
      message: "Not connected.",
      connectedBefore: false,
      socket: "ssh://box",
      machine: "m",
    });
    expect(states.at(-1)).toBe(connection.state);
    connection.retry();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(sockets).toHaveLength(1);
    connection.start();
    expect(connection.state.state).toBe("connecting");
    expect(sockets).toHaveLength(2);
    last().hello();
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", connection: 2 });
  });

  test("a start after a stop is a first connection: nothing is remembered of the one before", async () => {
    const { connection, sockets, last, fail } = setup({ machine: "m", backoff: sshBackoff });
    connection.start();
    last().hello();
    await settle();
    fail(unavailable());
    connection.stop();
    connection.start();
    fail(unavailable("again"));
    expect(connection.state).toMatchObject({ message: "again", connectedBefore: false });
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);
  });

  test("stop during a wait cancels it, and a request after it is not_connected", async () => {
    const { connection, sockets, fail } = setup({ machine: "m" });
    connection.start();
    fail(unavailable());
    connection.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(await connection.request("ping", {})).toMatchObject({ reason: "not_connected" });
  });

  test("restart ends the attempt and starts one now at the new address", async () => {
    const { connection, sockets, last } = setup({ machine: "m", backoff: sshBackoff });
    connection.start();
    last().hello();
    await settle();
    const first = last();
    connection.restart("ssh://other:22");
    expect(first.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(connection.state).toEqual({
      state: "connecting",
      socket: "ssh://other:22",
      machine: "m",
    });
  });

  test("restart of a connection that is not started only changes its address", () => {
    const { connection, sockets, states } = setup({ machine: "m" });
    connection.stop();
    connection.restart("ssh://other");
    expect(sockets).toHaveLength(0);
    expect(connection.state).toMatchObject({ state: "unavailable", socket: "ssh://other" });
    expect(states.at(-1)?.socket).toBe("ssh://other");
  });

  test("a closed connection cannot be started, stopped or restarted", () => {
    const { connection, sockets } = setup({ machine: "m" });
    connection.start();
    connection.close();
    connection.stop();
    connection.restart("ssh://x");
    connection.start();
    expect(sockets).toHaveLength(1);
  });
});

describe("a server that a change just started", () => {
  const starting = { state: "connecting", starting: true, socket: "ssh://box", machine: "m" };

  test("is starting until it answers, and is tried each second", async () => {
    const { connection, sockets, states, last, fail } = setup({ machine: "m" });
    connection.start();
    fail({ state: "not-installed", reason: "missing" });
    states.length = 0;
    connection.expectStart();
    connection.retry();
    for (let round = 0; round < 5; round++) {
      expect(sockets).toHaveLength(round + 2);
      fail({ state: "not-running" });
      await vi.advanceTimersByTimeAsync(startRetryMs);
    }
    expect(states).toEqual([starting]);
    last().hello();
    await settle();
    expect(connection.state.state).toBe("connected");
    last().end();
    await vi.advanceTimersByTimeAsync(sshBackoff.firstWaitMs);
    fail({ state: "not-running" });
    expect(connection.state).toMatchObject({ state: "not-running", connectedBefore: true });
  });

  test("is not running when it does not answer in time", async () => {
    const { connection, fail } = setup({ machine: "m" });
    connection.start();
    connection.expectStart();
    for (let passed = 0; passed < startLimitMs; passed += startRetryMs) {
      fail({ state: "not-running" });
      expect(connection.state).toEqual(starting);
      await vi.advanceTimersByTimeAsync(startRetryMs);
    }
    fail({ state: "not-running" });
    expect(connection.state).toMatchObject({ state: "not-running", connectedBefore: false });
  });

  test("is starting after the old one said that it stops", async () => {
    const { connection, last } = setup({ machine: "m" });
    connection.start();
    last().hello();
    await settle();
    connection.expectStart();
    last().send({ type: "bye", reason: "stopping", message: "The server is stopping" });
    last().end();
    await settle();
    expect(connection.state).toEqual(starting);
  });

  test("is starting from the first attempt, and after a loss, where an attempt starts it", async () => {
    let installed = true;
    const { connection, last, fail, states } = setup({
      machine: "m",
      startsServer: () => installed,
    });
    connection.start();
    expect(connection.state).toEqual(starting);
    fail({ state: "not-running" });
    expect(connection.state).toEqual(starting);
    await vi.advanceTimersByTimeAsync(startRetryMs);
    last().hello();
    await settle();
    states.length = 0;
    last().send({ type: "bye", reason: "stopping", message: "The server is stopping" });
    last().end();
    await settle();
    expect(states).toEqual([starting]);
    await vi.advanceTimersByTimeAsync(startLimitMs);
    fail({ state: "not-running" });
    expect(connection.state.state).toBe("not-running");
    connection.retry("person");
    expect(connection.state).toEqual(starting);
    fail({ state: "not-installed", reason: "missing" });
    installed = false;
    connection.retry("person");
    expect(connection.state.state).toBe("not-installed");
  });

  test("shows every other failure, and a failed change, at once", async () => {
    const { connection, fail } = setup({ machine: "m" });
    connection.start();
    connection.expectStart();
    fail(unavailable());
    expect(connection.state.state).toBe("unavailable");
    connection.forgetStart();
    await vi.advanceTimersByTimeAsync(localBackoff.firstWaitMs);
    fail({ state: "not-running" });
    expect(connection.state.state).toBe("not-running");
  });
});
