import type { Notification } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createServerSource, subscribeRetryMs } from "../sessions/server-source";
import { connectedState, fakeServer, result, sessionEntity, type FakeServer } from "../test/server";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const settle = () => vi.advanceTimersByTimeAsync(0);
const item = (id: string, at = 1, session = "s"): Notification => ({
  session,
  id,
  at,
  cause: "failed",
  request: null,
});
const sent = (fake: FakeServer, notification: Notification, connection = 1, epoch = "e") =>
  fake.emit({
    kind: "event",
    connection,
    name: "notifications.sent",
    data: { notification, epoch },
  });
function list(fake: FakeServer, notifications: Notification[] = [], connection = 1, epoch = "e") {
  fake.replyTo("notifications.subscribe", result({ epoch, notifications }, connection));
}
async function directory(fake: FakeServer, connection = 1, epoch = "e") {
  fake.subscribed(connection, {
    reset: true,
    epoch,
    seq: 1,
    entities: [sessionEntity("s", 1), sessionEntity("t", 1)],
  });
  await settle();
}
async function start() {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  const receive = vi.fn();
  source.subscribeNotifications(receive);
  await settle();
  return { fake, source, receive };
}

test("both subscriptions hold events, applying pending directory changes before the snapshot and batch", async () => {
  const { fake, receive, source } = await start();
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  fake.changed(1, "e", 1, 2, [sessionEntity("new", 2)]);
  sent(fake, item("during", 2, "new"));
  await directory(fake);
  expect(source.cursor).toEqual({ epoch: "e", seq: 2 });
  expect(fake.requests.find((r) => r.method === "notifications.subscribe")?.params).toEqual({});
  list(fake, [item("snapshot")]);
  sent(fake, item("handoff", 3));
  sent(fake, item("wrong"), 2);
  sent(fake, item("stale"), 1, "other");
  expect(receive).not.toHaveBeenCalled();
  await settle();
  expect(receive.mock.calls).toEqual([
    [item("snapshot"), true],
    [item("during", 2, "new"), false],
    [item("handoff", 3), false],
  ]);
  sent(fake, item("wrong"), 1, "other");
  sent(fake, item("handoff", 3));
  expect(receive).toHaveBeenCalledTimes(3);
});

test("the 101st held event displaces only the oldest", async () => {
  const { fake, receive } = await start();
  for (let i = 0; i < 101; i++) sent(fake, item(String(i), i));
  await directory(fake);
  list(fake);
  await settle();
  expect(receive).toHaveBeenCalledTimes(100);
  expect(receive).toHaveBeenNthCalledWith(1, item("1", 1), false);
  expect(receive).toHaveBeenLastCalledWith(item("100", 100), false);
});

test("overlap on a repeated subscription keeps both sets of ids and never replaces a newer snapshot with an old event", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  list(fake);
  await settle();
  sent(fake, item("before", 1));
  for (let i = 0; i < 101; i++) sent(fake, item("t" + i, i, "t"));
  receive.mockClear();
  fake.changed(1, "e", 5, 6);
  sent(fake, item("before", 1));
  sent(fake, item("clock-skew", 10, "t"));
  await directory(fake);
  sent(fake, item("stale", 2));
  sent(fake, item("latest", 2));
  sent(fake, item("other", 4, "t"));
  list(fake, [item("latest", 2), item("newer", 5, "t")]);
  sent(fake, item("after", 3));
  sent(fake, item("latest", 2));
  await settle();
  expect(receive.mock.calls).toEqual([
    [item("latest", 2), false],
    [item("newer", 5, "t"), false],
    [item("after", 3), false],
  ]);
});

test("reconnect retains each session's last id and starts a first list on a new epoch", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  list(fake, [item("early")]);
  await settle();
  for (let i = 0; i < 101; i++) sent(fake, item("t" + i, i, "t"));
  receive.mockClear();
  fake.setState({ state: "connecting", machine: "local", socket: "" });
  fake.setState(connectedState(2));
  await directory(fake, 2);
  list(fake, [item("early"), item("missed", 300, "t")], 2);
  await settle();
  sent(fake, item("missed", 300, "t"), 2);
  expect(receive.mock.calls).toEqual([[item("missed", 300, "t"), false]]);
  fake.setState(connectedState(3));
  await directory(fake, 3, "fresh");
  list(fake, [item("early")], 3, "fresh");
  await settle();
  expect(receive).toHaveBeenLastCalledWith(item("early"), true);
});

test("a delayed reply after a switch, a disconnect, a superseding subscription or close is discarded", async () => {
  const { fake, source, receive } = await start();
  await directory(fake);
  sent(fake, item("held"));
  fake.setState(connectedState(2, "0.0.0", [], "0123456789ab"));
  await directory(fake, 2);
  list(fake, [item("old")]);
  list(fake, [item("new")], 2);
  await settle();
  fake.changed(2, "e", 3, 4);
  await directory(fake, 2);
  fake.changed(2, "e", 3, 4);
  list(fake, [item("superseded")], 2);
  await directory(fake, 2);
  fake.setState({ state: "connecting", machine: "0123456789ab", socket: "" });
  list(fake, [item("late")], 2);
  fake.setState(connectedState(3, "0.0.0", [], "0123456789ab"));
  await directory(fake, 3);
  source.close();
  list(fake, [item("closed")], 3);
  await settle();
  expect(receive.mock.calls).toEqual([[item("new"), true]]);
});

test("temporary failures retry independently, ignoring a different epoch and connection", async () => {
  const { fake, source, receive } = await start();
  await directory(fake);
  fake.replyTo("notifications.subscribe", { outcome: "failure", reason: "timeout" });
  fake.changed(1, "e", 1, 2);
  expect(source.cursor?.seq).toBe(2);
  await vi.advanceTimersByTimeAsync(subscribeRetryMs);
  list(fake, [item("wrong")], 1, "old");
  await vi.advanceTimersByTimeAsync(subscribeRetryMs);
  list(fake, [item("wrong")], 2);
  await vi.advanceTimersByTimeAsync(subscribeRetryMs);
  list(fake, [item("right")]);
  await settle();
  expect(receive.mock.calls).toEqual([[item("right"), true]]);
});

test("unknown_method drops the batch and logs once without server text or further calls on that connection", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { fake, receive } = await start();
  await directory(fake);
  sent(fake, item("held"));
  fake.replyTo("notifications.subscribe", {
    outcome: "error",
    code: "unknown_method",
    message: "private",
  });
  await vi.advanceTimersByTimeAsync(subscribeRetryMs);
  fake.changed(1, "e", 4, 5);
  await directory(fake);
  sent(fake, item("live"));
  expect(receive).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledExactlyOnceWith("The server does not support notifications.");
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  fake.setState(connectedState(2));
  await directory(fake, 2);
  list(fake, [item("supported")], 2);
  await settle();
  expect(receive.mock.calls).toEqual([[item("supported"), true]]);
});

test("a duplicate retained from before the snapshot cannot displace a new id in the same batch", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  list(fake, [item("held")]);
  await settle();
  for (let i = 0; i < 101; i++) sent(fake, item("other" + i, i, "t"));
  receive.mockClear();
  fake.changed(1, "e", 4, 5);
  await directory(fake);
  list(fake, [item("later")]);
  sent(fake, item("held"));
  sent(fake, item("next"));
  await settle();
  expect(receive.mock.calls).toEqual([
    [item("later"), false],
    [item("next"), false],
  ]);
});

test("the last 100 handled ids include older deliveries for the same session", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  list(fake);
  await settle();
  for (let i = 0; i < 100; i++) sent(fake, item(String(i)));
  sent(fake, item("0"));
  expect(receive).toHaveBeenCalledTimes(100);
  sent(fake, item("100"));
  sent(fake, item("1"));
  expect(receive).toHaveBeenCalledTimes(101);
  sent(fake, item("0"));
  expect(receive).toHaveBeenCalledTimes(102);
});

test("a missing session is never delivered, from a reply, a held event or live", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  list(fake, [item("first", 1, "missing")]);
  sent(fake, item("held", 2, "missing"));
  await settle();
  sent(fake, item("live", 3, "missing"));
  expect(receive).not.toHaveBeenCalled();
});

test("starting over on another machine forgets the first list and handled ids even in the same epoch", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  list(fake, [item("same")]);
  await settle();
  fake.setState(connectedState(2, "0.0.0", [], "0123456789ab"));
  await directory(fake, 2);
  list(fake, [item("same"), item("different", 2, "t")], 2);
  await settle();
  expect(receive.mock.calls).toEqual([
    [item("same"), true],
    [item("same"), true],
    [item("different", 2, "t"), true],
  ]);
});

test("a new connection cancels an old retry even when the directory is already ready", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  fake.replyTo("notifications.subscribe", { outcome: "failure", reason: "timeout" });
  await settle();
  expect(vi.getTimerCount()).toBe(1);
  fake.setState(connectedState(2));
  await directory(fake, 2);
  list(fake, [], 2);
  await vi.advanceTimersByTimeAsync(subscribeRetryMs);
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  sent(fake, item("live"), 2);
  expect(receive).toHaveBeenCalledExactlyOnceWith(item("live"), false);
});

test("a superseding directory call discards the held batch on the same connection", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  sent(fake, item("obsolete"));
  fake.changed(1, "e", 3, 4);
  await directory(fake);
  sent(fake, item("current"));
  list(fake);
  list(fake);
  await settle();
  expect(receive.mock.calls).toEqual([[item("current"), false]]);
});

test("an automation's notification needs no session, and its standing one is not repeated", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  const automation: Notification = {
    id: "auto",
    schedule: "a".repeat(22),
    cause: "automation-failed",
    request: null,
    at: 1,
  };
  list(fake, [automation]);
  await settle();
  sent(fake, automation);
  sent(fake, { ...automation, id: "next", at: 2 });
  expect(receive.mock.calls.map(([notification]) => (notification as Notification).id)).toEqual([
    "auto",
    "next",
  ]);
});

test("each notice about guests is passed on, with no session of its own", async () => {
  const { fake, receive } = await start();
  await directory(fake);
  const guest = (id: string, about: string): Notification => ({
    id,
    guest: about,
    cause: "guest-link",
    title: "A guest link was made for Kim",
    request: null,
    at: 1,
  });
  list(fake, [guest("one", "a"), guest("two", "b")]);
  await settle();
  sent(fake, guest("two", "b"));
  sent(fake, guest("three", "c"));
  expect(receive.mock.calls.map(([notification]) => (notification as Notification).id)).toEqual([
    "one",
    "two",
    "three",
  ]);
});
