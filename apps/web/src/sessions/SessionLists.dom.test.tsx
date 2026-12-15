import { setRowIcon } from "./row-icon";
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

function titles(name: string) {
  return within(list(name))
    .getAllByRole("button", { name: /, / })
    .map((row) => row.getAttribute("aria-label")!.split(", ")[0]);
}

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
    for (const [state, checks, failed, pending, words] of [
      ["open", "none", 0, 0, "no checks"],
      ["draft", "pending", 0, 1, "1 check pending"],
      ["open", "pending", 0, 99_999, "99999 checks pending"],
      ["open", "failed", 1, 0, "1 check failed"],
      ["draft", "failed", 99_999, 0, "99999 checks failed"],
      ["open", "passed", 0, 0, "checks passed"],
      ["merged", "passed", 0, 0, "checks passed"],
      ["closed", "failed", 2, 0, "2 checks failed"],
    ] as const) {
      act(() => source.setPullRequest("a", { number: 12, state, checks, failed, pending }));
      const description = `pull request 12, ${state}, ${words}`;
      const button = screen.getByRole("button", { name, description });
      expect(button.getAttribute("aria-describedby")).toBeTruthy();
      const badge = within(button).getByText("#12");
      expect(badge.querySelector(`[data-icon="${state}"]`)).toBeTruthy();
      expect(badge.title).toBe(description);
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

  test("the agent shows as its icon, with its name in the tooltip and the row's name", () => {
    setRowIcon("agent");
    start([session("a", { title: "Row", state: "done" })]);
    const agent = row("Row").querySelector<HTMLElement>("[data-agent]")!;
    expect(agent.title).toBe("Sample agent");
    expect(agent.textContent).toBe("");
    expect(row("Row").getAttribute("aria-label")).toBe("Row, whaleshark, Sample agent, Done");
  });

  test("a title with U+202E is drawn as it is inside an isolate, apart from the rest of the row", () => {
    const title = "\u202eevil title";
    start([session("a", { title, project: "p2", agent: "Agent", lastActivity: T0 - 5 * minute })]);
    const element = screen.getByRole("button", { name: /evil title/ });
    const isolate = element.querySelector("bdi")!;
    expect(isolate.textContent).toBe(title);
    for (const text of ["api-gateway", "5m", "Idle"]) {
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
    for (const [title, kind] of [
      ["N1", "Approval"],
      ["N2", "Question"],
      ["N3", "Secret"],
      ["N4", "Trust"],
    ] as const) {
      expect(within(row(title)).getByText("Needs you").title).toBe(`Needs you: ${kind}`);
      expect(row(title).querySelector('[data-icon="needs-you"]')).toBeTruthy();
    }
    for (const [title, text, icon] of [
      ["W", "Running", "working"],
      ["E", "Error", "error"],
      ["D", "Done", "done"],
      ["S", "Stopped", "stopped"],
      ["I", "Idle", "idle"],
    ] as const) {
      expect(row(title).textContent).toContain(text);
      expect(row(title).querySelector(`[data-icon="${icon}"]`)).toBeTruthy();
    }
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
  test("a session that needs the user stays among the others, and loses its mark once answered", () => {
    const { source } = start([
      session("c", { title: "Calm", lastActivity: T0 }),
      needing("a", "question", T0 - minute, { title: "Asking", lastActivity: T0 - minute }),
      session("b", { title: "Older", lastActivity: T0 - hour }),
    ]);
    expect(titles("Sessions")).toEqual(["Calm", "Asking", "Older"]);
    expect(within(sidebar()).getAllByText("Needs you")).toHaveLength(1);
    act(() =>
      source.put({ sessions: [session("a", { title: "Asking", lastActivity: T0 - minute })] }),
    );
    expect(titles("Sessions")).toEqual(["Calm", "Asking", "Older"]);
    expect(within(sidebar()).queryByText("Needs you")).toBeNull();
  });

  test("Sessions has pinned sessions first", () => {
    start([
      session("a", { title: "Recent", lastActivity: T0 - minute }),
      session("b", { title: "Pinned", pinnedAt: T0 - hour, lastActivity: T0 - day }),
      session("c", { title: "Older", lastActivity: T0 - hour }),
    ]);
    expect(titles("Sessions")).toEqual(["Pinned", "Recent", "Older"]);
  });

  test("an empty source shows no list and no drawers", () => {
    start([]);
    expect(queryList("Sessions")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Archived/ })).toBeNull();
  });

  test("a source that has delivered nothing shows no list", () => {
    const source = {
      ...createMockSource({ projects: [], sessions: [] }),
      getState: () => undefined,
    };
    renderApp({ source });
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
  test("a pinned session keeps its place while it needs the user", () => {
    const pinned = { title: "Pinned", pinnedAt: T0 - hour, lastActivity: T0 - day };
    const { source } = start([
      session("a", { title: "Top", lastActivity: T0 - minute }),
      session("b", pinned),
    ]);
    act(() => source.put({ sessions: [needing("b", "secret", T0, pinned)] }));
    expect(titles("Sessions")).toEqual(["Pinned", "Top"]);
    expect(row("Pinned").textContent).toContain("Needs you");
    act(() => source.put({ sessions: [session("b", pinned)] }));
    expect(titles("Sessions")).toEqual(["Pinned", "Top"]);
    expect(row("Pinned").textContent).not.toContain("Needs you");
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
    expect(row("Two").textContent).toContain("Running");
  });

  test("a snoozed session that needs the user shows among the sessions", () => {
    const { source } = start([session("a", { title: "Asleep", snoozedUntil: T0 + hour })]);
    act(() =>
      source.put({
        sessions: [needing("a", "question", T0, { title: "Asleep", snoozedUntil: T0 + hour })],
      }),
    );
    expect(titles("Sessions")).toEqual(["Asleep"]);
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
      session("b"),
      session("c", { snoozedUntil: T0 + hour }),
      session("d", { archivedAt: T0 }),
    ]);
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
    expect(within(button).getByText("#12").title).toBe("pull request 12, open, no checks" + suffix);
  }
});
