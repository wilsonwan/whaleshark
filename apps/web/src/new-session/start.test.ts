import { afterEach, expect, test, vi } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { connectedState, fakeServer } from "../test/server";
import { project, session } from "../test/sessions";
import { getMemory, resetNewSession } from "./memory";
import { abandonStart, startNewSession } from "./start";
import { keepTried } from "../composer";

const request = {
  project: "p1",
  agent: "a",
  text: "Hello",
  mode: null,
  model: null,
  thinkingLevel: null,
};

afterEach(() => {
  abandonStart();
  resetNewSession();
});

function countingListeners(source: MockSource) {
  let active = 0;
  const subscribe = source.subscribe;
  vi.spyOn(source, "subscribe").mockImplementation((listener) => {
    active++;
    const stop = subscribe(listener);
    let stopped = false;
    return () => {
      if (!stopped) active--;
      stopped = true;
      stop();
    };
  });
  return () => active;
}

function waitingFor(id: string) {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  vi.spyOn(source, "startSession").mockResolvedValue({ outcome: "started", session: id });
  return { source, listeners: countingListeners(source) };
}

test("a second start while one is on its way makes no request and gives null", async () => {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  const first = startNewSession(source, request, keepTried);
  const second = startNewSession(source, request, keepTried);
  expect(fake.waiting().filter((method) => method === "sessions.start")).toHaveLength(1);
  expect(await second).toBeNull();
  abandonStart();
  fake.replyTo("sessions.start", { outcome: "failure", reason: "connection_lost" });
  await first;
  source.close();
});

test("stays starting, and listens, until the source lists the session", async () => {
  const { source, listeners } = waitingFor("late");
  await startNewSession(source, request, keepTried);
  expect(getMemory().starting).toBe(true);
  expect(listeners()).toBe(1);
  source.put({ sessions: [session("late", { project: "p1" })] });
  expect(getMemory().starting).toBe(false);
  expect(listeners()).toBe(0);
});

test("a session removed before it is listed ends the start and its listener", async () => {
  const { source, listeners } = waitingFor("late");
  await startNewSession(source, request, keepTried);
  source.remove({ sessions: ["late"] });
  expect(getMemory().starting).toBe(false);
  expect(listeners()).toBe(0);
});

test("abandoning ends the start and its listener, and ignores a later answer", async () => {
  const { source, listeners } = waitingFor("late");
  await startNewSession(source, request, keepTried);
  abandonStart();
  expect(getMemory().starting).toBe(false);
  expect(listeners()).toBe(0);

  let answer: () => void = () => {};
  vi.spyOn(source, "startSession").mockReturnValue(
    new Promise((resolve) => (answer = () => resolve({ outcome: "started", session: "later" }))),
  );
  const pending = startNewSession(source, request, keepTried);
  abandonStart();
  answer();
  await pending;
  expect(getMemory().starting).toBe(false);
  expect(listeners()).toBe(0);
});
