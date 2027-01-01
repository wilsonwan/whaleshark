import {
  directoryChangedSchema,
  directorySubscribeResultSchema,
  maxFrameLength,
  type DirectoryChanged,
  type Message,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { maxHeldOutputBytes } from "./connection.ts";
import { Directory } from "./directory.ts";
import { directoryHandlers } from "./methods.ts";
import { setupConnection, setupHandlers } from "./test-connection.ts";
import { ping } from "./test-support.ts";

const machine = (id: string, name: string) => ({ kind: "machine" as const, id, data: { name } });

function record(directory: Directory, cursor?: { epoch: string; seq: number }) {
  const changes: DirectoryChanged[] = [];
  const subscription = directory.subscribe(cursor, (change) => changes.push(change));
  return { ...subscription, changes };
}

const handlersOn = (directory: Directory) => ({
  ...setupHandlers(),
  ...directoryHandlers(directory),
});

const events = (sent: Message[]) =>
  sent.filter((message) => message.type === "event" && message.name === "directory.changed");

describe("epoch and seq", () => {
  test("a directory starts at seq 0 with a fresh epoch of at least 128 bits", () => {
    const first = new Directory();
    const second = new Directory();
    expect(first.seq).toBe(0);
    expect(first.epoch).not.toBe(second.epoch);
    expect(first.epoch).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(first.epoch, "base64url")).toHaveLength(16);
  });

  test("every change adds 1 and stamps the entity with the new seq", () => {
    const directory = new Directory();
    expect(directory.put(machine("m1", "a"))).toEqual({ ...machine("m1", "a"), seq: 1 });
    expect(directory.put(machine("m1", "b"))).toEqual({ ...machine("m1", "b"), seq: 2 });
    expect(directory.seq).toBe(2);
    expect(directory.get("machine", "m1")).toEqual({ ...machine("m1", "b"), seq: 2 });
  });
});

describe("cursor rules", () => {
  function filled() {
    const directory = new Directory("epoch-1");
    directory.put(machine("m1", "one"));
    directory.put(machine("m2", "two"));
    directory.put(machine("m1", "one, renamed"));
    directory.put(machine("m3", "three"));
    return directory;
  }
  const all = [
    { ...machine("m2", "two"), seq: 2 },
    { ...machine("m1", "one, renamed"), seq: 3 },
    { ...machine("m3", "three"), seq: 4 },
  ];

  test("a client that missed a deletion resets even after a later machine change", () => {
    const directory = filled();
    const before = { epoch: directory.epoch, seq: directory.seq };
    directory.put({
      kind: "machine",
      id: "m1",
      data: { name: "one", deletedSession: "gone", archivedSessions: 0 },
    });
    directory.put(machine("m1", "new"));
    expect(record(directory, before).result.reset).toBe(true);
  });

  test("no cursor gives a reset with every entity", () => {
    expect(filled().subscribe(undefined, () => {}).result).toEqual({
      epoch: "epoch-1",
      seq: 4,
      reset: true,
      entities: all,
    });
  });

  test("a cursor from another epoch gives a reset, whatever its seq", () => {
    for (const seq of [0, 2, 4]) {
      expect(filled().subscribe({ epoch: "epoch-0", seq }, () => {}).result).toMatchObject({
        reset: true,
        entities: all,
      });
    }
  });

  test("a cursor ahead of the directory gives a reset", () => {
    for (const seq of [5, 104]) {
      expect(filled().subscribe({ epoch: "epoch-1", seq }, () => {}).result).toEqual({
        epoch: "epoch-1",
        seq: 4,
        reset: true,
        entities: all,
      });
    }
  });

  test("the current cursor gives nothing", () => {
    expect(filled().subscribe({ epoch: "epoch-1", seq: 4 }, () => {}).result).toEqual({
      epoch: "epoch-1",
      seq: 4,
      reset: false,
      entities: [],
    });
  });

  test("an older cursor gives exactly the entities changed since, in their latest state", () => {
    const at = (seq: number) => filled().subscribe({ epoch: "epoch-1", seq }, () => {}).result;
    expect(at(0)).toEqual({ epoch: "epoch-1", seq: 4, reset: false, entities: all });
    expect(at(1)).toEqual({ epoch: "epoch-1", seq: 4, reset: false, entities: all });
    expect(at(2).entities).toEqual(all.slice(1));
    expect(at(3).entities).toEqual([{ ...machine("m3", "three"), seq: 4 }]);
  });

  test("every reply matches the protocol's result schema", () => {
    for (const cursor of [undefined, { epoch: "epoch-1", seq: 2 }]) {
      const { result } = filled().subscribe(cursor, () => {});
      expect(directorySubscribeResultSchema.parse(result)).toEqual(result);
    }
  });
});

describe("ordering", () => {
  test("changes reach each subscriber in seq order, with previous equal to the seq before", () => {
    const directory = new Directory();
    directory.put(machine("m1", "a"));
    const first = record(directory);
    const second = record(directory, { epoch: directory.epoch, seq: 1 });
    directory.put(machine("m1", "b"));
    directory.put(machine("m2", "c"));
    directory.put(machine("m1", "d"));
    const expected = [
      {
        epoch: directory.epoch,
        previous: 1,
        seq: 2,
        entities: [{ ...machine("m1", "b"), seq: 2 }],
      },
      {
        epoch: directory.epoch,
        previous: 2,
        seq: 3,
        entities: [{ ...machine("m2", "c"), seq: 3 }],
      },
      {
        epoch: directory.epoch,
        previous: 3,
        seq: 4,
        entities: [{ ...machine("m1", "d"), seq: 4 }],
      },
    ];
    expect(first.changes).toEqual(expected);
    expect(second.changes).toEqual(expected);
    for (const change of expected) expect(directoryChangedSchema.parse(change)).toEqual(change);
  });

  test("a subscription started between two changes gets the first in its reply and only the second as an event", () => {
    const directory = new Directory();
    directory.put(machine("m1", "a"));
    const early = record(directory);
    directory.put(machine("m1", "first change"));
    const late = record(directory, { epoch: directory.epoch, seq: 1 });
    directory.put(machine("m1", "second change"));
    expect(late.result).toEqual({
      epoch: directory.epoch,
      seq: 2,
      reset: false,
      entities: [{ ...machine("m1", "first change"), seq: 2 }],
    });
    expect(late.changes.map((change) => change.seq)).toEqual([3]);
    expect(early.changes.map((change) => change.seq)).toEqual([2, 3]);
  });

  test("an ended subscription receives nothing more", () => {
    const directory = new Directory();
    const subscription = record(directory);
    directory.put(machine("m1", "a"));
    subscription.unsubscribe();
    directory.put(machine("m1", "b"));
    expect(subscription.changes.map((change) => change.seq)).toEqual([1]);
    expect(directory.subscribers).toBe(0);
  });
});

describe("directory.subscribe on a connection", () => {
  test.each([false, true])(
    "preparation settings require negotiation on snapshots and updates (%s)",
    (supported) => {
      const directory = new Directory();
      const setting = (prepareWorktrees: boolean) => ({
        kind: "settings" as const,
        id: "machine",
        data: {
          defaultProjectTrust: "ask" as const,
          defaultPermissionMode: "default",
          prepareWorktrees,
        },
      });
      directory.put(setting(true));
      const client = setupConnection({ directory, handlers: handlersOn(directory) });
      client.hello(supported ? ["worktree-preparation"] : []);
      client.request(1, "directory.subscribe", {});
      const snapshot = client.sent.at(-1);
      expect(snapshot?.type).toBe("reply");
      expect(JSON.stringify(snapshot).includes("prepareWorktrees")).toBe(supported);
      directory.put(setting(false));
      const event = events(client.sent)[0]!;
      const change = directoryChangedSchema.parse(event.type === "event" && event.data);
      expect(Object.hasOwn(change.entities[0]!.data, "prepareWorktrees")).toBe(supported);
    },
  );

  function subscribed(directory = new Directory()) {
    directory.put(machine("m1", "workstation"));
    const client = setupConnection({ directory, handlers: handlersOn(directory) });
    client.hello();
    return client;
  }

  test.each([[], ["schedule-checks"], ["delete-session"]].map((features) => ({ features })))(
    "deletion tells clients with $features to reset only if needed",
    ({ features }) => {
      const directory = new Directory();
      directory.put(machine("m1", "workstation"));
      const client = setupConnection({ directory, handlers: handlersOn(directory) });
      client.hello(features);
      client.request(1, "directory.subscribe", {});
      const cursor = { epoch: directory.epoch, seq: directory.seq };
      directory.put({
        kind: "machine",
        id: "m1",
        data: { name: "workstation", archivedSessions: 1, deletedSession: "gone" },
      });
      const event = events(client.sent)[0]!;
      const change = directoryChangedSchema.parse(event.type === "event" && event.data);
      if (features.includes("delete-session")) {
        expect(change.previous).toBe(cursor.seq);
        expect(change.entities[0]?.data).toMatchObject({ deletedSession: "gone" });
      } else {
        expect(change.previous).not.toBe(cursor.seq);
        client.request(2, "directory.subscribe", { cursor });
        expect(client.sent.at(-1)).toMatchObject({
          type: "reply",
          result: { reset: true, seq: directory.seq },
        });
      }
    },
  );

  test("a reply, then every later change as a directory.changed event", () => {
    const client = subscribed();
    const { directory, sent } = client;
    client.request(1, "directory.subscribe", {});
    directory.put(machine("m1", "renamed"));
    expect(sent.slice(1)).toEqual([
      {
        type: "reply",
        id: 1,
        result: {
          epoch: directory.epoch,
          seq: 1,
          reset: true,
          entities: [{ ...machine("m1", "workstation"), seq: 1 }],
        },
      },
      {
        type: "event",
        name: "directory.changed",
        data: {
          epoch: directory.epoch,
          previous: 1,
          seq: 2,
          entities: [{ ...machine("m1", "renamed"), seq: 2 }],
        },
      },
    ]);
  });

  test("a client that does not subscribe receives no event", () => {
    const client = subscribed();
    client.directory.put(machine("m1", "renamed"));
    client.connection.receive(ping(1));
    expect(client.sent.slice(1)).toEqual([{ type: "reply", id: 1, result: {} }]);
  });

  test("subscribing twice replaces the first: each reply follows the rules, and each change arrives once", () => {
    const client = subscribed();
    const { directory, sent } = client;
    client.request(1, "directory.subscribe");
    directory.put(machine("m1", "b"));
    client.request(2, "directory.subscribe", { cursor: { epoch: directory.epoch, seq: 1 } });
    directory.put(machine("m1", "c"));
    expect(directory.subscribers).toBe(1);
    expect(
      sent.slice(1).map((message) => [message.type, "id" in message ? message.id : 0]),
    ).toEqual([
      ["reply", 1],
      ["event", 0],
      ["reply", 2],
      ["event", 0],
    ]);
    expect(sent[3]).toMatchObject({
      result: { seq: 2, reset: false, entities: [{ seq: 2, data: { name: "b" } }] },
    });
    expect(events(sent).map((event) => event.type === "event" && event.data.seq)).toEqual([2, 3]);
  });

  test("three subscribers each receive one event for a change, after their reply", () => {
    const directory = new Directory();
    directory.put(machine("m1", "a"));
    const clients = [1, 2, 3].map(() => subscribed(directory));
    for (const client of clients) client.request(1, "directory.subscribe");
    directory.put(machine("m1", "b"));
    for (const client of clients) {
      expect(client.sent.slice(1).map((message) => message.type)).toEqual(["reply", "event"]);
    }
  });

  test("a change made while the reply is written comes as the first event after it, and is not in the reply", () => {
    const directory = new Directory();
    directory.put(machine("m1", "a"));
    let armed = false;
    let changed = false;
    const client: ReturnType<typeof setupConnection> = setupConnection({
      directory,
      handlers: handlersOn(directory),
      unsentBytes: () => {
        if (armed && !changed && client.sent.some((message) => message.type === "reply")) {
          changed = true;
          directory.put(machine("m1", "during the reply"));
        }
        return 0;
      },
    });
    client.hello();
    armed = true;
    client.request(1, "directory.subscribe");
    expect(client.sent.slice(1)).toMatchObject([
      { type: "reply", result: { seq: 1, entities: [{ data: { name: "a" } }] } },
      {
        type: "event",
        data: { previous: 1, seq: 2, entities: [{ data: { name: "during the reply" } }] },
      },
    ]);
  });

  test.each([
    ["a seq of -1", { epoch: "e", seq: -1 }],
    ["a seq of 1.5", { epoch: "e", seq: 1.5 }],
    ['a seq of "3"', { epoch: "e", seq: "3" }],
    ["an epoch of 500 characters", { epoch: "e".repeat(500), seq: 1 }],
  ])("a cursor with %s gets invalid_params, and the connection stays open", (_, cursor) => {
    const client = subscribed();
    client.request(1, "directory.subscribe", { cursor });
    expect(client.sent.at(-1)).toMatchObject({
      type: "reply",
      id: 1,
      error: {
        code: "invalid_params",
        message: expect.stringContaining("params.cursor") as string,
      },
    });
    expect(client.directory.subscribers).toBe(0);
    client.connection.receive(ping(2));
    expect(client.sent.at(-1)).toEqual({ type: "reply", id: 2, result: {} });
    expect(client.connection.state).toBe("open");
  });

  test("a subscribe with invalid params keeps the earlier subscription", () => {
    const client = subscribed();
    const { directory, sent } = client;
    client.request(1, "directory.subscribe");
    client.request(2, "directory.subscribe", { cursor: { epoch: directory.epoch, seq: -1 } });
    expect(sent.at(-1)).toMatchObject({ id: 2, error: { code: "invalid_params" } });
    expect(client.connection.subscriptions).toEqual(["directory"]);
    directory.put(machine("m1", "renamed"));
    expect(sent.at(-1)).toMatchObject({
      type: "event",
      name: "directory.changed",
      data: { previous: 1, seq: 2, entities: [{ data: { name: "renamed" } }] },
    });
    expect(events(sent)).toHaveLength(1);
  });

  test("a subscription ends when its connection ends", () => {
    const client = subscribed();
    client.request(1, "directory.subscribe");
    expect(client.directory.subscribers).toBe(1);
    expect(client.connection.subscriptions).toEqual(["directory"]);
    client.connection.closed();
    expect(client.directory.subscribers).toBe(0);
    expect(client.connection.subscriptions).toEqual([]);
  });
});

describe("size", () => {
  test("a reply over the frame limit gets too_large and one log line, and the connection keeps serving", () => {
    const directory = new Directory();
    const name = "🐋".repeat(255);
    for (let index = 0; index < 16_000; index++) directory.put(machine(`m${index}`, name));
    const probe = directory.subscribe(undefined, () => {});
    probe.unsubscribe();
    expect(Buffer.byteLength(JSON.stringify(probe.result))).toBeGreaterThan(maxFrameLength);
    const client = setupConnection({ directory });
    client.hello();
    client.request(1, "directory.subscribe");
    expect(client.sent.at(-1)).toEqual({
      type: "reply",
      id: 1,
      error: {
        code: "too_large",
        message: "The reply to directory.subscribe does not fit in one frame",
      },
    });
    expect(client.logs).toEqual([
      `The reply to directory.subscribe does not fit in one frame of ${maxFrameLength} bytes, so the server sent too_large`,
    ]);
    expect(directory.subscribers).toBe(0);
    expect(client.connection.subscriptions).toEqual([]);
    directory.put(machine("m0", "renamed"));
    expect(events(client.sent)).toEqual([]);
    client.connection.receive(ping(2));
    expect(client.sent.at(-1)).toEqual({ type: "reply", id: 2, result: {} });
    client.request(3, "directory.subscribe", {
      cursor: { epoch: directory.epoch, seq: directory.seq - 1 },
    });
    expect(client.sent.at(-1)).toMatchObject({
      type: "reply",
      id: 3,
      result: { reset: false, entities: [{ id: "m0" }] },
    });
  });
});

describe("a client that does not read", () => {
  test("once its unsent output passes 32 MiB it is cut at once, without a bye, with one log line", () => {
    let unsent = 0;
    const client = setupConnection({ unsentBytes: () => unsent });
    client.directory.put(machine("m1", "a"));
    client.hello();
    client.request(1, "directory.subscribe");
    unsent = maxHeldOutputBytes;
    client.directory.put(machine("m1", "b"));
    expect(client.connection.state).toBe("open");
    unsent = maxHeldOutputBytes + 1;
    client.directory.put(machine("m1", "c"));
    expect(client.connection.state).toBe("closed");
    expect(client.destroys()).toBe(1);
    expect(client.closes()).toBe(0);
    expect(client.sent.some((message) => message.type === "bye")).toBe(false);
    expect(client.logs).toEqual([
      'Closed a connection: its unsent output of 33554433 bytes passed 32 MiB; the client is "test-client" version "1.0.0" on protocol 1',
    ]);
    expect(client.directory.subscribers).toBe(0);
    const count = client.sent.length;
    client.directory.put(machine("m1", "d"));
    expect(client.sent).toHaveLength(count);
  });

  test("32 MiB is above the largest frame", () => {
    expect(maxHeldOutputBytes).toBe(32 * 1024 * 1024);
    expect(maxHeldOutputBytes).toBeGreaterThan(maxFrameLength + 4);
  });
});
