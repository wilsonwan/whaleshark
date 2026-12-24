import {
  sessionStates,
  type Notification,
  type SessionEntity,
  type SessionState,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { observeNotifications } from "./notifications.ts";

const request = { id: "r", kind: "secret", at: 10, seq: 5 };
type Data = SessionEntity["data"];

function session(state: SessionState, changes: Partial<Data> = {}, id = "one") {
  return {
    kind: "session" as const,
    id,
    data: {
      agent: "fake",
      project: "project",
      title: "",
      created: 1,
      lastActivity: 1,
      state,
      unread: true,
      request: state === "needs-you" ? request : null,
      ...changes,
    },
  };
}

function setup(send?: (notification: Notification) => void) {
  const directory = new Directory("epoch");
  const clock = new TestClock();
  const sent: Notification[] = [];
  const logs: string[] = [];
  const observed = observeNotifications(
    directory,
    clock,
    {
      send(notification) {
        send?.(notification);
        sent.push(notification);
      },
    },
    (line) => logs.push(line),
  );
  const snapshot = (automations = false) =>
    observed.snapshot(({ schedule }) => automations || schedule === undefined);
  return { directory, clock, sent, logs, snapshot, put: directory.put.bind(directory) };
}

test("loading sessions in every state gives nothing", () => {
  const { put, sent, snapshot, logs } = setup();
  for (const state of sessionStates) put(session(state, {}, state));

  expect(sent).toEqual([]);
  expect(snapshot().notifications).toEqual([]);
  expect(logs).toEqual([]);
});

test("each cause carries just its ids, kind and the session clock time", () => {
  const { put, sent, clock, logs, snapshot } = setup();
  const marked = {
    title: "private title",
    hold: { reason: "private hold", until: 500 },
    request: {
      ...request,
      command: "private command",
      reason: "private reason",
      label: "private label",
      value: "private value",
    },
    text: "private message",
  };
  put({ kind: "project", id: "project", data: { name: "private name", path: "/private/path" } });
  put(session("working"));
  const at = clock.now();
  put(session("needs-you", marked));
  for (const change of [
    { title: "changed" },
    { pinnedAt: 1 },
    { context: { used: 1, limit: 2 } },
    { queue: { count: 1, version: 1 } },
    { unread: true },
  ]) {
    put(session("needs-you", change));
  }
  expect(snapshot().notifications).toEqual(sent);
  clock.advance(1);
  put(session("done", marked));
  put(session("working"));
  clock.advance(1);
  put(session("error", marked));
  const id = expect.stringMatching(
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
  );
  expect(sent).toStrictEqual([
    { id, session: "one", cause: "needs-you", request: { id: "r", kind: "secret" }, at },
    { id, session: "one", cause: "finished", request: null, at: at + 1 },
    { id, session: "one", cause: "failed", request: null, at: at + 2 },
  ]);
  expect(new Set(sent.map((n) => n.id)).size).toBe(3);
  expect(logs).toEqual(
    sent.map(
      (n) =>
        `Made notification ${n.id} for session "one", cause ${n.cause}, request ${n.request ? '"secret"' : "none"}`,
    ),
  );
  expect(snapshot()).toStrictEqual({ epoch: "epoch", notifications: [sent[2]] });
});

test.each([
  ["read", { unread: false }],
  ["archived", { archivedAt: 0 }],
  ["snoozed", { snoozedUntil: 501 }],
] as const)("%s ends a notification permanently", (_, change) => {
  const { put, snapshot, sent, clock } = setup();
  clock.time = 500;
  put(session("working"));
  put(session("done"));
  expect(snapshot().notifications).toHaveLength(1);
  put(session("done", change));
  expect(snapshot().notifications).toEqual([]);
  put(session("done"));
  expect(snapshot().notifications).toEqual([]);
  expect(sent).toHaveLength(1);
});

test.each(["working", "stopped"] as const)(
  "the open request ends when the session goes back to %s",
  (state) => {
    const { put, snapshot, sent } = setup();
    put(session("working"));
    put(session("needs-you"));
    put(session("needs-you", { title: "new" }));
    expect(snapshot().notifications).toHaveLength(1);
    put(session(state));
    expect(snapshot().notifications).toEqual([]);
    expect(sent).toHaveLength(1);
  },
);

test("a new oldest request replaces the first, even when another session finished in between", () => {
  const { put, snapshot, sent } = setup();
  put(session("working"));
  put(session("needs-you"));
  put(session("working", {}, "other"));
  put(session("done", {}, "other"));
  put(session("needs-you", { request: { ...request, id: "next" } }));
  expect(sent.map((n) => n.request?.id)).toEqual(["r", undefined, "next"]);
  expect(snapshot().notifications).toEqual(sent.slice(1));
});

test("a later outcome moves the session to the end even when the clock has not advanced", () => {
  const { put, snapshot, sent } = setup();
  for (const id of ["a", "b", "a"]) {
    put(session("working", {}, id));
    put(session("done", {}, id));
  }
  expect(sent).toHaveLength(3);
  expect(snapshot().notifications).toEqual([sent[1], sent[2]]);
});

test("logs quote and bound the session id and kind even when a sender throws", () => {
  const { put, logs, snapshot } = setup(() => {
    throw new Error("private");
  });
  const id = "\n".repeat(200) + "private";
  const kind = "\n".repeat(64) + "private";
  put(session("working", {}, id));
  put(session("needs-you", { request: { ...request, kind } }, id));
  expect(logs).toEqual([
    `Could not send notification ${snapshot().notifications[0]?.id} for session "${"\\u000a".repeat(200)}"..., cause needs-you, request "${"\\u000a".repeat(64)}"...`,
  ]);
});

test("a snoozed turn wakes for a follow-up, and a finish stands through work and a later hold", () => {
  const { put, clock, snapshot, sent } = setup();
  const snoozedUntil = clock.now() + 1;
  put(session("working", { snoozedUntil }));
  put(session("done"));
  expect(sent).toEqual([]);
  put(session("working"));
  put(session("done"));
  put(
    session("working", {
      hold: { reason: "test", until: snoozedUntil },
      snoozedUntil: clock.now(),
    }),
  );
  expect(snapshot().notifications).toEqual([sent[0]]);
  put(session("done"));
  expect(sent.map((n) => n.cause)).toEqual(["finished", "finished"]);
  expect(snapshot().notifications).toEqual([sent[1]]);
});

test("all 101 are sent and only the oldest is dropped from the next snapshot", () => {
  const { put, snapshot, sent } = setup();
  for (let i = 0; i < 101; i++) {
    put(session("working", {}, String(i)));
    put(session("done", {}, String(i)));
    if (i === 99) expect(snapshot().notifications).toHaveLength(100);
  }
  expect(sent).toHaveLength(101);
  expect(snapshot().notifications).toEqual(sent.slice(1));
});

test("every directory subscriber sees the change before the sender, even when it throws", () => {
  const order: string[] = [];
  const { directory, put, logs, snapshot, sent } = setup((n) => {
    order.push(n.cause);
    if (n.cause === "needs-you") throw new Error("private");
  });
  put(session("working"));
  for (const name of ["a", "b"]) directory.subscribe(undefined, () => order.push(name));
  expect(put(session("needs-you"))).toMatchObject({ seq: 2 });
  const [first] = snapshot().notifications;
  expect(first?.cause).toBe("needs-you");
  expect(logs).toEqual([
    `Could not send notification ${first?.id} for session "one", cause needs-you, request "secret"`,
  ]);
  put(session("done"));
  expect(sent.map((n) => n.cause)).toEqual(["finished"]);
  expect(order).toEqual(["a", "b", "needs-you", "a", "b", "finished"]);
});

test("a throwing observer loses only that change and the next sees the entity it replaced", () => {
  const { directory, put, clock, sent, logs } = setup();
  const seen: number[] = [];
  for (let i = 0; i < 2; i++) directory.subscribe(undefined, (event) => seen.push(event.seq));
  put(session("working"));
  const now = clock.now.bind(clock);
  clock.now = () => {
    throw new Error("private");
  };
  const changed = put(session("needs-you"));
  expect(changed).toStrictEqual({ ...session("needs-you"), seq: 2 });
  expect(directory.get("session", "one")).toBe(changed);
  expect(seen).toEqual([1, 1, 2, 2]);
  expect(logs).toEqual(['Could not observe the change to session "one"']);
  clock.now = now;
  put(session("needs-you"));
  put(session("error"));
  expect(sent.map((n) => n.cause)).toEqual(["failed"]);
});

test("the reply and the very next event on the wire share a boundary and contain no extra fields", () => {
  const { directory, hello, request: call, sent, connection } = setupConnection();
  hello();
  directory.put(session("working"));
  directory.put(session("done"));
  call(1, "notifications.subscribe");
  directory.put(session("needs-you"));
  const common = { session: "one", id: expect.any(String), at: expect.any(Number) };
  const epoch = directory.epoch;
  expect(sent.slice(1)).toStrictEqual([
    {
      type: "reply",
      id: 1,
      result: { epoch, notifications: [{ ...common, cause: "finished", request: null }] },
    },
    {
      type: "event",
      name: "notifications.sent",
      data: {
        epoch,
        notification: { ...common, cause: "needs-you", request: { id: "r", kind: "secret" } },
      },
    },
  ]);
  call(2, "notifications.subscribe");
  expect(sent.at(-1)).toStrictEqual({
    type: "reply",
    id: 2,
    result: {
      epoch,
      notifications: [{ ...common, cause: "needs-you", request: { id: "r", kind: "secret" } }],
    },
  });
  connection.stop(true);
  const count = sent.length;
  directory.put(session("error"));
  expect(sent).toHaveLength(count);
});

test("a failed connection cannot interrupt the next subscriber or remove the standing notification", () => {
  const directory = new Directory();
  const handlers = setupHandlers({ directory });
  let fail = false;
  const first = setupConnection({ handlers, failWrites: () => fail });
  const next = setupConnection({ handlers });
  for (const client of [first, next]) {
    client.hello();
    client.request(1, "notifications.subscribe");
  }
  fail = true;
  directory.put(session("working"));
  directory.put(session("done"));
  expect(first.closes()).toBe(1);
  const event = next.sent.at(-1);
  if (event?.type !== "event") throw new Error("Expected the notification");
  expect(event).toMatchObject({
    name: "notifications.sent",
    data: { notification: { cause: "finished" } },
  });
  directory.put({ kind: "machine", id: "one", data: { name: "machine name" } });
  next.request(2, "notifications.subscribe");
  expect(next.sent.at(-1)).toEqual({
    type: "reply",
    id: 2,
    result: { epoch: directory.epoch, notifications: [event.data.notification] },
  });
});

const scheduleId = "a".repeat(22);
function schedule(lastRun: { outcome: string; at: number } | null) {
  return {
    kind: "schedule" as const,
    id: scheduleId,
    data: { enabled: true, nextDueAt: null, updatedAt: 1, lastRun },
  } as Parameters<Directory["put"]>[0];
}

test("a failed automation run makes a notification about the automation, and its next run ends it", () => {
  const { put, sent, snapshot, logs } = setup();
  put(schedule({ outcome: "failed", at: 1 }));
  expect(sent).toEqual([]);
  put(schedule({ outcome: "starting", at: 2 }));
  put(schedule({ outcome: "failed", at: 2 }));
  expect(sent).toEqual([
    {
      id: expect.any(String),
      schedule: scheduleId,
      cause: "automation-failed",
      request: null,
      at: expect.any(Number),
    },
  ]);
  expect(snapshot(true).notifications).toEqual(sent);
  expect(snapshot(false).notifications).toEqual([]);
  expect(logs).toEqual([
    `Made notification ${sent[0]!.id} for schedule ${scheduleId}, cause automation-failed, request none`,
  ]);
  put(schedule({ outcome: "failed", at: 2 }));
  expect(sent).toHaveLength(1);
  put(schedule({ outcome: "starting", at: 3 }));
  expect(snapshot(true).notifications).toHaveLength(1);
  put(schedule({ outcome: "started", at: 3 }));
  expect(snapshot(true).notifications).toEqual([]);
});

test("removing an automation ends its notification", () => {
  const { put, snapshot } = setup();
  put(schedule(null));
  put(schedule({ outcome: "failed", at: 2 }));
  expect(snapshot(true).notifications).toHaveLength(1);
  put({ kind: "schedule", id: scheduleId, data: { removed: true } } as Parameters<
    Directory["put"]
  >[0]);
  expect(snapshot(true).notifications).toEqual([]);
});
