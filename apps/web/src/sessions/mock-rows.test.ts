import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { approvalRequest } from "../test/requests";
import { day, hour, minute, project, session, T0 } from "../test/sessions";
import { noArchived, type SourceChange } from "./data";
import {
  createMockSource,
  maxSessions,
  mockArchivedPageSize,
  sampleAgents,
  type MockOptions,
} from "./mock";
import type { Session } from "./model";
import type { Failure } from "./project-actions";
import { titleRule } from "./project-actions";
import { sampleSet } from "./sample";

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp(sessions: readonly Session[], options: MockOptions = {}) {
  const source = createMockSource({ projects: [project("p1")], sessions }, options);
  const changes: SourceChange[] = [];
  source.subscribe((change) => changes.push(change));
  const get = (id: string) => source.getState()!.sessions.find((entry) => entry.id === id);
  return { source, changes, get };
}

const archived = (
  id: string,
  ago: number,
  fields: Partial<Omit<Session, "state" | "request">> = {},
) => session(id, { archivedAt: T0 - ago, state: "done", ...fields });

const refused = (code: string, message: string) => ({ ok: false, failure: { code, message } });

describe("row actions, as the server does them", () => {
  test("pin and unpin set and clear the pin; pinning an archived session is refused", async () => {
    const { source, get } = setUp([session("a"), archived("z", hour)]);
    await source.pin("a");
    expect(get("a")!.pinnedAt).toBe(T0);
    await source.unpin("a");
    expect(get("a")!.pinnedAt).toBeNull();
    source.put({ sessions: [archived("z", hour)] });
    expect(await source.pin("z")).toEqual(
      refused("session_archived", "The session is archived, so it cannot be pinned"),
    );
  });

  test("snooze checks the time and refuses an archived session; wake clears it", async () => {
    const { source, get } = setUp([session("a"), archived("z", hour)]);
    const window = "A session is snoozed until a time after now and at most 366 days after now";
    expect(await source.snooze("a", T0)).toEqual(refused("invalid_params", window));
    expect(await source.snooze("a", T0 + 367 * day)).toEqual(refused("invalid_params", window));
    expect(await source.snooze("z", T0 + hour)).toEqual(
      refused("session_archived", "The session is archived, so it cannot be snoozed"),
    );
    await source.snooze("a", T0 + hour);
    expect(get("a")!.snoozedUntil).toBe(T0 + hour);
    await source.wake("a");
    expect(get("a")!.snoozedUntil).toBeNull();
  });

  test("archive clears the pin and the snooze, and keeps the session in the state", async () => {
    const { source, get } = setUp([session("a", { pinnedAt: T0 - hour, snoozedUntil: T0 + hour })]);
    expect(await source.archive("a")).toEqual({ ok: true, value: undefined });
    expect(get("a")).toMatchObject({ archivedAt: T0, pinnedAt: null, snoozedUntil: null });
    expect(source.getState()!.archivedCount).toBe(1);
    await source.unarchive("a");
    expect(get("a")!.archivedAt).toBeNull();
    expect(source.getState()!.archivedCount).toBe(0);
  });

  test("archive is refused while a turn runs or the session needs the user", async () => {
    const { source } = setUp([session("w", { state: "working" })]);
    const busy = refused(
      "session_busy",
      "The session is working on a turn, so it cannot be archived until the turn ends",
    );
    expect(await source.archive("w")).toEqual(busy);
    source.play({ session: "w", steps: [{ delay: 0, ask: approvalRequest("r1") }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(source.getState()!.sessions[0]!.state).toBe("needs-you");
    expect(await source.archive("w")).toEqual(busy);
  });

  test(`unarchive and a send to an archived session are refused at ${maxSessions} sessions not archived`, async () => {
    const many = Array.from({ length: maxSessions }, (_, index) => session(`s${index}`));
    const { source } = setUp([...many, archived("z", hour)]);
    source.put({ sessions: [archived("z", hour)] });
    const cap = refused(
      "too_many_sessions",
      "This connection already has 2,000 sessions that are not archived, its most. Archive some to make room.",
    );
    expect(await source.unarchive("z")).toEqual(cap);
    expect(await source.send("z", "Hello", "start")).toEqual(cap);
  });

  test("rename takes the trimmed title, and refuses one the server would", async () => {
    const { source, get } = setUp([session("a")]);
    await source.rename("a", "  New title \n");
    expect(get("a")!.title).toBe("New title");
    expect(await source.rename("a", " \n ")).toEqual(refused("invalid_params", titleRule));
  });

  test("an unknown session is not found, with the server's code", async () => {
    const { source } = setUp([]);
    expect(await source.archive("nope")).toEqual(
      refused("not_found", 'No session has the id "nope"'),
    );
  });
});

describe("read marks", () => {
  const turn = (id: string) => ({
    session: id,
    steps: [
      { delay: 0, state: "working" as const },
      { delay: 10, state: "done" as const },
    ],
  });

  test("a turn's end marks the session unread and wakes it", async () => {
    const { source, get } = setUp([session("a", { snoozedUntil: T0 + hour })]);
    source.play(turn("a"));
    await vi.advanceTimersByTimeAsync(10);
    expect(get("a")).toMatchObject({ state: "done", unread: true, snoozedUntil: null });
  });

  test("needing the user marks the session unread", async () => {
    const { source, get } = setUp([session("a", { state: "working" })]);
    source.play({ session: "a", steps: [{ delay: 0, ask: approvalRequest("r1") }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(get("a")!.unread).toBe(true);
  });

  test("mark seen clears a mark that activity made, and leaves the user's own", async () => {
    const { source, get } = setUp([session("a", { unread: true }), session("b")]);
    await source.markSeen("a");
    expect(get("a")!.unread).toBe(false);
    await source.markUnread("b");
    await source.markSeen("b");
    expect(get("b")!.unread).toBe(true);
    source.play(turn("b"));
    await vi.advanceTimersByTimeAsync(10);
    await source.markSeen("b");
    expect(get("b")!.unread).toBe(true);
    await source.markRead("b");
    expect(get("b")!.unread).toBe(false);
  });

  test("a send marks the session read, wakes it and unarchives it", async () => {
    const { source, get } = setUp([archived("a", hour, { unread: true, snoozedUntil: null })]);
    source.put({ sessions: [archived("a", hour, { unread: true })] });
    await source.markUnread("a");
    expect(await source.send("a", "Hello", "start")).toEqual({ ok: true, value: undefined });
    expect(get("a")).toMatchObject({ unread: false, archivedAt: null, snoozedUntil: null });
  });
});

describe("archived sessions", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      archived(`z${String(index).padStart(2, "0")}`, (index + 1) * minute, {
        title: `Old ${index}`,
      }),
    );

  test("the state holds the sessions not archived, and the count every archived one", () => {
    const { source } = setUp([session("a"), ...many(3)]);
    expect(source.getState()!.sessions.map((entry) => entry.id)).toEqual(["a"]);
    expect(source.getState()!.archivedCount).toBe(3);
    expect(source.getState()!.archived).toEqual(noArchived);
  });

  test("a pull request update keeps an archived session hidden and ignores a removed one", async () => {
    const { source, get } = setUp([session("a"), archived("z", hour)]);
    const summary = { number: 12, state: "open", checks: "none", failed: 0, pending: 0 } as const;
    source.remove({ sessions: ["a"] });
    source.setPullRequest("a", summary);
    source.setPullRequest("z", summary);
    expect(source.getState()!.sessions).toEqual([]);
    source.loadArchived();
    await vi.advanceTimersByTimeAsync(0);
    expect(get("z")?.pullRequest).toEqual(summary);
  });

  test(`pages of ${mockArchivedPageSize}, newest archived first, until the last`, async () => {
    const { source, changes } = setUp(many(mockArchivedPageSize + 5));
    source.loadArchived();
    expect(source.getState()!.archived.loading).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    const first = source.getState()!.archived;
    expect(first).toMatchObject({ loaded: true, more: true, loading: false, failure: null });
    expect(first.sessions.map((entry) => entry.id)).toEqual(
      many(mockArchivedPageSize).map((entry) => entry.id),
    );
    expect(source.getState()!.sessions).toHaveLength(mockArchivedPageSize);
    source.loadArchived();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.getState()!.archived.sessions).toHaveLength(mockArchivedPageSize + 5);
    expect(source.getState()!.archived.more).toBe(false);
    expect(changes.at(-1)!.archived).toBe(source.getState()!.archived);
  });

  test("a session it archives itself is held and appears at the top of the loaded drawer", async () => {
    const { source } = setUp([session("a"), ...many(2)]);
    source.loadArchived();
    await vi.advanceTimersByTimeAsync(0);
    await source.archive("a");
    expect(source.getState()!.archived.sessions.map((entry) => entry.id)).toEqual([
      "a",
      "z00",
      "z01",
    ]);
  });

  test("search finds at most 10 matches, newest archived first, and holds them", async () => {
    const { source } = setUp([session("a", { title: "Old but live" }), ...many(12)]);
    const outcome = await source.searchArchived("old");
    expect(outcome?.ok && outcome.value.map((entry) => entry.id)).toEqual(
      many(10).map((entry) => entry.id),
    );
    expect(source.getState()!.sessions).toHaveLength(11);
  });

  test("the sample set's archived sessions take more than one page", () => {
    const sample = sampleSet(T0);
    const count = sample.sessions.filter((entry) => entry.archivedAt !== null).length;
    expect(count).toBeGreaterThan(mockArchivedPageSize);
  });
});

describe("agents' names", () => {
  test("each session takes its agent's name, or its id when the agent is not listed", () => {
    const { get } = setUp([
      session("a", { agent: "sample-careful", agentName: "" }),
      session("b", { agent: "unlisted", agentName: "" }),
    ]);
    expect(get("a")!.agentName).toBe(sampleAgents[1]!.name);
    expect(get("b")!.agentName).toBe("unlisted");
  });

  test("the agents a test gives name the sessions", () => {
    const { get } = setUp([session("a", { agent: "x" })], {
      agents: [{ ...sampleAgents[0]!, id: "x", name: "Agent X" }],
    });
    expect(get("a")!.agentName).toBe("Agent X");
  });
});

describe("the gate", () => {
  const failure: Failure = { message: "The connection to the server was lost before it answered" };

  test("a failure makes the action fail with it, and changes nothing", async () => {
    const gate = vi.fn(() => failure);
    const { source, get } = setUp([session("a")], { gate });
    expect(await source.pin("a")).toEqual({ ok: false, failure });
    expect(gate).toHaveBeenCalledWith("pin", "a");
    expect(get("a")!.pinnedAt).toBeNull();
    expect(await source.markSeen("a")).toEqual({ ok: false, failure });
    expect(gate).toHaveBeenLastCalledWith("mark seen", "a");
  });

  test("a promise holds the action until it settles", async () => {
    let release: (refused: Failure | undefined) => void = () => {};
    const gate = () => new Promise<Failure | undefined>((resolve) => (release = resolve));
    const { source, get } = setUp([session("a")], { gate });
    const outcome = source.archive("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(get("a")!.archivedAt).toBeNull();
    release(undefined);
    expect(await outcome).toEqual({ ok: true, value: undefined });
    expect(get("a")!.archivedAt).toBe(T0);
  });

  test("a failed load is the list's failure, and a failed search gives the failure", async () => {
    const gate = vi.fn((action: string) => (action === "mark seen" ? undefined : failure));
    const { source } = setUp([archived("z", hour)], { gate });
    source.loadArchived();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.getState()!.archived).toMatchObject({ loading: false, loaded: false, failure });
    expect(gate).toHaveBeenCalledWith("load archived", null);
    expect(await source.searchArchived("z")).toEqual({ ok: false, failure });
    expect(gate).toHaveBeenLastCalledWith("search archived", null);
  });
});
