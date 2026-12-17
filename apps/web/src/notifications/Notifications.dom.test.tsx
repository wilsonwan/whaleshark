import { act, fireEvent, screen } from "@testing-library/react";
import type { Entity, Notification } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { sampleSetup } from "../agents/mock";
import { readDesktop } from "../desktop/desktop";
import { currentView, getHistory, resetHistory, showView } from "../history/history";
import { getLayout, toggleDrawer, toggleSidebar } from "../layout/layout";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { openSettings } from "../shell/overlays";
import { createServerSource } from "../sessions/server-source";
import { deferred } from "../test/agents";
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
import { notificationSettings } from "./settings";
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
    show: vi.fn<DesktopNotifications["show"]>(() => new Promise<void>(() => {})),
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

async function page(badgeSupported = false) {
  const { part, focus, click } = bridge();
  part.setBadge.mockResolvedValue(badgeSupported);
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

test("an unfocused first list is quiet, and missed finishes and restarts show again", async () => {
  const { fake, part, focus, close } = follow();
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
  expect(part.show).toHaveBeenCalledTimes(2);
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
});

test("closes a request when read, archived, answered or replaced and rejects a delayed delivery", async () => {
  const changes = [
    { ...needs, unread: false },
    { ...needs, archivedAt: 1 },
    done,
    { ...needs, request: { ...needs.request, id: "replacement" } },
  ];
  const ids = changes.map((_, n) => "s" + n);
  const { fake, part, close } = follow();
  await settle();
  await directory(
    fake,
    ids.map((session) => sessionEntity(session, 1, needs)),
  );
  await snapshot(fake);
  for (const [n, change] of changes.entries()) {
    const session = ids[n]!;
    send(fake, { ...waiting, id: "wait" + n, session });
    part.close.mockClear();
    fake.changed(1, "e", n + 1, n + 2, [sessionEntity(session, n + 2, change)]);
    expect(part.close).toHaveBeenCalledExactlyOnceWith("local/" + session);
    send(fake, { ...waiting, id: "late" + n, session });
    expect(part.show).toHaveBeenCalledTimes(n + 1);
  }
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

test("two sources keep matching ids separate through a disconnect", async () => {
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
  machines.set([local, { ...remote, active: false }]);
  expect(part.close).toHaveBeenCalledExactlyOnceWith(remoteKey);
  expect(part.setBadge).toHaveBeenLastCalledWith(1);
  send(b.fake, { ...waiting, id: "retired" });
  expect(part.show).toHaveBeenCalledTimes(5);
  stop();
  end();
});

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
  await desktop.show({ key, title: "Title", body: "Body", urgency: "normal", silent: false });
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

test("keeping the real sign-in dialog open after a notification click leaves the session unread", async () => {
  const { fake, click, part } = await page();
  act(() => showView({ kind: "start" }));
  const signedOut = { ...agent("fake", "Fake agent"), state: "signed-out", setup: sampleSetup };
  await act(async () => fake.replyTo("agents.list", result({ agents: [signedOut] })));
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  press("Sign in to Fake agent");
  press("Start");
  await act(async () =>
    fake.replyTo(
      "agents.setupStart",
      result({
        run: {
          id: "run",
          agent: "fake",
          action: "signIn",
          state: "running",
          started: 1,
          ended: null,
          exitCode: null,
          check: null,
        },
      }),
    ),
  );
  expect(screen.getByLabelText("Type into Fake agent")).toBeTruthy();
  act(() => fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, { ...done, state: "error" })]));
  send(fake, failed);
  expect(part.show).toHaveBeenCalledOnce();
  const before = getHistory();
  act(() => click(key));
  press("Keep signing in");
  expect(getHistory()).toBe(before);
  expect(fake.waiting()).not.toContain("agents.setupStop");
  expect(fake.waiting()).not.toContain("sessions.markRead");
});

test("a failure handed over on a fresh connection survives a clock step backwards", async () => {
  const connection = 2;
  const { fake, part, close } = follow();
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  await snapshot(fake);
  fake.setState(connectedState(2));
  await directory(fake, [sessionEntity(id, 1, needs)], 2);
  fake.replyTo(
    "notifications.subscribe",
    result({ epoch: "e", notifications: [{ ...waiting, at: 100 }] }, connection),
  );
  fake.changed(connection, "e", 1, 2, [sessionEntity(id, 2, { ...done, state: "error" })]);
  send(fake, { ...failed, at: 99 }, connection);
  await settle();
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ key, body: "Failed · This computer · Project", silent: false }),
  );
  close();
});

test("the page drops the oldest key on overflow and keeps replacements in delivery order", async () => {
  const { fake, part, close } = follow();
  await settle();
  const sessions = Array.from({ length: 25 }, (_, i) => sessionEntity(String(i), 1, done));
  await directory(fake, sessions);
  await snapshot(fake);
  for (let i = 0; i < 24; i++) send(fake, { ...finished, id: String(i), session: String(i) });
  send(fake, { ...failed, session: "0" });
  expect(part.close).not.toHaveBeenCalled();
  send(fake, { ...finished, id: "24", session: "24" });
  expect(part.close).toHaveBeenCalledExactlyOnceWith("local/1");
  part.close.mockClear();
  close();
  expect(part.close).toHaveBeenCalledTimes(24);
  expect(part.close).not.toHaveBeenCalledWith("local/1");
  expect(part.close).toHaveBeenCalledWith("local/0");
});

test("a natively dismissed or rejected delivery is not closed again and not retried", async () => {
  const { fake, part, close } = follow();
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs), sessionEntity("other", 1, needs)]);
  await snapshot(fake);
  part.show.mockResolvedValueOnce().mockRejectedValueOnce(new Error("native error"));
  send(fake, waiting);
  send(fake, { ...waiting, id: "other", session: "other" });
  await settle();
  close();
  expect(part.show).toHaveBeenCalledTimes(2);
  expect(part.close).not.toHaveBeenCalled();
});

test("a late retirement cannot clear a replacement's key", async () => {
  const { fake, part, close } = follow();
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  await snapshot(fake);
  let finish!: () => void;
  part.show.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  send(fake, waiting);
  send(fake, { ...waiting, id: "new" });
  await finish();
  await settle();
  close();
  expect(part.close).toHaveBeenCalledExactlyOnceWith(key);
});

test("badge writes follow the earliest snooze, ignoring ordinary unread, archived, read and unchanged counts", async () => {
  const { fake, part, close } = follow();
  await settle();
  const now = Date.now();
  await directory(fake, [
    sessionEntity("ordinary", 1, done),
    sessionEntity("later", 1, { ...needs, snoozedUntil: now + 200 }),
    sessionEntity("first", 1, { ...needs, snoozedUntil: now + 100 }),
    sessionEntity("last", 1, { ...needs, snoozedUntil: now + 300 }),
    sessionEntity("archived", 1, { ...needs, archivedAt: 1 }),
    sessionEntity("read", 1, { ...needs, unread: false }),
  ]);
  fake.changed(1, "e", 1, 2, [sessionEntity("ordinary", 2, { ...done, title: "Renamed" })]);
  await vi.advanceTimersByTimeAsync(99);
  expect(part.setBadge.mock.calls).toEqual([[0]]);
  await vi.advanceTimersByTimeAsync(1);
  expect(part.setBadge.mock.calls).toEqual([[0], [1]]);
  await vi.advanceTimersByTimeAsync(200);
  expect(part.setBadge.mock.calls).toEqual([[0], [1], [2], [3]]);
  close();
});

test("changing history closes a notification while native focus stays put", async () => {
  const { fake, focus, part } = await page();
  focus(true);
  send(fake, waiting);
  expect(part.show).toHaveBeenCalledOnce();
  expect(part.close).not.toHaveBeenCalled();
  act(() => showView({ kind: "session", id }));
  expect(part.close).toHaveBeenCalledExactlyOnceWith(key);
});

test("stopping the watcher unsubscribes from a live source that continues to reconnect", async () => {
  const { fake, source } = server();
  const { part } = bridge();
  const stop = watchNotifications(part, [source], null, () => undefined, vi.fn());
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  await snapshot(fake);
  stop();
  fake.setState(connectedState(2));
  await directory(fake, [sessionEntity(id, 1, needs)], 2);
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  source.close();
});

test("the merged directory delivers events, clicks and badge counts outside the filter", async () => {
  const a = server(),
    b = server(forgeId);
  const { part, click } = bridge();
  const machines = fakeMachines([{ ...local, selection: 1 }, remote]);
  const store = createMachinesStore(machines.part);
  const source = mergedSource(store, (row) => (row.id === "local" ? a.source : b.source));
  const end = store.start();
  const stop = watchNotifications(part, [source.root], store, () => undefined, vi.fn());
  await settle();
  for (const { fake } of [a, b]) {
    await directory(fake, [sessionEntity(id, 1, needs)]);
    await snapshot(fake);
    send(fake, waiting);
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(source.getState()?.filter).toBe("local");
  expect(part.show.mock.calls.map(([n]) => n.key)).toEqual([key, remoteKey]);
  expect(part.setBadge).toHaveBeenLastCalledWith(2);
  click(key);
  expect(currentView(getHistory())).toEqual({ kind: "session", id: key });
  click(remoteKey);
  expect(currentView(getHistory())).toEqual({ kind: "session", id: remoteKey });
  for (const { fake } of [a, b]) {
    expect(fake.waiting()).toContain("sessions.markRead");
    send(fake, { ...waiting, id: "again" });
  }
  await vi.advanceTimersByTimeAsync(100);
  part.close.mockClear();
  machines.set([local]);
  expect(part.close).toHaveBeenCalledExactlyOnceWith(remoteKey);
  expect(part.setBadge).toHaveBeenLastCalledWith(1);
  stop();
  source.close();
  end();
});

const storageKey = "whaleshark.notifications";
const allOff = { approval: "off", question: "off", finished: "off", failed: "off" } as const;

test.each([
  ["approval", waiting, needs],
  ["finished", finished, done],
] as const)(
  "live %s follows each choice without replay or closing an existing alert",
  async (kind, item, session) => {
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, ...allOff }));
    const { fake, source, part, focus, close } = follow(true);
    await settle();
    await directory(fake, [sessionEntity(id, 1, session)]);
    await snapshot(fake);
    const settings = notificationSettings(part);
    const badges = part.setBadge.mock.calls.length;
    send(fake, item);
    expect(part.show).not.toHaveBeenCalled();
    expect(source.getState()?.sessions[0]?.unread).toBe(true);
    settings.change({ [kind]: "sound" });
    send(fake, item);
    expect(part.show).not.toHaveBeenCalled();
    send(fake, { ...item, id: "loud" });
    expect(part.show).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key, silent: false }),
    );
    settings.change({ [kind]: "quiet" });
    send(fake, { ...item, id: "silent" });
    expect(part.show).toHaveBeenCalledTimes(2);
    expect(part.show).toHaveBeenLastCalledWith(expect.objectContaining({ key, silent: true }));
    settings.change({ [kind]: "quiet-away" });
    send(fake, { ...item, id: "focused" });
    focus(false);
    send(fake, { ...item, id: "focused" });
    expect(part.show).toHaveBeenCalledTimes(2);
    send(fake, { ...item, id: "away" });
    expect(part.show).toHaveBeenCalledTimes(3);
    expect(part.show).toHaveBeenLastCalledWith(expect.objectContaining({ key, silent: true }));
    settings.change({ [kind]: "off" });
    send(fake, { ...item, id: "suppressed" });
    expect(part.show).toHaveBeenCalledTimes(3);
    expect(part.close).not.toHaveBeenCalled();
    expect(part.setBadge).toHaveBeenCalledTimes(badges);
    expect(fake.waiting()).not.toContain("sessions.markRead");
    close();
  },
);

test("saved choices apply before Settings opens, across epochs, reconnects and machine switches", async () => {
  localStorage.setItem(
    storageKey,
    JSON.stringify({ version: 1, approval: "off", finished: "sound", failed: "quiet" }),
  );
  const { fake, part, focus, close } = follow();
  const entities = [
    sessionEntity(id, 1, needs),
    sessionEntity("q", 1, question),
    sessionEntity("end", 1, done),
  ];
  const ask = { ...waiting, id: "ask", session: "q", request: question.request };
  const end = { ...finished, session: "end" };
  const first = [waiting, ask, end];
  await settle();
  await directory(fake, entities);
  await snapshot(fake, first);
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ key: "local/q", silent: true }),
  );
  for (const kind of ["secret", "trust", "new"])
    send(fake, { ...waiting, id: kind, request: { ...approval, kind } });
  send(fake, { ...failed, id: "later", cause: "future" });
  expect(part.show).toHaveBeenCalledOnce();
  focus(true);
  fake.setState(connectedState(2));
  await directory(fake, entities, 2);
  await snapshot(fake, [{ ...end, id: "missed" }], 2);
  expect(part.show).toHaveBeenCalledTimes(2);
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ key: "local/end", silent: false }),
  );
  focus(false);
  fake.setState(connectedState(3));
  await directory(fake, entities, 3, "new");
  await snapshot(fake, first, 3, "new");
  expect(part.show).toHaveBeenCalledTimes(3);
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ key: "local/q", silent: true }),
  );
  fake.setState(connectedState(4, "0.0.0", [], forgeId));
  await directory(fake, entities, 4);
  await snapshot(fake, first, 4);
  send(fake, { ...waiting, id: "remote" }, 4);
  send(fake, failed, 4);
  expect(part.show.mock.calls.slice(3).map(([value]) => [value.key, value.silent])).toEqual([
    [forgeId + "/q", true],
    [remoteKey, true],
  ]);
  close();
});

test("a saved disabled badge starts clear even with sessions already present and restores the current capped count", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ version: 1, ...allOff, badge: false }));
  const { fake, source } = server();
  const { part } = bridge();
  part.setBadge.mockResolvedValue(true);
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  const stop = watchNotifications(part, [source], null, () => undefined, vi.fn());
  await settle();
  await snapshot(fake, [waiting]);
  fake.changed(1, "e", 1, 2, [sessionEntity("other", 2, needs)]);
  expect(part.setBadge.mock.calls).toEqual([[0]]);
  const settings = notificationSettings(part);
  settings.change({ badge: true });
  expect(part.setBadge).toHaveBeenLastCalledWith(2);
  settings.change({ badge: false });
  expect(part.setBadge).toHaveBeenLastCalledWith(0);
  fake.setState(connectedState(2));
  await directory(
    fake,
    Array.from({ length: 10000 }, (_, i) => sessionEntity(String(i), 1, needs)),
    2,
  );
  expect(part.setBadge.mock.calls).toEqual([[0], [2], [0]]);
  settings.change({ badge: true });
  expect(part.setBadge).toHaveBeenLastCalledWith(9999);
  expect(part.show).not.toHaveBeenCalled();
  stop();
  source.close();
});

test("only the latest live badge write reports support, even when the count returns to zero", async () => {
  const { fake, source } = server();
  const { part } = bridge();
  const first = deferred<boolean>();
  const last = deferred<boolean>();
  part.setBadge
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockReturnValueOnce(last.promise);
  const settings = notificationSettings(part);
  const stop = watchNotifications(part, [source], null, () => undefined, vi.fn());
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  settings.change({ badge: false });
  await settle();
  first.resolve(false);
  await settle();
  expect(settings.get().badgeSupported).toBe(true);
  settings.change({ badge: true });
  await settle();
  stop();
  expect(part.setBadge.mock.calls).toEqual([[0], [1], [0], [1], [0]]);
  last.resolve(false);
  await settle();
  expect(settings.get().badgeSupported).toBe(true);
  source.close();
});

test("the page changes the running watcher and the next launch without starting a new subscription", async () => {
  const { fake, part, view } = await page(true);
  await act(async () => openSettings("notifications"));
  const badge = screen.getByRole("switch", {
    name: "Count sessions that need you on the app's icon",
  });
  fireEvent.click(badge);
  expect(part.setBadge).toHaveBeenLastCalledWith(0);
  fireEvent.click(badge);
  expect(part.setBadge).toHaveBeenLastCalledWith(1);
  const select = screen.getByRole("combobox", { name: "Question" });
  fireEvent.click(select);
  await act(settle);
  const off = screen.getByRole("option", { name: "Off" });
  fireEvent.pointerDown(off);
  fireEvent.click(off);
  await act(settle);
  expect(select.textContent).toBe("Off");
  const ask = { ...waiting, request: question.request };
  send(fake, ask);
  expect(part.show).not.toHaveBeenCalled();
  expect(fake.waiting()).not.toContain("notifications.subscribe");
  view.unmount();
  const next = await page();
  send(next.fake, ask);
  expect(next.part.show).not.toHaveBeenCalled();
  send(next.fake, failed);
  expect(next.part.show).toHaveBeenCalledOnce();
});

test("a failed automation run is shown, and a click opens its run history", async () => {
  const { part, click, fake } = await page();
  const schedule = "a".repeat(22);
  const automation: Notification = {
    id: "auto",
    schedule,
    cause: "automation-failed",
    request: null,
    at: 1,
  };
  send(fake, automation);
  const automationKey = "local/schedule:" + schedule;
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key: automationKey,
    title: "An automation",
    body: "Automation failed · This computer",
    silent: false,
    urgency: "low",
  });
  act(() => click(automationKey));
  expect(currentView(getHistory())).toEqual({ kind: "schedules", machine: "local", id: schedule });
});

const defaults = {
  approval: "sound",
  question: "sound",
  finished: "quiet-away",
  failed: "sound",
  automation: "sound",
  badge: true,
};

function load(value: string) {
  localStorage.setItem(storageKey, value);
  return notificationSettings(undefined).get().preferences;
}

test("only a supported saved version supplies settings, with a fallback per field and the automation switch kept", () => {
  for (const value of ["{", "null", "[]", '{"approval":"off"}', '{"version":2,"badge":false}']) {
    expect(load(value)).toEqual(defaults);
  }
  expect(
    load(
      JSON.stringify({
        version: 1,
        approval: "off",
        question: "unknown",
        failed: "quiet",
        badge: "false",
        future: "quiet",
      }),
    ),
  ).toEqual({ ...defaults, approval: "off", failed: "quiet" });
  expect(load(JSON.stringify({ version: 1, automation: "off" }))).toMatchObject({
    automation: "off",
  });
});

test("saved settings accept 1024 UTF-16 units and refuse 1025 before parsing", () => {
  const full = JSON.stringify({ version: 1, badge: false, extra: "🐋".repeat(480) }).padEnd(1024);
  expect(load(full)).toEqual({ ...defaults, badge: false });
  const parse = vi.spyOn(JSON, "parse");
  const oversized = full + " ";
  try {
    expect(load(oversized)).toEqual(defaults);
    expect(parse).not.toHaveBeenCalledWith(oversized);
  } finally {
    parse.mockRestore();
  }
});
