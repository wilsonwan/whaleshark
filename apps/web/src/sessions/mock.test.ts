import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { day, hour, minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import type { SourceChange } from "./data";
import { createMockSource } from "./mock";
import { requestKinds, sectionOf, sessionStates, type Session } from "./model";
import { sampleSet } from "./sample";

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
});

function setUp(start: Session = session("a", { pinnedAt: T0 - hour, snoozedUntil: T0 + hour })) {
  const source = createMockSource({ projects: [project("p1")], sessions: [start] });
  const changes: SourceChange[] = [];
  source.subscribe((change) => changes.push(change));
  const latest = () => source.getState()!.sessions.find((entry) => entry.id === start.id)!;
  return { source, changes, latest, start };
}

describe("mock source", () => {
  test("delivers its sample set as it is made", () => {
    const sample = { projects: [project("p1")], sessions: [session("a")] };
    expect(createMockSource(sample).getState()).toEqual(sample);
  });

  test.each([
    ["pin", (s: Session) => ({ ...s, pinnedAt: T0 })],
    ["unpin", (s: Session) => ({ ...s, pinnedAt: null })],
    ["wake", (s: Session) => ({ ...s, snoozedUntil: null })],
    ["unarchive", (s: Session) => ({ ...s, archivedAt: null })],
    ["markRead", (s: Session) => ({ ...s, unread: false })],
    ["markUnread", (s: Session) => ({ ...s, unread: true })],
    ["archive", (s: Session) => ({ ...s, archivedAt: T0, pinnedAt: null, snoozedUntil: null })],
  ] as const)("%s has its effect and reports the whole session", async (action, effect) => {
    const start = session("a", {
      pinnedAt: T0 - hour,
      snoozedUntil: T0 + hour,
      archivedAt: T0 - minute,
      unread: true,
    });
    const { source, changes, latest } = setUp(
      action === "markUnread" ? { ...start, unread: false } : start,
    );
    const before = latest();
    await source[action]("a");
    expect(latest()).toEqual(effect(before));
    expect(changes).toEqual([
      { projects: [], sessions: [latest()], removedProjects: [], removedSessions: [] },
    ]);
  });

  test("rename sets the trimmed text", async () => {
    const { source, changes, latest } = setUp();
    await source.rename("a", "  New name \n");
    expect(latest().title).toBe("New name");
    expect(changes[0]!.sessions).toEqual([latest()]);
  });

  test("snooze sets the time it wakes", async () => {
    const { source, latest } = setUp(session("a"));
    await source.snooze("a", T0 + 3 * hour);
    expect(latest().snoozedUntil).toBe(T0 + 3 * hour);
  });

  test("an action on an unknown session changes nothing", async () => {
    const { source, changes } = setUp();
    await source.pin("nope");
    expect(changes).toEqual([]);
  });

  test("put and remove change whole entities and notify subscribers", () => {
    const { source, changes } = setUp();
    const changed = needing("a", "secret", T0);
    source.put({ sessions: [changed, session("b")], projects: [project("p2")] });
    expect(source.getState()!.sessions).toEqual([changed, session("b")]);
    expect(source.getState()!.projects.map((entry) => entry.id)).toEqual(["p1", "p2"]);
    source.remove({ sessions: ["a"], projects: ["p1"] });
    expect(source.getState()!.sessions).toEqual([session("b")]);
    expect(changes.at(-1)).toEqual({
      projects: [],
      sessions: [],
      removedProjects: ["p1"],
      removedSessions: ["a"],
    });
  });

  test("an unsubscribed listener hears nothing more", async () => {
    const source = createMockSource({ projects: [], sessions: [session("a")] });
    const listener = vi.fn();
    source.subscribe(listener)();
    await source.pin("a");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("the sample set", () => {
  const { projects, sessions } = sampleSet(T0);

  test("has three projects, one of them with no sessions", () => {
    expect(projects.length).toBeGreaterThanOrEqual(3);
    expect(projects.some((entry) => !sessions.some((s) => s.project === entry.id))).toBe(true);
  });

  test("has at least 25 sessions with unique ids", () => {
    expect(sessions.length).toBeGreaterThanOrEqual(25);
    expect(new Set(sessions.map((entry) => entry.id)).size).toBe(sessions.length);
  });

  test("has every state, every request kind and unread sessions", () => {
    expect(new Set(sessions.map((entry) => entry.state))).toEqual(new Set(sessionStates));
    const kinds = sessions.flatMap((entry) =>
      entry.state === "needs-you" ? [entry.request.kind] : [],
    );
    expect(new Set(kinds)).toEqual(new Set(requestKinds));
    expect(sessions.filter((entry) => entry.unread).length).toBeGreaterThanOrEqual(2);
  });

  test("has two pinned and two snoozed sessions, one waking a few minutes after start", () => {
    const placed = (section: string) => sessions.filter((s) => sectionOf(s, T0) === section);
    expect(sessions.filter((entry) => entry.pinnedAt !== null).length).toBeGreaterThanOrEqual(2);
    expect(
      placed("sessions").filter((entry) => entry.pinnedAt !== null).length,
    ).toBeGreaterThanOrEqual(2);
    const snoozed = placed("snoozed");
    expect(snoozed.length).toBeGreaterThanOrEqual(2);
    expect(
      snoozed.some(
        (entry) => entry.snoozedUntil! - T0 > 0 && entry.snoozedUntil! - T0 <= 10 * minute,
      ),
    ).toBe(true);
    expect(placed("archived").length).toBeGreaterThanOrEqual(8);
  });

  test("has one session with an empty title and one title long enough to be cut", () => {
    expect(sessions.filter((entry) => entry.title === "")).toHaveLength(1);
    expect(sessions.some((entry) => entry.title.length > 80)).toBe(true);
  });

  test("has its times relative to the start", () => {
    const later = sampleSet(T0 + day);
    expect(later.sessions[0]!.lastActivity - sessions[0]!.lastActivity).toBe(day);
  });

  test("has the row the desktop smoke check waits for", () => {
    expect(sessions.some((entry) => entry.title === "Release checklist v0.0.1")).toBe(true);
  });

  test("every session belongs to a listed project", () => {
    const ids = new Set(projects.map((entry) => entry.id));
    expect(sessions.every((entry) => ids.has(entry.project))).toBe(true);
  });
});
