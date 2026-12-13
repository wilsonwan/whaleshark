import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { renderApp } from "../test/app";
import { day, hour, minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import { createMockSource } from "./mock";
import type { Session } from "./model";

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function start(sessions: Session[], options: Parameters<typeof renderApp>[0] = {}) {
  const source = createMockSource({ projects, sessions });
  return { ...renderApp({ source, ...options }), source };
}

const list = (name: string) => screen.getByRole("list", { name });
const queryList = (name: string) => screen.queryByRole("list", { name });

/** The rows of a list, by title. */
function titles(name: string) {
  return within(list(name))
    .getAllByRole("button")
    .map((row) => row.getAttribute("aria-label")!.split(", ")[0]);
}

/** A session row, by the start of its accessible name. */
function row(title: string) {
  return screen.getByRole("button", { name: new RegExp(`^${title},`) });
}

function sidebar() {
  return screen.getByRole("complementary", { name: "Sidebar" });
}

describe("rows", () => {
  test("show the title, time, project and state", () => {
    start([session("a", { title: "Fix the build", project: "p2", lastActivity: T0 - 5 * minute })]);
    const fix = row("Fix the build");
    expect(fix.textContent).toContain("Fix the build");
    expect(fix.textContent).toContain("5m");
    expect(fix.textContent).toContain("api-gateway");
    expect(fix.textContent).toContain("Idle");
  });

  test("the pull request badge describes changes without changing the row name", () => {
    const { source } = start([session("a", { title: "Fix", unread: true, pinnedAt: T0 })]);
    const name = "Fix, whaleshark, Sample agent, Idle, unread, pinned";
    for (const [state, checks, failed, pending, words, icon] of [
      ["open", "none", 0, 0, "no checks", "none"],
      ["draft", "pending", 0, 1, "1 check pending", "pending"],
      ["open", "pending", 0, 99_999, "99999 checks pending", "pending"],
      ["open", "failed", 1, 0, "1 check failed", "failed"],
      ["draft", "failed", 99_999, 0, "99999 checks failed", "failed"],
      ["open", "passed", 0, 0, "checks passed", "passed"],
      ["merged", "passed", 0, 0, "checks passed", "merged"],
      ["closed", "failed", 2, 0, "2 checks failed", "closed"],
    ] as const) {
      act(() => source.setPullRequest("a", { number: 12, state, checks, failed, pending }));
      const description = `pull request 12, ${state}, ${words}`;
      const button = screen.getByRole("button", { name, description });
      expect(button.getAttribute("aria-describedby")).toBeTruthy();
      expect(within(button).getByText("#12").querySelector(`[data-icon="${icon}"]`)).toBeTruthy();
    }
    act(() => source.setPullRequest("a", null));
    const plain = screen.getByRole("button", { name });
    expect(plain.getAttribute("aria-describedby")).toBeNull();
    expect(within(plain).queryByText("#12")).toBeNull();
  });

  test("an empty title shows New session, muted", () => {
    start([session("a", { title: "" })]);
    const empty = row("New session");
    const title = within(empty).getByText("New session").closest(".truncate")!;
    expect(title.className).toContain("text-muted");
  });

  test("an unread session has the dot, and a pinned one the pin", () => {
    start([
      session("a", { title: "Plain" }),
      session("b", { title: "Unread", unread: true }),
      session("c", { title: "Pinned", pinnedAt: T0 }),
    ]);
    expect(row("Plain").querySelector("[data-unread]")).toBeNull();
    expect(row("Plain").querySelector("[data-pinned]")).toBeNull();
    expect(row("Unread").querySelector("[data-unread]")).toBeTruthy();
    expect(row("Pinned").querySelector("[data-pinned]")).toBeTruthy();
  });

  test("the second line shows the agent's name, or its id when unlisted, after the project's badge", () => {
    start([session("a", { title: "Row", project: "p2", agent: "Claude Code", state: "done" })]);
    const second = row("Row").children[1]!;
    const agent = second.querySelector<HTMLElement>("[data-agent]")!;
    expect(agent.textContent).toBe("Claude Code");
    expect(agent.className).toContain("text-meta");
    expect(agent.className).toContain("text-subtle");
    expect(second.textContent).toBe("api-gatewayClaude CodeDone");
  });

  test("a long agent name is cut, and gives way before the project's badge", () => {
    start([session("a", { title: "Row", agent: "x".repeat(300) })]);
    const agent = row("Row").querySelector<HTMLElement>("[data-agent]")!;
    expect(agent.textContent).toBe(`${"x".repeat(100)}…`);
    expect(agent.className).toContain("truncate");
    expect(agent.className).toContain("shrink-[1000]");
    expect(agent.previousElementSibling!.className).not.toContain("shrink-");
  });

  test("a hidden character in an agent's name is shown by its code point", () => {
    start([session("a", { title: "Row", agent: "agent\u202e" })]);
    const agent = row("Row").querySelector("[data-agent]")!;
    expect(
      agent.querySelector("[data-hidden-character]")?.getAttribute("data-hidden-character"),
    ).toBe("U+202E");
  });

  test("a title with U+202E is drawn as it is inside an isolate, apart from the rest of the row", () => {
    const title = "\u202eevil title";
    start([session("a", { title, project: "p2", agent: "Agent", lastActivity: T0 - 5 * minute })]);
    const element = screen.getByRole("button", { name: /evil title/ });
    const isolate = element.querySelector("bdi")!;
    expect(isolate.textContent).toBe(title);
    for (const text of ["api-gateway", "Agent", "5m", "Idle"]) {
      expect(within(element).getByText(text).closest("bdi")).toBeNull();
    }
  });

  test("a very long title is bounded in the row", () => {
    start([session("a", { title: "y".repeat(500) })]);
    const isolate = screen.getByRole("button", { name: /^y+,/ }).querySelector("bdi")!;
    expect(isolate.textContent).toBe(`${"y".repeat(200)}…`);
  });

  test("a project the source does not list shows Unknown project", () => {
    start([session("a", { title: "Lost", project: "gone" })]);
    expect(row("Lost").textContent).toContain("Unknown project");
  });

  test("each state has its display", () => {
    start([
      needing("n1", "approval", T0, { title: "N1" }),
      needing("n2", "question", T0, { title: "N2" }),
      needing("n3", "secret", T0, { title: "N3" }),
      needing("n4", "trust", T0, { title: "N4" }),
      session("w", { title: "W", state: "working" }),
      session("e", { title: "E", state: "error" }),
      session("d", { title: "D", state: "done" }),
      session("s", { title: "S", state: "stopped" }),
      session("i", { title: "I", state: "idle" }),
    ]);
    expect(row("N1").textContent).toContain("Approval");
    expect(row("N2").textContent).toContain("Question");
    expect(row("N3").textContent).toContain("Secret");
    expect(row("N4").textContent).toContain("Trust");
    for (const [title, text, icon] of [
      ["W", "Working", "working"],
      ["E", "Error", "error"],
      ["D", "Done", "done"],
      ["S", "Stopped", "stopped"],
    ] as const) {
      expect(row(title).textContent).toContain(text);
      expect(row(title).querySelector(`[data-icon="${icon}"]`)).toBeTruthy();
    }
    expect(row("W").querySelector('[data-icon="working"]')!.getAttribute("class")).toContain(
      "animate-spin",
    );
    expect(row("I").textContent).toContain("Idle");
    expect(row("I").querySelector("[data-icon]")).toBeNull();
  });

  test("show the time since last activity, which updates every minute", () => {
    start([
      session("a", { title: "Fresh", lastActivity: T0 - 30_000 }),
      session("b", { title: "Hours", lastActivity: T0 - 3 * hour }),
      session("c", { title: "Days", lastActivity: T0 - 2 * day }),
      session("d", { title: "Old", lastActivity: T0 - 10 * day }),
    ]);
    expect(row("Fresh").textContent).toContain("now");
    expect(row("Hours").textContent).toContain("3h");
    expect(row("Days").textContent).toContain("2d");
    expect(row("Old").textContent).toContain("8 Mar");
    act(() => {
      vi.advanceTimersByTime(minute);
    });
    expect(row("Fresh").textContent).toContain("1m");
  });

  test("snoozed rows show when they wake, archived rows how long ago they were archived", async () => {
    const { user } = start([
      session("a", { title: "Tonight", snoozedUntil: new Date(2026, 2, 18, 18).getTime() }),
      session("b", { title: "Monday", snoozedUntil: new Date(2026, 2, 23, 9).getTime() }),
      session("c", { title: "Gone", archivedAt: T0 - 2 * hour, lastActivity: T0 - 5 * day }),
    ]);
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    expect(row("Tonight").textContent).toContain("until 18:00");
    expect(row("Monday").textContent).toContain("until Mon 09:00");
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    expect(row("Gone").textContent).toContain("2h");
  });
});

describe("sidebar", () => {
  test("Needs you shows its count, ordered by request time, and is hidden when empty", () => {
    const { source } = start([
      needing("a", "question", T0 - minute, { title: "Later" }),
      needing("b", "approval", T0 - hour, { title: "Earlier" }),
      session("c", { title: "Calm" }),
    ]);
    const block = list("Needs you").closest("section")!;
    expect(within(block).getByText("Needs you")).toBeTruthy();
    expect(within(block).getByText("2")).toBeTruthy();
    expect(titles("Needs you")).toEqual(["Earlier", "Later"]);
    act(() => source.put({ sessions: [session("a", { title: "Later" })] }));
    expect(within(block).getByText("1")).toBeTruthy();
    act(() => source.put({ sessions: [session("b", { title: "Earlier" })] }));
    expect(queryList("Needs you")).toBeNull();
    expect(screen.queryByText("Needs you")).toBeNull();
  });

  test("Sessions has pinned sessions first, and its header is hidden when it is empty", () => {
    start([
      session("a", { title: "Recent", lastActivity: T0 - minute }),
      session("b", { title: "Pinned", pinnedAt: T0 - hour, lastActivity: T0 - day }),
      session("c", { title: "Older", lastActivity: T0 - hour }),
    ]);
    expect(within(sidebar()).getByText("Sessions")).toBeTruthy();
    expect(titles("Sessions")).toEqual(["Pinned", "Recent", "Older"]);
  });

  test("the Sessions header is hidden when only other lists have sessions", () => {
    start([needing("a", "approval", T0, { title: "Waiting" })]);
    expect(queryList("Sessions")).toBeNull();
    expect(within(sidebar()).queryByText("Sessions")).toBeNull();
  });

  test("an empty source shows No sessions yet, and no drawers", () => {
    start([]);
    expect(within(sidebar()).getByText("No sessions yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Archived/ })).toBeNull();
  });

  test("a source that has delivered nothing shows an empty list area with no text", () => {
    const source = {
      ...createMockSource({ projects: [], sessions: [] }),
      getState: () => undefined,
    };
    renderApp({ source });
    expect(within(sidebar()).queryByText("No sessions yet")).toBeNull();
    expect(screen.queryAllByRole("list")).toEqual([]);
  });

  test("a drawer is hidden when it has no sessions", () => {
    start([session("a", { snoozedUntil: T0 + hour })]);
    expect(screen.getByRole("button", { name: /^Snoozed/ }).textContent).toContain("1");
    expect(screen.queryByRole("button", { name: /^Archived/ })).toBeNull();
  });

  test("drawers open and close, one at a time, and are kept in storage", async () => {
    const { user } = start([
      session("a", { title: "Asleep", snoozedUntil: T0 + hour }),
      session("b", { title: "Old", archivedAt: T0 - hour }),
    ]);
    const snoozed = screen.getByRole("button", { name: /^Snoozed/ });
    const archived = screen.getByRole("button", { name: /^Archived/ });
    expect(snoozed.getAttribute("aria-expanded")).toBe("false");
    expect(queryList("Snoozed")).toBeNull();
    await user.click(snoozed);
    expect(snoozed.getAttribute("aria-expanded")).toBe("true");
    expect(titles("Snoozed")).toEqual(["Asleep"]);
    const controlled = document.getElementById(snoozed.getAttribute("aria-controls")!);
    expect(controlled?.contains(list("Snoozed"))).toBe(true);
    await user.click(archived);
    expect(archived.getAttribute("aria-expanded")).toBe("true");
    expect(snoozed.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(queryList("Snoozed")).toBeNull());
    expect(titles("Archived")).toEqual(["Old"]);
    expect(JSON.parse(localStorage.getItem(layoutStorageKey)!).drawer).toBe("archived");
    archived.focus();
    await user.keyboard("{Enter}");
    expect(archived.getAttribute("aria-expanded")).toBe("false");
    await user.keyboard(" ");
    expect(archived.getAttribute("aria-expanded")).toBe("true");
    await user.click(archived);
    expect(getLayout().state.drawer).toBeNull();
  });

  test("the open drawer is restored at start", () => {
    localStorage.setItem(layoutStorageKey, JSON.stringify({ drawer: "snoozed" }));
    start([session("a", { title: "Asleep", snoozedUntil: T0 + hour })]);
    expect(titles("Snoozed")).toEqual(["Asleep"]);
  });

  test("a bad stored drawer, or storage that throws, starts with both closed", () => {
    localStorage.setItem(layoutStorageKey, JSON.stringify({ drawer: "everything" }));
    start([session("a", { snoozedUntil: T0 + hour })]);
    expect(screen.getByRole("button", { name: /^Snoozed/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  test("storage that throws starts with both drawers closed", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => start([session("a", { archivedAt: T0 })])).not.toThrow();
    expect(screen.getByRole("button", { name: /^Archived/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });
});

describe("live changes", () => {
  test("a session moves into Needs you and back to its place", () => {
    const { source } = start([
      session("a", { title: "Top", lastActivity: T0 - minute }),
      session("b", { title: "Pinned", pinnedAt: T0 - hour, lastActivity: T0 - day }),
    ]);
    expect(queryList("Needs you")).toBeNull();
    act(() =>
      source.put({
        sessions: [needing("b", "secret", T0, { title: "Pinned", pinnedAt: T0 - hour })],
      }),
    );
    expect(titles("Needs you")).toEqual(["Pinned"]);
    expect(titles("Sessions")).toEqual(["Top"]);
    act(() =>
      source.put({
        sessions: [session("b", { title: "Pinned", pinnedAt: T0 - hour, lastActivity: T0 - day })],
      }),
    );
    expect(queryList("Needs you")).toBeNull();
    expect(titles("Sessions")).toEqual(["Pinned", "Top"]);
  });

  test("a change of state changes the row's text, not its place", () => {
    const { source } = start([
      session("a", { title: "One", lastActivity: T0 - minute }),
      session("b", { title: "Two", lastActivity: T0 - 2 * minute }),
    ]);
    act(() =>
      source.put({
        sessions: [session("b", { title: "Two", lastActivity: T0 - 2 * minute, state: "working" })],
      }),
    );
    expect(titles("Sessions")).toEqual(["One", "Two"]);
    expect(row("Two").textContent).toContain("Working");
  });

  test("a snoozed session that needs the user shows in Needs you", () => {
    const { source } = start([session("a", { title: "Asleep", snoozedUntil: T0 + hour })]);
    act(() =>
      source.put({
        sessions: [needing("a", "question", T0, { title: "Asleep", snoozedUntil: T0 + hour })],
      }),
    );
    expect(titles("Needs you")).toEqual(["Asleep"]);
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
  });

  test("a snoozed session returns to Sessions within a minute of its wake time", () => {
    start([
      session("a", { title: "Asleep", snoozedUntil: T0 + 2 * minute, lastActivity: T0 - hour }),
      session("b", { title: "Newer", lastActivity: T0 - minute }),
      session("c", { title: "Older", lastActivity: T0 - day }),
    ]);
    expect(titles("Sessions")).toEqual(["Newer", "Older"]);
    act(() => {
      vi.advanceTimersByTime(2 * minute);
    });
    expect(titles("Sessions")).toEqual(["Newer", "Asleep", "Older"]);
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
  });

  test("a pinned snoozed session wakes among the pinned ones", () => {
    start([
      session("a", { title: "Asleep", snoozedUntil: T0 + minute, pinnedAt: T0 - hour }),
      session("b", { title: "Pinned", pinnedAt: T0 - day }),
      session("c", { title: "Plain", lastActivity: T0 }),
    ]);
    act(() => {
      vi.advanceTimersByTime(minute);
    });
    expect(titles("Sessions")).toEqual(["Asleep", "Pinned", "Plain"]);
  });

  test("a renamed or removed session updates its row", () => {
    const { source } = start([session("a", { title: "Before" }), session("b", { title: "Other" })]);
    act(() => source.put({ sessions: [session("a", { title: "After" })] }));
    expect(titles("Sessions")).toEqual(["After", "Other"]);
    act(() => source.remove({ sessions: ["a"] }));
    expect(titles("Sessions")).toEqual(["Other"]);
  });
});

describe("accessibility", () => {
  test("a row's name holds the title, project, agent, state, unread and pinned", () => {
    start([
      session("a", { title: "Plain", project: "p2", state: "done" }),
      session("b", { title: "Both", unread: true, pinnedAt: T0 }),
      needing("c", "trust", T0, { title: "Asking" }),
    ]);
    expect(row("Plain").getAttribute("aria-label")).toBe("Plain, api-gateway, Sample agent, Done");
    expect(row("Both").getAttribute("aria-label")).toBe(
      "Both, whaleshark, Sample agent, Idle, unread, pinned",
    );
    expect(row("Asking").getAttribute("aria-label")).toBe(
      "Asking, whaleshark, Sample agent, Needs you: Trust",
    );
  });

  test("each list has its name", async () => {
    const { user } = start([
      needing("a", "approval", T0),
      session("b"),
      session("c", { snoozedUntil: T0 + hour }),
      session("d", { archivedAt: T0 }),
    ]);
    expect(list("Needs you")).toBeTruthy();
    expect(list("Sessions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    expect(list("Snoozed")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    expect(list("Archived")).toBeTruthy();
  });
});

test("a watch mark changes the pull request description alone", () => {
  const { source } = start([session("a", { title: "Fix" })]);
  for (const [state, suffix] of [
    ["on", ", watched"],
    ["paused", ", watch paused"],
    ["stopped", ""],
    [null, ""],
  ] as const) {
    act(() =>
      source.setPullRequest("a", {
        number: 12,
        state: "open",
        checks: "none",
        pending: 0,
        failed: 0,
        watch: state ? { state, wakes: 0 } : null,
      }),
    );
    const button = screen.getByRole("button", {
      name: "Fix, whaleshark, Sample agent, Idle",
      description: "pull request 12, open, no checks" + suffix,
    });
    expect(!!button.querySelector('[data-icon="watched"]')).toBe(!!suffix);
  }
});
