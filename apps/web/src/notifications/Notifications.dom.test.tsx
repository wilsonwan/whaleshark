import { ownKept } from "../saved-settings";
import { writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen } from "@testing-library/react";
import {
  deviceChange,
  missionsFeature,
  type Entity,
  type Notification,
  type ScheduleRun,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { sampleSetup } from "../agents/mock";
import { readDesktop } from "../desktop/desktop";
import { currentView, getHistory, resetHistory, showView } from "../history/history";
import { getLayout, toggleDrawer, toggleSidebar } from "../layout/layout";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { openSettings } from "../shell/overlays";
import { createServerSource } from "../sessions/server-source";
import { friends } from "../test/missions";
import { deferred } from "../test/agents";
import { renderApp, setWindowSize } from "../test/app";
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
import type { DesktopNotifications, Given } from "../desktop";
import { notificationSupport } from "./settings";
import { gatherMs } from "./changes";
import { maxReadMs, watchNotifications } from "./watch";
import { restoreRealTimers } from "../test/timers";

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
    onAnswer: vi.fn((_listener: (given: Given) => void) => vi.fn()),
  } satisfies DesktopNotifications;
  return {
    part,
    focus: (value: boolean) => part.onFocusChange.mock.calls[0]![0](value),
    click: (key: string) => part.onClick.mock.calls[0]![0](key),
    answer: (given: Given) => part.onAnswer.mock.calls[0]![0](given),
  };
}

function server(machineId = "local", features: string[] = []) {
  const fake = fakeServer(connectedState(1, "0.0.0", features, machineId));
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
  localStorage.removeItem("whaleshark.changes-told");
  vi.useFakeTimers();
  resetHistory();
  writeSavedSetting("notify.asked", false);
});
afterEach(() => {
  restoreRealTimers();
});

async function page(badgeSupported = false, features: string[] = []) {
  const { part, focus, click } = bridge();
  part.setBadge.mockResolvedValue(badgeSupported);
  const { fake, source } = server("local", features);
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

test("an approval alerts through Tools until the focused conversation is uncovered", async () => {
  const { fake, focus, part } = await page();
  act(() => {
    setWindowSize(800);
    showView({ kind: "session", id });
  });
  fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
  focus(true);
  act(() => fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, needs)]));
  send(fake, waiting);
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ key, silent: false }),
  );
  focus(false);
  focus(true);
  expect(part.close).not.toHaveBeenCalled();
  act(() => setWindowSize(1440));
  expect(part.close).toHaveBeenCalledExactlyOnceWith(key);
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
  const { part, focus, click, answer } = bridge(focused, supported);
  const { fake, source } = server();
  const machines = fakeMachines([local, remote]);
  const store = createMachinesStore(machines.part);
  const end = store.start();
  const stop = watchNotifications(part, [source], store, () => false, vi.fn());
  return {
    fake,
    source,
    part,
    focus,
    click,
    answer,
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
  const stop = watchNotifications(
    part,
    [a.source, b.source],
    store,
    (other) => other === key,
    vi.fn(),
  );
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

test("keeping the real sign-in dialog open after a notification click leaves the session unread", async () => {
  const { fake, click, part } = await page();
  act(() => showView({ kind: "start" }));
  const signedOut = { ...agent("fake", "Fake agent"), state: "signed-out", setup: sampleSetup };
  await act(async () => fake.replyTo("agents.list", result({ agents: [signedOut] })));
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  press("Sign in to Fake agent");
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
  expect(screen.getByRole("dialog", { name: "Sign in to Fake agent" })).toBeTruthy();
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

test("the merged directory delivers events, clicks and badge counts outside the filter", async () => {
  const a = server(),
    b = server(forgeId);
  const { part, click } = bridge();
  const machines = fakeMachines([{ ...local, selection: 1 }, remote]);
  const store = createMachinesStore(machines.part);
  const source = mergedSource(store, (row) => (row.id === "local" ? a.source : b.source));
  const end = store.start();
  const stop = watchNotifications(part, [source.root], store, () => false, vi.fn());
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

function turnAllOff() {
  for (const kind of ["approval", "question", "finished", "failed"] as const)
    writeSavedSetting(`notify.${kind}`, "off");
}

test.each([["approval", waiting, needs]] as const)(
  "live %s follows each choice without replay or closing an existing alert",
  async (kind, item, session) => {
    turnAllOff();
    const { fake, source, part, focus, close } = follow(true);
    await settle();
    await directory(fake, [sessionEntity(id, 1, session)]);
    await snapshot(fake);
    const badges = part.setBadge.mock.calls.length;
    send(fake, item);
    expect(part.show).not.toHaveBeenCalled();
    expect(source.getState()?.sessions[0]?.unread).toBe(true);
    writeSavedSetting(`notify.${kind}`, "sound");
    send(fake, item);
    expect(part.show).not.toHaveBeenCalled();
    send(fake, { ...item, id: "loud" });
    expect(part.show).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key, silent: false }),
    );
    writeSavedSetting(`notify.${kind}`, "quiet");
    send(fake, { ...item, id: "silent" });
    expect(part.show).toHaveBeenCalledTimes(2);
    expect(part.show).toHaveBeenLastCalledWith(expect.objectContaining({ key, silent: true }));
    writeSavedSetting(`notify.${kind}`, "quiet-away");
    send(fake, { ...item, id: "focused" });
    focus(false);
    send(fake, { ...item, id: "focused" });
    expect(part.show).toHaveBeenCalledTimes(2);
    send(fake, { ...item, id: "away" });
    expect(part.show).toHaveBeenCalledTimes(3);
    expect(part.show).toHaveBeenLastCalledWith(expect.objectContaining({ key, silent: true }));
    writeSavedSetting(`notify.${kind}`, "off");
    send(fake, { ...item, id: "suppressed" });
    expect(part.show).toHaveBeenCalledTimes(3);
    expect(part.close).not.toHaveBeenCalled();
    expect(part.setBadge).toHaveBeenCalledTimes(badges);
    expect(fake.waiting()).not.toContain("sessions.markRead");
    close();
  },
);

test("saved choices apply before Settings opens, across epochs, reconnects and machine switches", async () => {
  writeSavedSetting("notify.approval", "off");
  writeSavedSetting("notify.finished", "sound");
  writeSavedSetting("notify.failed", "quiet");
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
  turnAllOff();
  writeSavedSetting("notify.badge", false);
  const { fake, source } = server();
  const { part } = bridge();
  part.setBadge.mockResolvedValue(true);
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  const stop = watchNotifications(part, [source], null, () => false, vi.fn());
  await settle();
  await snapshot(fake, [waiting]);
  fake.changed(1, "e", 1, 2, [sessionEntity("other", 2, needs)]);
  expect(part.setBadge.mock.calls).toEqual([[0]]);
  writeSavedSetting("notify.badge", true);
  expect(part.setBadge).toHaveBeenLastCalledWith(2);
  writeSavedSetting("notify.badge", false);
  expect(part.setBadge).toHaveBeenLastCalledWith(0);
  fake.setState(connectedState(2));
  await directory(
    fake,
    Array.from({ length: 10000 }, (_, i) => sessionEntity(String(i), 1, needs)),
    2,
  );
  expect(part.setBadge.mock.calls).toEqual([[0], [2], [0]]);
  writeSavedSetting("notify.badge", true);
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
  const support = notificationSupport(part);
  const stop = watchNotifications(part, [source], null, () => false, vi.fn());
  await settle();
  await directory(fake, [sessionEntity(id, 1, needs)]);
  writeSavedSetting("notify.badge", false);
  await settle();
  first.resolve(false);
  await settle();
  expect(support.get().badgeSupported).toBe(true);
  writeSavedSetting("notify.badge", true);
  await settle();
  stop();
  expect(part.setBadge.mock.calls).toEqual([[0], [1], [0], [1], [0]]);
  last.resolve(false);
  await settle();
  expect(support.get().badgeSupported).toBe(true);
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
  const select = screen.getByRole("combobox", { name: "An agent has a question" });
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

const automationId = "a".repeat(22);
const automationFailed: Notification = {
  id: "auto",
  schedule: automationId,
  cause: "automation-failed",
  request: null,
  at: 1,
};

function schedule(seq: number, outcome: ScheduleRun["outcome"]): Entity {
  const lastRun = { outcome, at: seq };
  const data = { enabled: true, nextDueAt: null, updatedAt: 1, lastRun };
  return { kind: "schedule", id: automationId, seq, data };
}

test("a failed automation is told until it runs again without failing or is deleted", async () => {
  const { fake, part, close } = follow();
  const automationKey = "local/schedule:" + automationId;
  await settle();
  await directory(fake, [schedule(1, "failed")]);
  await snapshot(fake);
  send(fake, automationFailed);
  expect(part.show).toHaveBeenCalledOnce();
  fake.setState(connectedState(2));
  await directory(fake, [schedule(2, "failed")], 2);
  await snapshot(fake, [automationFailed], 2);
  fake.changed(2, "e", 1, 2, [schedule(3, "starting")]);
  await settle();
  expect(part.close).not.toHaveBeenCalled();
  fake.changed(2, "e", 2, 3, [schedule(4, "started")]);
  await settle();
  expect(part.close).toHaveBeenCalledExactlyOnceWith(automationKey);
  send(fake, { ...automationFailed, id: "late" }, 2);
  expect(part.show).toHaveBeenCalledOnce();
  fake.changed(2, "e", 3, 4, [schedule(5, "failed")]);
  send(fake, { ...automationFailed, id: "again" }, 2);
  expect(part.show).toHaveBeenCalledTimes(2);
  part.close.mockClear();
  const gone: Entity = { kind: "schedule", id: automationId, seq: 6, data: { removed: true } };
  fake.changed(2, "e", 4, 5, [gone]);
  await settle();
  expect(part.close).toHaveBeenCalledExactlyOnceWith(automationKey);
  close();
});

test("a computer that was removed takes the notice of its automation along", async () => {
  const { fake, part, machines, close } = follow();
  await settle();
  await directory(fake, [schedule(1, "failed")]);
  await snapshot(fake);
  send(fake, automationFailed);
  fake.setState({ state: "connecting", ...onLocal });
  expect(part.close).not.toHaveBeenCalled();
  machines.set([remote]);
  expect(part.close).toHaveBeenCalledExactlyOnceWith("local/schedule:" + automationId);
  close();
});

test("a guest link that was made is shown unless all notifications are off, and a click leads to the guest links", async () => {
  for (const kind of ["approval", "question", "finished", "failed", "automation"] as const)
    writeSavedSetting(`notify.${kind}`, "off");
  const { part, click, fake } = await page();
  const guest: Notification = {
    id: "guest",
    guest: "AAAAAAAAAAAAAAAA",
    cause: "guest-link",
    title: "A guest link was made for Kim",
    text: "For a day, for “Kite”",
    request: null,
    at: 1,
  };
  send(fake, guest);
  const guestKey = "local/guest:AAAAAAAAAAAAAAAA";
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key: guestKey,
    title: "A guest link was made for Kim",
    body: "For a day, for “Kite” · This computer",
    silent: false,
    urgency: "normal",
  });
  await act(async () => click(guestKey));
  expect(screen.getByRole("group", { name: "Guest links" })).toBeTruthy();
  writeSavedSetting("notify.on", false);
  send(fake, { ...guest, id: "again", guest: "BBBBBBBBBBBBBBBB" });
  expect(part.show).toHaveBeenCalledOnce();
});

const askingItem = {
  id: "item",
  seq: 1,
  rev: 1,
  time: 1,
  kind: "request",
  request: "r",
  outcome: "open",
  details: {
    kind: "question",
    questions: ["Which database?", "Which port?"].map((text) => ({
      text,
      header: null,
      options: [],
      multiple: false,
      written: true,
    })),
  },
};
const ask: Notification = { ...waiting, request: { ...approval, kind: "question" } };

async function asking() {
  writeSavedSetting("notify.asked", true);
  const all = follow();
  await settle();
  await directory(all.fake, [sessionEntity(id, 1, question)]);
  await snapshot(all.fake);
  return all;
}
const answerRead = (fake: FakeServer) =>
  fake.replyTo("timeline.fetch", result({ items: [askingItem], older: false }));

test("a request's notification waits for its text, and names the computer only beside another", async () => {
  const { fake, part, close } = await asking();
  send(fake, ask);
  expect(part.show).not.toHaveBeenCalled();
  answerRead(fake);
  await settle();
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key,
    title: "Title same/id",
    body: "Which database? and 1 more · Project",
    silent: false,
    urgency: "normal",
  });
  await vi.advanceTimersByTimeAsync(maxReadMs);
  expect(part.show).toHaveBeenCalledOnce();
  close();
});

const commandItem = {
  ...askingItem,
  details: {
    kind: "approval",
    title: "Run a command",
    subject: { kind: "command", command: "git push" },
    choices: [
      { id: "once", label: "Allow once", allows: true },
      { id: "no", label: "Deny", allows: false },
    ],
  },
};
const commandRead = (fake: FakeServer, item: object = commandItem) =>
  fake.replyTo("timeline.fetch", result({ items: [item], older: false }));

async function askedToAllow() {
  const all = await asking();
  all.fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, needs)]);
  send(all.fake, waiting);
  commandRead(all.fake);
  await settle();
  const { token } = all.part.show.mock.calls[0]![0].answer!;
  all.part.show.mockClear();
  return { ...all, token };
}

test("several files are named together, and are answered only on their card", async () => {
  const { fake, part, close } = await asking();
  const line = { kind: "request" as const, text: "Read 2 files?", files: 2 };
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, { ...needs, line })]);
  send(fake, waiting);
  commandRead(fake);
  await settle();
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ body: "Read 2 files? · Project" }),
  );
  expect(part.show.mock.calls[0]![0].answer).toBeUndefined();
  close();
});

test("turning off details while a command is read leaves a generic notice without buttons", async () => {
  const { fake, part, close } = await asking();
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, needs)]);
  send(fake, waiting);
  writeSavedSetting("notify.asked", false);
  commandRead(fake);
  await settle();
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key,
    title: "Title same/id",
    body: "Needs you: Approval · This computer · Project",
    silent: false,
    urgency: "normal",
  });
  close();
});

test("a command is allowed from its notice, once", async () => {
  const { fake, part, answer, close } = await asking();
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, needs)]);
  send(fake, waiting);
  commandRead(fake);
  await settle();
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      body: "Run: git push · Project",
      answer: { token: expect.any(String), buttons: ["Allow once", "Deny"] },
    }),
  );
  const { token } = part.show.mock.calls[0]![0].answer!;
  answer({ token, button: 0 });
  answer({ token, button: 0 });
  expect(
    fake.requests.filter(({ method }) => method === "sessions.answer").map(({ params }) => params),
  ).toEqual([{ session: id, request: "r", answer: { kind: "approval", choice: "once" } }]);
  fake.replyTo("sessions.answer", result({}));
  await settle();
  expect(part.show).toHaveBeenCalledOnce();
  close();
});

test("a request that was answered elsewhere is not answered from its notice", async () => {
  const { fake, part, answer, token, close } = await askedToAllow();
  fake.changed(1, "e", 2, 3, [sessionEntity(id, 3, done)]);
  answer({ token, button: 0 });
  expect(fake.waiting()).not.toContain("sessions.answer");
  expect(part.show).not.toHaveBeenCalled();
  close();
});

test("an answer that did not arrive says so quietly in the notice", async () => {
  const { fake, part, answer, token, close } = await askedToAllow();
  answer({ token, button: 1 });
  fake.replyTo("sessions.answer", {
    outcome: "error",
    code: "internal",
    message: "The agent stopped.",
  } as never);
  await settle();
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key,
    title: "Title same/id",
    body: "Not sent: The agent stopped. · Project",
    silent: true,
    urgency: "normal",
  });
  close();
});

test("a question without options is answered in its notice", async () => {
  const { fake, part, answer, close } = await asking();
  send(fake, ask);
  const [first] = askingItem.details.questions;
  const single = { ...askingItem, details: { ...askingItem.details, questions: [first] } };
  commandRead(fake, single);
  await settle();
  const { token, ...rest } = part.show.mock.calls[0]![0].answer!;
  expect(rest).toEqual({ buttons: [], reply: "Your answer" });
  answer({ token: "99", reply: "Other" });
  answer({ token, reply: "Postgres" });
  expect(
    fake.requests.filter(({ method }) => method === "sessions.answer").map(({ params }) => params),
  ).toEqual([
    {
      session: id,
      request: "r",
      answer: { kind: "question", answers: [{ chosen: [], written: "Postgres" }] },
    },
  ]);
  close();
});

test("a request whose text is late is told without it, once", async () => {
  const { fake, part, close } = await asking();
  send(fake, ask);
  await vi.advanceTimersByTimeAsync(maxReadMs);
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ body: "Needs you: Question · Project" }),
  );
  answerRead(fake);
  await settle();
  expect(part.show).toHaveBeenCalledOnce();
  close();
});

test("a request answered, or a watch stopped, while its text is read is not told", async () => {
  const { fake, part, close } = await asking();
  send(fake, ask);
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, done)]);
  answerRead(fake);
  await vi.advanceTimersByTimeAsync(maxReadMs);
  expect(part.show).not.toHaveBeenCalled();
  fake.changed(1, "e", 2, 3, [sessionEntity(id, 3, question)]);
  send(fake, { ...ask, id: "again" });
  close();
  await vi.advanceTimersByTimeAsync(maxReadMs);
  expect(part.show).not.toHaveBeenCalled();
});

test("a finish and a failure say how they ended without a read", async () => {
  const { fake, part, close } = await asking();
  const line = (text: string) => ({ ...done, line: { kind: "answer", text } });
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, line("All tests pass."))]);
  send(fake, finished);
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: "Finished: All tests pass. · Project", urgency: "low" }),
  );
  fake.changed(1, "e", 2, 3, [
    sessionEntity(id, 3, { ...line("Reached the usage limit"), state: "error" }),
  ]);
  send(fake, failed);
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: "Failed: Reached the usage limit · Project" }),
  );
  expect(fake.waiting()).not.toContain("timeline.fetch");
  close();
});

test("two connected computers are named", async () => {
  writeSavedSetting("notify.asked", true);
  const a = server();
  const b = server(forgeId);
  const { part } = bridge();
  const store = createMachinesStore(fakeMachines([local, remote]).part);
  const end = store.start();
  const stop = watchNotifications(part, [a.source, b.source], store, () => false, vi.fn());
  await settle();
  for (const { fake } of [a, b]) {
    await directory(fake, [sessionEntity(id, 1, done)]);
    await snapshot(fake);
  }
  send(b.fake, finished);
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ body: "Finished · Remote · Project" }),
  );
  stop();
  end();
});

const ownDeviceKey = `${"C".repeat(43)}=`;
const letIn: Notification = {
  id: "in-1",
  change: deviceChange(`${"B".repeat(43)}=`),
  cause: "device-let-in",
  title: "Pixel was let in",
  by: "00000000000a",
  request: null,
  at: 1,
};

/** An app that is connected to two computers. */
async function twoComputers() {
  const a = server();
  const b = server(forgeId);
  const { part, click } = bridge();
  const machines = fakeMachines([local, remote]).part;
  const store = createMachinesStore({
    ...machines,
    device: async () => ({ name: "Desk", key: ownDeviceKey }),
  });
  const end = store.start();
  const stop = watchNotifications(part, [a.source, b.source], store, () => false, vi.fn());
  await settle();
  for (const { fake } of [a, b]) {
    await directory(fake, []);
    await snapshot(fake);
  }
  return {
    a: a.fake,
    b: b.fake,
    part,
    click,
    close: () => {
      stop();
      end();
    },
  };
}
const gathered = () => vi.advanceTimersByTimeAsync(gatherMs);

test("cleanup failure names an archived conversation without a session row", async () => {
  const { a, part, close } = await twoComputers();
  send(a, {
    id: "failed",
    change: "cleanup-one",
    cause: "worktree-cleanup-failed",
    at: 1,
    request: null,
    title: "Worktree cleanup failed",
    text: "Open Shop in Archived.",
  });
  await gathered();
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: "Worktree cleanup failed",
      body: "Open Shop in Archived. · This computer",
    }),
  );
  close();
});

test("a device that several computers let in is one quiet notice with their names", async () => {
  const { a, b, part, close } = await twoComputers();
  send(a, letIn);
  send(b, { ...letIn, id: "in-2" });
  expect(part.show).not.toHaveBeenCalled();
  await gathered();
  expect(part.show).toHaveBeenCalledExactlyOnceWith({
    key: `local/change:${letIn.change}`,
    title: "Pixel was let in",
    body: "This computer, Remote",
    silent: true,
    urgency: "low",
  });
  close();
});

test("the app says nothing of what the person did in it, or of itself being let in", async () => {
  const { a, part, close } = await twoComputers();
  send(a, { ...letIn, by: ownKept.app() });
  send(a, { ...letIn, id: "own", change: deviceChange(ownDeviceKey) });
  send(a, {
    id: "on",
    guest: "switch-1",
    cause: "guests-on",
    title: "Guest links were switched on",
    by: ownKept.app(),
    request: null,
    at: 1,
  });
  await gathered();
  expect(part.show).not.toHaveBeenCalled();
  close();
});

test("a hub that each computer learns of is told once, also by a computer that learns of it later", async () => {
  const { a, b, part, close } = await twoComputers();
  const hub = {
    ...letIn,
    id: "hub-1",
    change: "hub",
    cause: "hub-changed",
    title: "Attic is your hub now",
    text: "Your computers hand their notices to it",
  };
  send(a, hub);
  await gathered();
  send(b, hub);
  await gathered();
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: "Attic is your hub now",
      body: "Your computers hand their notices to it",
    }),
  );
  close();
});

test("turning off the hub names the computer when the notice has no explanation", async () => {
  const { b, part, close } = await twoComputers();
  send(b, {
    ...letIn,
    id: "hub-off",
    change: "hub",
    cause: "hub-changed",
    title: "The hub was turned off",
  });
  await gathered();
  expect(part.show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "The hub was turned off", body: "Remote" }),
  );
  close();
});

test("a change that was told is not told again after the app starts again", async () => {
  const first = await twoComputers();
  send(first.a, letIn);
  await gathered();
  first.close();
  const { a, part, close } = await twoComputers();
  send(a, letIn);
  await gathered();
  expect(part.show).not.toHaveBeenCalled();
  close();
});

test("a change is not told while all notifications are off, and a click goes nowhere", async () => {
  const { part, click, fake } = await page();
  send(fake, letIn);
  await act(gathered);
  expect(part.show).toHaveBeenCalledOnce();
  const view = currentView(getHistory());
  act(() => click(`local/change:${letIn.change}`));
  expect(currentView(getHistory())).toEqual(view);
  writeSavedSetting("notify.on", false);
  send(fake, { ...letIn, id: "in-3" });
  await act(gathered);
  expect(part.show).toHaveBeenCalledOnce();
});

async function projectAsking(count = 3) {
  const missionId = "A".repeat(22);
  const mission = (needsYou: number, seq: number): Entity => ({
    kind: "mission",
    id: missionId,
    seq,
    data: {
      title: "The new shop",
      icon: "",
      state: "working",
      session: id,
      done: 0,
      total: 2,
      needsYou,
      newDecisions: 0,
      createdAt: 1,
      updatedAt: seq,
      archivedAt: null,
    },
  });
  const chat = sessionEntity(id, 1, { ...done, mission: { id: missionId } });
  const part = sessionEntity("part", 1, { ...needs, mission: { id: missionId, part: "p" } });
  const { fake, part: shown, click, focus } = await page(false, [missionsFeature]);
  await act(async () => {
    fake.changed(1, "e", 1, 2, [mission(count, 2), { ...chat, seq: 2 }, { ...part, seq: 2 }]);
    await settle();
  });
  return { fake, shown, click, focus, mission, missionId };
}

test("a project question alerts while the project pane hides the chat", async () => {
  const { fake, shown, focus, missionId } = await projectAsking();
  act(() => {
    setWindowSize(480);
    showView({ kind: "mission", machine: "local", id: missionId });
  });
  focus(true);
  fireEvent.click(screen.getByRole("button", { name: /^Project pane/ }));
  send(fake, { ...waiting, request: { id: "ask", kind: "question" } });
  expect(shown.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key }));
  fireEvent.click(screen.getByRole("button", { name: "Show the chat" }));
  expect(shown.close).toHaveBeenCalledExactlyOnceWith(key);
});

test("a child's notice closes even while its project still needs an answer", async () => {
  const { fake, shown, missionId } = await projectAsking();
  const child = { parent: id, mission: { id: missionId } };
  fake.changed(1, "e", 2, 3, [sessionEntity("child", 3, { ...needs, ...child })]);
  send(fake, { ...waiting, session: "child" });
  expect(shown.show).toHaveBeenCalledOnce();
  await act(async () => {
    fake.changed(1, "e", 3, 4, [sessionEntity("child", 4, { ...done, ...child })]);
    await settle();
  });
  expect(shown.close).toHaveBeenCalledWith("local/child");
});

test("a project counts what waits for the person, and a click on its notice opens the project", async () => {
  const { fake, shown, click, mission, missionId } = await projectAsking();
  expect(shown.setBadge).toHaveBeenLastCalledWith(3);
  send(fake, { ...waiting, request: { id: "ask", kind: "question" } });
  expect(shown.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key }));
  await act(async () => {
    fake.changed(1, "e", 2, 3, [mission(1, 3)]);
    await settle();
  });
  expect(shown.setBadge).toHaveBeenLastCalledWith(1);
  expect(shown.close).not.toHaveBeenCalled();
  act(() => click(key));
  expect(currentView(getHistory())).toEqual({ kind: "mission", machine: "local", id: missionId });
});

test("answering the last project question closes its notice even while the chat is unread", async () => {
  const { fake, shown, mission } = await projectAsking();
  send(fake, { ...waiting, request: { id: "ask", kind: "question" } });
  expect(shown.show).toHaveBeenCalledOnce();
  await act(async () => {
    fake.changed(1, "e", 2, 3, [mission(0, 3)]);
    await settle();
  });
  expect(shown.close).toHaveBeenCalledExactlyOnceWith(key);
  send(fake, { ...waiting, id: "late", request: { id: "ask", kind: "question" } });
  expect(shown.show).toHaveBeenCalledOnce();
});

test("an answered project question closes while another session still needs approval", async () => {
  const { fake, shown, mission, missionId } = await projectAsking(2);
  const detail = friends().mission;
  const ask = detail.asks![0]!;
  const reply = (updatedAt: number, open: boolean) =>
    fake.replyTo(
      "missions.get",
      result({
        ...detail,
        mission: { ...detail.mission, id: missionId, updatedAt },
        asks: open ? [ask] : [],
        files: [],
      }),
    );
  send(fake, { ...waiting, request: { id: ask.id, kind: "question" } });
  await act(async () => {
    reply(2, true);
    await settle();
    fake.changed(1, "e", 2, 3, [mission(1, 3)]);
    await settle();
  });
  expect(shown.close).not.toHaveBeenCalled();
  await act(async () => {
    reply(3, false);
    await settle();
  });
  expect(shown.close).toHaveBeenCalledExactlyOnceWith(key);
  expect(shown.setBadge).toHaveBeenLastCalledWith(1);
});

test.each([true, false])(
  "a failed lookup retries while the notice stays open (%s)",
  async (dismiss) => {
    const { fake, part, close } = await asking();
    const held = deferred<void>();
    part.show.mockReturnValueOnce(held.promise);
    fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, needs)]);
    send(fake, waiting);
    fake.replyTo("timeline.fetch", result({ items: [], older: false }));
    await settle();
    expect(part.show.mock.calls[0]![0].answer).toBeUndefined();
    if (dismiss) held.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    if (dismiss) expect(fake.waiting()).not.toContain("timeline.fetch");
    else {
      expect(fake.waiting()).toContain("timeline.fetch");
      commandRead(fake);
      await settle();
      expect(part.show.mock.calls[1]![0].answer?.buttons).toEqual(["Allow once", "Deny"]);
      expect(part.show.mock.calls[1]![0].silent).toBe(true);
    }
    close();
  },
);

test("a coordinator stops retrying when its own request ends unread", async () => {
  const { fake, source, close } = await asking();
  const reads = vi.spyOn(source, "requestDetails");
  const mission = { id: "A".repeat(22) };
  fake.changed(1, "e", 1, 2, [sessionEntity(id, 2, { ...needs, mission })]);
  send(fake, waiting);
  fake.replyTo("timeline.fetch", result({ items: [], older: false }));
  await settle();
  fake.changed(1, "e", 2, 3, [sessionEntity(id, 3, { ...done, mission })]);
  await vi.advanceTimersByTimeAsync(8000);
  expect(reads).toHaveBeenCalledOnce();
  close();
});

const shop = "A".repeat(22);
const shopEntity: Entity = {
  kind: "mission",
  id: shop,
  seq: 2,
  data: {
    title: "The new shop",
    icon: "",
    state: "working",
    session: id,
    done: 0,
    total: 1,
    needsYou: 1,
    newDecisions: 0,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
  },
};
const threadEntity = {
  kind: "mission-thread",
  id: "p",
  seq: 2,
  data: {
    mission: shop,
    title: "Fix the login",
    state: "waiting",
    since: 1,
    session: "part",
    about: "",
    origin: "coordinator",
    resolvedAt: null,
    resolvedBy: null,
    createdAt: 1,
  },
} as Entity;
const works = { id: shop, part: "p" };
const answered = (text: string) => ({ line: { kind: "answer", text } });

async function shopAsking(entities: Entity[]) {
  const all = await asking();
  const source = all.fake;
  source.changed(1, "e", 1, 2, entities);
  const tell = async (session: string, seq: number, data: object, notice: object) => {
    source.changed(1, "e", seq - 1, seq, [sessionEntity(session, seq, data)]);
    send(source, { ...finished, id: `n${seq}`, session, ...notice });
    await settle();
    const { title, body, answer } = all.part.show.mock.lastCall![0];
    return { title, body, answer };
  };
  return { ...all, tell };
}

test("a notice of a project names it, and the thread before what is said", async () => {
  const { tell, close } = await shopAsking([shopEntity, threadEntity]);
  const failure = { ...done, state: "error", mission: works, ...answered("No tests start") };
  expect(await tell("part", 3, failure, { cause: "failed" })).toEqual({
    title: "The new shop",
    body: "Fix the login: Failed: No tests start · Project",
  });
  const ended = { ...done, mission: works, ...answered("It works.") };
  expect(await tell("part", 4, ended, {})).toMatchObject({
    body: "Fix the login: Finished: It works. · Project",
  });
  const mission = { id: shop };
  expect(await tell(id, 5, { ...done, mission, ...answered("It works. Look.") }, {})).toEqual({
    title: "The new shop",
    body: "It works. Look. · Project",
  });
  expect(await tell(id, 6, { ...done, mission }, {})).toMatchObject({
    body: "New message · Project",
  });
  const lost = { ...done, state: "error", mission, ...answered("No connection") };
  expect(await tell(id, 7, lost, { cause: "failed" })).toMatchObject({
    body: "Failed: No connection · Project",
  });
  close();
});

test("a thread that asks keeps its buttons, and an answer that did not arrive names it too", async () => {
  const { fake, part, answer, close } = await shopAsking([shopEntity, threadEntity]);
  fake.changed(1, "e", 2, 3, [sessionEntity("part", 3, { ...needs, mission: works })]);
  send(fake, { ...waiting, session: "part" });
  commandRead(fake);
  await settle();
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: "The new shop",
      body: "Fix the login: Run: git push · Project",
      answer: { token: expect.any(String), buttons: ["Allow once", "Deny"] },
    }),
  );
  answer({ token: part.show.mock.lastCall![0].answer!.token, button: 0 });
  fake.replyTo("sessions.answer", { outcome: "error", code: "internal", message: "No." } as never);
  await settle();
  expect(part.show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: "The new shop",
      body: "Fix the login: Not sent: No. · Project",
    }),
  );
  close();
});

test("a project whose words are hidden says who wrote and what is wanted", async () => {
  const { fake, tell, close } = await shopAsking([shopEntity, threadEntity]);
  writeSavedSetting("notify.asked", false);
  const mission = { id: shop };
  expect(await tell(id, 3, { ...done, mission, ...answered("It works.") }, {})).toMatchObject({
    title: "The new shop",
    body: "New message · This computer · Project",
  });
  const failure = { ...done, state: "error", mission: works, ...answered("No tests start") };
  expect(await tell("part", 4, failure, { cause: "failed" })).toMatchObject({
    title: "The new shop",
    body: "Fix the login: Failed · This computer · Project",
  });
  expect(fake.waiting()).not.toContain("timeline.fetch");
  close();
});

test("a long title of a thread is cut, and an unknown one is that of its session", async () => {
  const long = { ...threadEntity, data: { ...threadEntity.data, title: "a".repeat(100) } };
  const { fake, tell, close } = await shopAsking([shopEntity, long as Entity]);
  const ended = { ...done, mission: works };
  expect(await tell("part", 3, ended, {})).toMatchObject({
    body: `${"a".repeat(59)}…: Finished · Project`,
  });
  fake.changed(1, "e", 3, 4, [{ ...threadEntity, seq: 4, data: { removed: true } } as Entity]);
  expect(await tell("part", 5, ended, {})).toMatchObject({
    body: "Title part: Finished · Project",
  });
  close();
});

test("without its project, a notice is that of its session", async () => {
  const { tell, close } = await shopAsking([threadEntity]);
  const ended = { ...done, mission: works, ...answered("It works.") };
  expect(await tell("part", 3, ended, {})).toMatchObject({
    title: "Title part",
    body: "Finished: It works. · Project",
  });
  close();
});
