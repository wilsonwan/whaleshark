import { act, screen } from "@testing-library/react";
import type { Entity, Notification } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { currentView, getHistory, resetHistory, showView } from "../history/history";
import { getLayout, toggleDrawer, toggleSidebar } from "../layout/layout";
import { createMachinesStore } from "../machines/store";
import { createServerSource } from "../sessions/server-source";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import {
  agent,
  connectedState,
  fakeServer,
  machine,
  onLocal,
  result,
  sessionEntity,
  type FakeServer,
} from "../test/server";
import type { DesktopNotifications } from "./desktop";
import { watchNotifications } from "./watch";

const project: Entity = {
  kind: "project",
  id: "p1",
  seq: 1,
  data: { name: "Project", path: "/code" },
};
const id = "same/id";
const key = "local/" + id;
const remoteKey = forgeId + "/" + id;
const approval = { id: "r", kind: "approval" };
const needs = { state: "needs-you", unread: true, request: { ...approval, at: 1, seq: 1 } };
const done = { state: "done", unread: true };
const question = { ...needs, request: { ...needs.request, kind: "question" } };
const waiting: Notification = {
  id: "wait",
  session: id,
  cause: "needs-you",
  request: approval,
  at: 1,
};
const finished: Notification = { ...waiting, id: "end", cause: "finished", request: null };
const failed = { ...finished, id: "error", cause: "failed" };
const remote = sshSummary(forgeId, "Remote");
const local = localSummary();

function bridge(initial = false, supported = true) {
  const part = {
    supported: vi.fn(async () => supported),
    focused: vi.fn(async () => initial),
    show: vi.fn(),
    close: vi.fn(),
    setBadge: vi.fn(async (_count: number) => false),
    onFocusChange: vi.fn((_listener: (value: boolean) => void) => vi.fn()),
    onClick: vi.fn((_listener: (key: string) => void) => vi.fn()),
  } satisfies DesktopNotifications;
  return {
    part,
    focus: (value: boolean) => part.onFocusChange.mock.calls[0]![0](value),
    click: (key: string) => part.onClick.mock.calls[0]![0](key),
  };
}

function server(machineId = "local") {
  const fake = fakeServer(connectedState(1, "0.0.0", [], machineId));
  const source = createServerSource(fake.server);
  return { fake, source };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
async function directory(fake: FakeServer, entities: Entity[], connection = 1, epoch = "e") {
  fake.subscribed(connection, {
    epoch,
    seq: 1,
    reset: true,
    entities: [machine("directory name", 1), project, ...entities],
  });
  await settle();
}
async function snapshot(
  fake: FakeServer,
  notifications: Notification[] = [],
  connection = 1,
  epoch = "e",
) {
  fake.replyTo("notifications.subscribe", result({ epoch, notifications }, connection));
  await settle();
}
function send(fake: FakeServer, notification: Notification, connection = 1) {
  fake.emit({
    kind: "event",
    name: "notifications.sent",
    connection,
    data: { epoch: "e", notification },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  resetHistory();
});
afterEach(() => {
  vi.useRealTimers();
});

async function page() {
  const { part, focus, click } = bridge();
  const { fake, source } = server();
  const machines = fakeMachines([local, remote]);
  const view = renderApp({
    desktop: {
      ...readDesktop({ notifications: part }),
      server: fake.server,
      machines: machines.part,
    },
    source,
  });
  await act(async () => {
    await settle();
    fake.replyTo("agents.list", result({ agents: [agent("fake", "Fake agent")] }));
    await directory(fake, [sessionEntity(id, 1, question)]);
    await snapshot(fake);
  });
  return { part, focus, click, fake, source, machines, view };
}

test("a click opens the matching session, with a single read and no answer or machine change", async () => {
  const { part, click, fake, machines, view } = await page();
  expect(part.setBadge).toHaveBeenLastCalledWith(1);
  send(fake, { ...waiting, request: { ...approval, kind: "question" } });
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key,
    title: "Title same/id",
    body: "Needs you: Question · This computer · Project",
    silent: false,
    urgency: "normal",
  });
  act(() => click(key));
  expect(currentView(getHistory())).toEqual({ kind: "session", id });
  expect(document.querySelector('[data-view="session"]')).toBeTruthy();
  expect(
    fake.requests.filter((r) => r.method === "sessions.markRead").map((r) => r.params),
  ).toEqual([{ session: id }]);
  expect(fake.waiting()).not.toContain("sessions.answer");
  expect(machines.mocks.choose).not.toHaveBeenCalled();
  act(() => fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, { ...question, unread: false })]));
  expect(part.setBadge).toHaveBeenLastCalledWith(0);
  view.unmount();
  expect(part.onClick.mock.results[0]!.value).toHaveBeenCalledOnce();
  expect(part.onFocusChange.mock.results[0]!.value).toHaveBeenCalledOnce();
});

test("a click racing removal reveals the list and reports that the session is gone", async () => {
  const { fake, click, part } = await page();
  send(fake, waiting);
  await act(async () => {
    toggleDrawer("snoozed");
    toggleSidebar();
    fake.setState(connectedState(2));
    await directory(fake, [], 2);
  });
  expect(part.close).toHaveBeenCalledWith(key);
  act(() => click(key));
  expect(getLayout().state).toMatchObject({ sidebar: true, drawer: null });
  expect(screen.getByText("This session no longer exists.")).toBeTruthy();
  expect(fake.waiting()).not.toContain("sessions.markRead");
});

test("native focus in a child view closes the open session's notification and suppresses duplicates across a reconnect", async () => {
  const { fake, focus, part } = await page();
  act(() => showView({ kind: "session", id }));
  send(fake, waiting);
  expect(part.show).toHaveBeenCalledOnce();
  focus(true);
  expect(part.close).toHaveBeenCalledWith(key);
  const second = { ...waiting, id: "second" };
  send(fake, second);
  focus(false);
  await act(async () => {
    fake.setState(connectedState(2));
    await directory(fake, [sessionEntity(id, 1, needs)], 2);
    await snapshot(fake, [second], 2);
  });
  expect(part.show).toHaveBeenCalledOnce();
  send(fake, { ...waiting, id: "third" }, 2);
  expect(part.show).toHaveBeenCalledTimes(2);
});

function follow(focused = false, supported = true) {
  const { part, focus, click } = bridge(focused, supported);
  const { fake, source } = server();
  const machines = fakeMachines([local, remote]);
  const store = createMachinesStore(machines.part);
  const end = store.start();
  const stop = watchNotifications(part, [source], store, () => undefined, vi.fn());
  return {
    fake,
    source,
    part,
    focus,
    click,
    machines,
    close: () => {
      stop();
      end();
      source.close();
    },
  };
}

test.each([true, false])(
  "first lists with focus %s, missed finishes and restarts",
  async (focused) => {
    const { fake, part, focus, close } = follow(focused);
    const entities = [
      sessionEntity(id, 1, needs),
      sessionEntity("q", 1, question),
      sessionEntity("done", 1, done),
    ];
    const list = [
      waiting,
      { ...waiting, id: "q", session: "q", request: question.request },
      { ...finished, session: "done" },
    ];
    await settle();
    await directory(fake, entities);
    await snapshot(fake, list);
    expect(part.show).toHaveBeenCalledTimes(focused ? 0 : 2);
    for (const [value] of part.show.mock.calls) expect(value.silent).toBe(true);
    focus(false);
    part.show.mockClear();
    fake.setState(connectedState(2));
    await directory(fake, entities, 2);
    await snapshot(fake, [waiting, list[1]!, { ...finished, id: "missed", session: "done" }], 2);
    expect(part.show).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "local/done", silent: true, urgency: "low" }),
    );
    fake.setState(connectedState(3));
    await directory(fake, entities, 3, "new");
    await snapshot(fake, list, 3, "new");
    expect(part.show).toHaveBeenCalledTimes(3);
    expect(part.close).not.toHaveBeenCalled();
    close();
  },
);

test.each([
  ["read", { ...needs, unread: false }],
  ["archived", { ...needs, archivedAt: 1 }],
  ["answered", done],
  ["replaced", { ...needs, request: { ...needs.request, id: "replacement" } }],
] as const)("closes a request when %s and rejects a delayed delivery", async (_what, change) => {
  const { fake, part, close } = follow();
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  await snapshot(fake);
  send(fake, waiting);
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, change)]);
  expect(part.close).toHaveBeenCalledExactlyOnceWith(key);
  send(fake, { ...waiting, id: "late" });
  expect(part.show).toHaveBeenCalledOnce();
  close();
});

test("directory states alone never notify, and a snooze or an outage alone never closes", async () => {
  const { fake, part, close } = follow();
  await settle();
  await directory(fake, [sessionEntity(id, 1)]);
  await snapshot(fake);
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, done)]);
  fake.changed(1, "e", 2, 3, [sessionEntity(id, 3, { ...done, state: "error" })]);
  fake.changed(1, "e", 3, 4, [sessionEntity(id, 4, needs)]);
  expect(part.show).not.toHaveBeenCalled();
  send(fake, waiting);
  fake.changed(1, "e", 4, 5, [sessionEntity(id, 5, { ...needs, snoozedUntil: Date.now() + 100 })]);
  expect(part.setBadge).toHaveBeenLastCalledWith(0);
  fake.setState({ state: "connecting", ...onLocal });
  await vi.advanceTimersByTimeAsync(100);
  expect(part.setBadge).toHaveBeenLastCalledWith(1);
  expect(part.close).not.toHaveBeenCalled();
  close();
  expect(part.close).toHaveBeenCalledExactlyOnceWith(key);
});

test("an unsupported notification service leaves badge counts independent, capped and cleared", async () => {
  const { fake, part, close } = follow(false, false);
  await settle();
  await directory(
    fake,
    Array.from({ length: 10001 }, (_, i) => sessionEntity(String(i), 1, needs)),
  );
  expect(part.setBadge).toHaveBeenLastCalledWith(9999);
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  send(fake, { ...waiting, session: "1" });
  expect(part.show).not.toHaveBeenCalled();
  fake.setState(connectedState(2));
  await directory(
    fake,
    [
      sessionEntity("x", 1, { ...needs, archivedAt: 1 }),
      sessionEntity(id, 1, { ...needs, unread: false }),
    ],
    2,
  );
  expect(part.setBadge).toHaveBeenLastCalledWith(0);
  close();
});

test.each(["disconnect", "remove"])(
  "two sources keep matching ids separate through %s",
  async (action) => {
    const a = server();
    const b = server(forgeId);
    const { part, click, focus } = bridge();
    const machines = fakeMachines([local, remote]);
    const store = createMachinesStore(machines.part);
    const end = store.start();
    const stop = watchNotifications(part, [a.source, b.source], store, () => key, vi.fn());
    await settle();
    await directory(a.fake, [sessionEntity(id, 1, needs)]);
    await snapshot(a.fake, [waiting]);
    await directory(b.fake, [sessionEntity(id, 1, needs)]);
    await snapshot(b.fake, [waiting]);
    expect(part.setBadge).toHaveBeenLastCalledWith(2);
    expect(part.show.mock.calls.map(([n]) => [n.key, n.silent])).toEqual([
      [key, true],
      [remoteKey, true],
    ]);
    focus(true);
    send(a.fake, failed);
    send(b.fake, failed);
    expect(part.show).toHaveBeenCalledTimes(3);
    expect(part.show).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: remoteKey, silent: false }),
    );
    click(remoteKey);
    expect(b.fake.waiting()).toContain("sessions.markRead");
    expect(a.fake.waiting()).not.toContain("sessions.markRead");
    focus(false);
    send(a.fake, { ...waiting, id: "again" });
    send(b.fake, { ...waiting, id: "again" });
    part.close.mockClear();
    machines.set(action === "disconnect" ? [local, { ...remote, active: false }] : [local]);
    expect(part.close).toHaveBeenCalledExactlyOnceWith(remoteKey);
    expect(part.setBadge).toHaveBeenLastCalledWith(1);
    send(b.fake, { ...waiting, id: "retired" });
    expect(part.show).toHaveBeenCalledTimes(5);
    stop();
    end();
  },
);

test("a switch closes the old machine, ignores its late click and starts fresh on the new one", async () => {
  const { fake, part, click, close } = follow();
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  await snapshot(fake, [waiting]);
  fake.setState(connectedState(2, "0.0.0", [], forgeId));
  expect(part.close).toHaveBeenCalledExactlyOnceWith(key);
  await directory(fake, [sessionEntity(id, 1, needs)], 2);
  await snapshot(fake, [waiting], 2);
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ key: remoteKey, silent: true }),
  );
  click(key);
  expect(fake.waiting()).not.toContain("sessions.markRead");
  click(remoteKey);
  expect(fake.waiting()).toContain("sessions.markRead");
  close();
});

test("a newer native focus event wins over the initial focus read", async () => {
  const { fake, source } = server();
  const { part, focus } = bridge();
  const stop = watchNotifications(part, [source], null, () => undefined, vi.fn());
  focus(true);
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  await snapshot(fake, [waiting]);
  expect(part.show).not.toHaveBeenCalled();
  send(fake, failed);
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ body: "Failed · directory name · Project" }),
  );
  stop();
});

test("explicit disconnect discards a pending batch, inactive events and previous first-list state", async () => {
  const { fake, part, machines, close } = follow();
  fake.setState(connectedState(2, "0.0.0", [], forgeId));
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)], 2);
  await snapshot(fake, [waiting], 2);
  fake.changed(2, "e", 3, 4);
  await directory(fake, [sessionEntity(id, 1, needs)], 2);
  send(fake, failed, 2);
  machines.set([local, { ...remote, active: false }]);
  await snapshot(fake, [{ ...waiting, id: "late" }], 2);
  send(fake, finished, 2);
  machines.set([local, remote]);
  await snapshot(fake, [waiting], 2);
  expect(part.show.mock.calls.map(([n]) => [n.key, n.silent])).toEqual([
    [remoteKey, true],
    [remoteKey, true],
  ]);
  close();
});

test("a missing or throwing desktop part cannot break the page or expose error text", async () => {
  const { part } = bridge();
  expect(readDesktop({ notifications: { ...part, close: null } }).notifications).toBeUndefined();
  const fail = () => {
    throw new Error("native error");
  };
  const desktop = readDesktop({
    notifications: {
      ...part,
      show: fail,
      close: fail,
      onClick: fail,
      onFocusChange: fail,
      supported: fail,
      setBadge: fail,
      focused: fail,
    },
  }).notifications!;
  expect(await desktop.supported()).toBe(false);
  expect(await desktop.focused()).toBe(false);
  expect(await desktop.setBadge(1)).toBe(false);
  desktop.show({ key, title: "Title", body: "Body", urgency: "normal", silent: false });
  desktop.close(key);
  desktop.onClick(vi.fn())();
  desktop.onFocusChange(vi.fn())();
});

test("teardown before the support answer starts no subscription and clears a long snooze timer", async () => {
  const { part } = bridge();
  const { fake, source } = server();
  await settle();
  await directory(fake, [sessionEntity(id, 1, { ...needs, snoozedUntil: Date.now() + 2 ** 31 })]);
  const stop = watchNotifications(part, [source], null, () => undefined, vi.fn());
  expect(part.setBadge).toHaveBeenCalledExactlyOnceWith(0);
  stop();
  await settle();
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  expect(vi.getTimerCount()).toBe(0);
});
