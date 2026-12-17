import claude from "@lobehub/icons-static-svg/icons/claude-color.svg";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { maxTitleLength } from "@whaleshark/protocol";
import { newSessionView, renderApp } from "../test/app";
import { connectedState } from "../test/server";
import { day, hour, minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import { noticeTime } from "./ActionNotice";
import type { RowAction, SessionSource, SourceMachine, SourceState } from "./data";
import { linkIssue, rememberIssue } from "./issue-link";
import { createMockSource, mockArchivedPageSize, type MockOptions } from "./mock";
import type { Session } from "./model";
import type { Failure } from "./project-actions";
import { setRowIcon } from "./row-icon";
import { setSidebarGrouping } from "./sidebar-grouping";

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function start(sessions: Session[], options: MockOptions = {}) {
  const source = createMockSource({ projects, sessions }, options);
  return { ...renderApp({ source }), source };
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
  test("show the title, time, project and state, with all but the time in the row's name", () => {
    start([
      session("a", { title: "Fix the build", project: "p2", lastActivity: T0 - 5 * minute }),
      session("b", { title: "Both", unread: true, pinnedAt: T0 }),
      needing("c", "trust", T0, { title: "Asking" }),
      session("d", { title: "", state: "done" }),
      session("e", { title: "Lost", project: "gone" }),
    ]);
    const fix = row("Fix the build");
    expect(fix.textContent).toContain("Fix the build");
    expect(fix.textContent).toContain("5m");
    expect(fix.textContent).toContain("api-gateway");
    expect(fix.textContent).toContain("Idle");
    expect(fix.getAttribute("aria-label")).toBe("Fix the build, api-gateway, Sample agent, Idle");
    expect(row("Both").getAttribute("aria-label")).toBe(
      "Both, whaleshark, Sample agent, Idle, unread, pinned",
    );
    expect(row("Asking").getAttribute("aria-label")).toBe(
      "Asking, whaleshark, Sample agent, Needs you: Trust",
    );
    expect(row("New session").getAttribute("aria-label")).toBe(
      "New session, whaleshark, Sample agent, Done",
    );
    expect(row("Lost").textContent).toContain("Unknown project");
  });

  test("the pull request badge and its watch mark describe changes without changing the row name", () => {
    const { source } = start([session("a", { title: "Fix", unread: true, pinnedAt: T0 })]);
    const name = "Fix, whaleshark, Sample agent, Idle, unread, pinned";
    for (const [state, checks, failed, pending, words] of [
      ["open", "none", 0, 0, "no checks"],
      ["draft", "pending", 0, 1, "1 check pending"],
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
    for (const [state, suffix] of [
      ["on", ", watched"],
      ["stopped", ""],
    ] as const) {
      act(() =>
        source.setPullRequest("a", {
          number: 12,
          state: "open",
          checks: "none",
          pending: 0,
          failed: 0,
          watch: { state, wakes: 0 },
        }),
      );
      const description = "pull request 12, open, no checks" + suffix;
      const button = screen.getByRole("button", { name, description });
      expect(within(button).getByText("#12").title).toBe(description);
    }
    act(() => source.setPullRequest("a", null));
    const plain = screen.getByRole("button", { name });
    expect(plain.getAttribute("aria-describedby")).toBeNull();
    expect(within(plain).queryByText("#12")).toBeNull();
  });

  test("a title with U+202E is drawn as it is inside an isolate, apart from the rest of the row, and a very long one is bounded", () => {
    const title = "\u202eevil title";
    start([
      session("a", { title, project: "p2", agent: "Agent", lastActivity: T0 - 5 * minute }),
      session("b", { title: "y".repeat(500) }),
    ]);
    const element = screen.getByRole("button", { name: /evil title/ });
    const isolate = element.querySelector("bdi")!;
    expect(isolate.textContent).toBe(title);
    for (const text of ["api-gateway", "5m", "Idle"]) {
      expect(within(element).getByText(text).closest("bdi")).toBeNull();
    }
    const long = screen.getByRole("button", { name: /^y+,/ }).querySelector("bdi")!;
    expect(long.textContent).toBe(`${"y".repeat(200)}…`);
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

  test("an empty source shows no list and no drawers", () => {
    start([]);
    expect(queryList("Sessions")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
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
});

describe("live changes", () => {
  test("a change of state changes the row's text, not its place, and a renamed or removed session updates its row", () => {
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
    act(() =>
      source.put({ sessions: [session("a", { title: "After", lastActivity: T0 - minute })] }),
    );
    expect(titles("Sessions")).toEqual(["After", "Two"]);
    act(() => source.remove({ sessions: ["a"] }));
    expect(titles("Sessions")).toEqual(["Two"]);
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

  test("a snoozed session returns to Sessions within a minute of its wake time, a pinned one among the pinned ones", () => {
    start([
      session("a", { title: "Asleep", snoozedUntil: T0 + 2 * minute, lastActivity: T0 - hour }),
      session("b", { title: "Newer", lastActivity: T0 - minute }),
      session("c", { title: "Older", lastActivity: T0 - day }),
      session("d", { title: "Napping", snoozedUntil: T0 + minute, pinnedAt: T0 - hour }),
      session("e", { title: "Pinned", pinnedAt: T0 - day, lastActivity: T0 - 2 * day }),
    ]);
    expect(titles("Sessions")).toEqual(["Pinned", "Newer", "Older"]);
    act(() => {
      vi.advanceTimersByTime(2 * minute);
    });
    expect(titles("Sessions")).toEqual(["Napping", "Pinned", "Newer", "Asleep", "Older"]);
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
  });
});

describe("the Archived drawer", () => {
  let observers: Array<{ target: Element; show: (shown?: boolean) => void; live: boolean }> = [];

  beforeEach(() => {
    useFakeClock();
    observers = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        entry: { target: Element; show: (shown?: boolean) => void; live: boolean } | null = null;
        callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          const entry = {
            target,
            live: true,
            show: (shown = true) =>
              entry.live &&
              this.callback(
                [{ isIntersecting: shown, target } as IntersectionObserverEntry],
                this as unknown as IntersectionObserver,
              ),
          };
          this.entry = entry;
          observers.push(entry);
        }
        disconnect() {
          if (this.entry) this.entry.live = false;
        }
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function archivedSessions(count: number): Session[] {
    return Array.from({ length: count }, (_, index) =>
      session(`x${String(index).padStart(3, "0")}`, {
        title: `Old ${index}`,
        archivedAt: T0 - (index + 1) * minute,
      }),
    );
  }

  const drawer = () => screen.queryByRole("button", { name: /^Archived/ });
  const archivedList = () => screen.getByRole("list", { name: "Archived" });
  const archivedTitles = () =>
    within(archivedList())
      .queryAllByRole("button", { name: /,/ })
      .map((row) => row.getAttribute("aria-label")!.split(", ")[0]);
  const lastObserved = () => observers.filter((entry) => entry.live).at(-1);

  test("shows the archived count before any page is loaded", () => {
    start([session("a"), ...archivedSessions(3)]);
    expect(drawer()!.textContent).toContain("3");
  });

  test("opening it loads the first page, newest archived first, and the next page loads when the last row comes into view, and not before, without moving focus", async () => {
    const { user, source } = start([session("a"), ...archivedSessions(45)]);
    const load = vi.spyOn(source, "loadArchived");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    expect(load).toHaveBeenCalledTimes(1);
    expect(archivedTitles().slice(0, 3)).toEqual(["Old 0", "Old 1", "Old 2"]);
    expect(drawer()!.textContent).toContain("45");
    const rows = within(archivedList()).getAllByRole("listitem");
    expect(lastObserved()!.target).toBe(rows.at(-1));
    act(() => lastObserved()!.show(false));
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(1);
    const focused = screen.getByRole("button", { name: /^Old 19,/ });
    focused.focus();
    act(() => lastObserved()!.show());
    await waitFor(() => expect(archivedTitles()).toHaveLength(40));
    expect(document.activeElement).toBe(focused);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Old 20,/ }));
    act(() => lastObserved()!.show());
    await waitFor(() => expect(archivedTitles()).toHaveLength(45));
    expect(load).toHaveBeenCalledTimes(3);
    expect(lastObserved()).toBeUndefined();
  });

  test("a failed load shows its message and Try again, which loads again, and is not tried again on its own", async () => {
    let refuse: Failure | undefined = { message: "The server did not answer in time" };
    const { user, source } = start([session("a"), ...archivedSessions(3)], {
      gate: (action) => (action === "load archived" ? refuse : undefined),
    });
    const load = vi.spyOn(source, "loadArchived");
    await user.click(drawer()!);
    expect(
      await within(archivedList()).findByText("The server did not answer in time"),
    ).toBeTruthy();
    expect(archivedTitles()).toEqual([]);
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(1);
    refuse = undefined;
    await user.click(within(archivedList()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(archivedTitles()).toHaveLength(3));
    expect(within(archivedList()).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("a full list ends with a row that points to Search, and loads no more", async () => {
    const mock = createMockSource({ projects, sessions: [session("a"), ...archivedSessions(30)] });
    let last: SourceState | undefined;
    let shown: SourceState | undefined;
    const source: SessionSource = {
      ...mock,
      getState: () => {
        const state = mock.getState();
        if (state !== last) {
          last = state;
          shown = state && { ...state, archived: { ...state.archived, full: true } };
        }
        return shown;
      },
    };
    const { user } = renderApp({ source });
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(20));
    expect(within(archivedList()).getAllByRole("listitem").at(-1)!.textContent).toBe(
      "Older archived sessions are not listed here. Use Search to find them.",
    );
    expect(lastObserved()).toBeUndefined();
  });
});

describe("session cards", () => {
  beforeEach(() => vi.useRealTimers());

  const studio: SourceMachine = {
    id: "local",
    name: "studio",
    kind: "local",
    active: true,
    connection: {
      source: "server",
      state: connectedState(1),
      machine: "studio",
      live: true,
      tooOld: false,
    },
    settings: null,
    archivedCount: 0,
  };

  function startCards() {
    const source = createMockSource({
      projects: [project("p1", "whaleshark"), project("p2", "pilotfish")],
      sessions: [
        session("pinned", {
          title: "Pinned work",
          pinnedAt: 1,
          agent: "claudecode",
          agentName: "Claude Code",
          state: "done",
          lastActivity: 1,
          worktree: { branch: "ui/cards", state: "ready" },
          pullRequest: { number: 184, state: "merged", checks: "passed", failed: 0, pending: 0 },
        }),
        session("plain", { title: "Restore", state: "idle", lastActivity: 20 }),
        needing("waiting", "approval", 10, { title: "Review", project: "p2", lastActivity: 10 }),
      ],
    });
    const list = source.getState;
    let last = { ...list()!, machines: [studio] };
    source.getState = () => {
      const { sessions } = list()!;
      if (sessions !== last.sessions) last = { ...list()!, machines: [studio] };
      return last;
    };
    return { ...renderApp({ source }), source };
  }
  const card = row;
  test("session cards keep pinned rows first, show project, branch, machine and optional links, and the setting puts the project's or the agent's icon in front of each row, and only one", async () => {
    startCards();
    const list = screen.getByRole("list", { name: "Sessions" });
    expect(titles("Sessions")).toEqual(["Pinned work", "Restore", "Review"]);
    const pinned = card("Pinned work");
    expect(pinned.querySelector("[data-pinned]")).toBeTruthy();
    expect(pinned.querySelector("[data-project-icon]")).toBeTruthy();
    expect(pinned.textContent).toContain("whalesharkstudio");
    expect(pinned.textContent).toContain("ui/cards");
    expect(pinned.querySelector('[data-icon="merged"]')).toBeTruthy();
    expect(card("Review").textContent).toContain("Needs you");
    expect(await within(card("Restore")).findByText("main")).toBeTruthy();
    expect(card("Restore").textContent).not.toContain("#");
    act(() => {
      rememberIssue("p1", { number: 97, state: "open", stateReason: null });
      linkIssue("p1", "plain", 97);
    });
    expect(within(card("Restore")).getByTitle("Issue #97 · open")).toBeTruthy();
    act(() => setSidebarGrouping("project"));
    expect(within(list).getByText("Pinned")).toBeTruthy();
    act(() => setSidebarGrouping("none"));
    const icons = () => {
      const row = card("Pinned work");
      return [row.querySelector("[data-project-icon]"), row.querySelector("[data-agent]")];
    };
    const named = card("Pinned work").getAttribute("aria-label");
    expect(icons().map(Boolean)).toEqual([true, false]);
    act(() => setRowIcon("agent"));
    expect(icons().map(Boolean)).toEqual([false, true]);
    expect(icons()[1]?.querySelector("img")?.getAttribute("src")).toBe(claude);
    expect(card("Pinned work").textContent).toContain("whaleshark");
    expect(card("Pinned work").querySelector("[data-pinned]")).toBeTruthy();
    expect(card("Pinned work").getAttribute("aria-label")).toBe(named);
    act(() => setRowIcon("project"));
    expect(icons().map(Boolean)).toEqual([true, false]);
  });
  test("session card actions snooze and archive without opening the session", async () => {
    const { source, user } = startCards();
    const snooze = vi.spyOn(source, "snooze");
    const archive = vi.spyOn(source, "archive");
    const row = card("Restore");
    await user.hover(row);
    within(row.parentElement!).getByRole("button", { name: "Snooze" }).focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
    await waitFor(() => expect(snooze).toHaveBeenCalledWith("plain", expect.any(Number)));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(card("Restore")).toBeTruthy();
    const pinned = card("Pinned work");
    await user.hover(pinned);
    await user.click(within(pinned.parentElement!).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("pinned"));
    expect(screen.queryByRole("button", { name: /^Pinned work,/ })).toBeNull();
  });
});

describe("row actions", () => {
  function queryRow(title: string) {
    return screen.queryByRole("button", { name: new RegExp(`^${title},`) });
  }

  function main() {
    return screen.getByRole("main", { name: "Main" });
  }

  async function openMenu(title: string) {
    fireEvent.contextMenu(row(title), { clientX: 40, clientY: 80 });
    return screen.findByRole("menu");
  }

  function menuItems() {
    return within(screen.getByRole("menu"))
      .getAllByRole("menuitem")
      .map((item) => item.textContent?.replace(/F2$/, "").trim());
  }

  async function closeMenu(user: ReturnType<typeof renderApp>["user"]) {
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }

  describe("opening a session", () => {
    test("a click or Enter opens the session view and sets aria-current, and only an unread session is marked read", async () => {
      const { user, source } = start([
        session("a", { title: "Fix the build", project: "p2", unread: true }),
        session("b", { title: "Other" }),
      ]);
      const markRead = vi.spyOn(source, "markRead");
      expect(newSessionView()).toBeTruthy();
      await user.click(row("Fix the build"));
      expect(markRead).toHaveBeenCalledWith("a");
      expect(row("Fix the build").getAttribute("aria-current")).toBe("page");
      expect(row("Fix the build").getAttribute("aria-label")).not.toContain("unread");
      expect(newSessionView()).toBeNull();
      expect(within(main()).getByText("api-gateway")).toBeTruthy();
      expect(within(main()).getByText("Fix the build")).toBeTruthy();
      row("Other").focus();
      await user.keyboard("{Enter}");
      expect(row("Other").getAttribute("aria-current")).toBe("page");
      expect(markRead).toHaveBeenCalledOnce();
    });

    test("the open session stays open when it is archived, its row moves, and when it is removed the New session view shows", async () => {
      const { user, source } = start([session("a", { title: "Keep" }), session("b")]);
      await user.click(row("Keep"));
      await act(() => source.archive("a"));
      expect(within(main()).getByText("Keep")).toBeTruthy();
      expect(queryRow("Keep")).toBeNull();
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      expect(row("Keep").getAttribute("aria-current")).toBe("page");
      act(() => source.remove({ sessions: ["a"] }));
      expect(newSessionView()).toBeTruthy();
    });
  });

  describe("row menu", () => {
    test("its items depend on where the row is", async () => {
      const { user } = start([
        needing("n", "approval", T0, { title: "Asking" }),
        session("s", { title: "Listed", unread: true }),
        session("p", { title: "Held", pinnedAt: T0 }),
        session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
        session("x", { title: "Gone", archivedAt: T0 }),
      ]);
      await openMenu("Asking");
      expect(menuItems()).toEqual([
        "Pin",
        "Rename",
        "Mark as unread",
        "Move to worktree…",
        "Continue in…",
      ]);
      await closeMenu(user);
      await openMenu("Listed");
      expect(menuItems()).toEqual([
        "Pin",
        "Rename",
        "Mark as read",
        "Move to worktree…",
        "Continue in…",
        "Snooze",
        "Archive",
      ]);
      await closeMenu(user);
      await openMenu("Held");
      expect(menuItems()[0]).toBe("Unpin");
      await closeMenu(user);
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      await openMenu("Asleep");
      expect(menuItems()).toEqual([
        "Rename",
        "Mark as unread",
        "Move to worktree…",
        "Continue in…",
        "Wake now",
        "Archive",
      ]);
      await closeMenu(user);
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      await openMenu("Gone");
      expect(menuItems()).toEqual(["Rename", "Mark as unread", "Unarchive"]);
    });

    test("Pin, Mark as read and Archive call their actions", async () => {
      const { user, source } = start([
        session("a", { title: "Plain" }),
        session("u", { title: "New", unread: true }),
      ]);
      for (const [title, item, action, id] of [
        ["Plain", "Pin", "pin", "a"],
        ["New", "Mark as read", "markRead", "u"],
        ["Plain", "Archive", "archive", "a"],
      ] as const) {
        const spy = vi.spyOn(source, action);
        await openMenu(title);
        await user.click(screen.getByRole("menuitem", { name: item }));
        expect(spy).toHaveBeenCalledWith(id);
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      }
    });
  });

  describe("rename", () => {
    test("F2 starts it with the title selected, and Enter saves the trimmed text", async () => {
      const { user, source } = start([session("a", { title: "Old name" })]);
      const rename = vi.spyOn(source, "rename");
      row("Old name").focus();
      await user.keyboard("{F2}");
      const field = screen.getByRole("textbox", { name: "Session title" }) as HTMLInputElement;
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("Old name");
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 8]);
      await user.keyboard("  New name  {Enter}");
      expect(rename).toHaveBeenCalledWith("a", "New name");
      expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
      expect(document.activeElement).toBe(row("New name"));
    });

    test("moving focus away saves, taking no more than the longest title a session can have", async () => {
      const { user, source } = start([session("a", { title: "Old" })]);
      const rename = vi.spyOn(source, "rename");
      row("Old").focus();
      await user.keyboard("{F2}");
      await user.paste("x".repeat(maxTitleLength + 20));
      await user.click(screen.getByRole("button", { name: "Search" }));
      expect(rename).toHaveBeenCalledWith("a", "x".repeat(maxTitleLength));
      expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
    });

    test("Escape, empty or unchanged text call no action, and the row keeps focus", async () => {
      const { user, source } = start([session("a", { title: "Same" })]);
      const rename = vi.spyOn(source, "rename");
      row("Same").focus();
      await user.keyboard("{F2}Other{Escape}");
      expect(document.activeElement).toBe(row("Same"));
      await user.keyboard("{F2}{Enter}");
      await user.keyboard("{F2}  Same {Enter}");
      await user.keyboard("{F2}{Backspace}   {Enter}");
      expect(rename).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(row("Same"));
    });
  });

  describe("keyboard, with the quick actions hidden", () => {
    beforeEach(() => {
      const style = document.createElement("style");
      style.textContent = ".quick-actions { display: none }";
      document.head.append(style);
      return () => style.remove();
    });

    const sessions = () => [
      needing("n", "approval", T0, { title: "Asking", lastActivity: T0 + minute }),
      session("a", { title: "First", lastActivity: T0 }),
      session("b", { title: "Second", lastActivity: T0 - minute }),
      session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
    ];

    test("the rows are one tab stop, entered at the first row or the open session's row, and Up, Down, Home and End move across the lists and the open drawer, with no wrap", async () => {
      const { user } = start(sessions());
      screen.getByRole("button", { name: "Automations" }).focus();
      await user.tab();
      expect(document.activeElement).toBe(row("Asking"));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Snoozed/ }));
      await user.click(row("Second"));
      screen.getByRole("button", { name: "Automations" }).focus();
      await user.tab();
      expect(document.activeElement).toBe(row("Second"));

      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      row("Asking").focus();
      await user.keyboard("{ArrowUp}");
      expect(document.activeElement).toBe(row("Asking"));
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(row("First"));
      await user.keyboard("{ArrowDown}{ArrowDown}");
      expect(document.activeElement).toBe(row("Asleep"));
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(row("Asleep"));
      await user.keyboard("{Home}");
      expect(document.activeElement).toBe(row("Asking"));
      await user.keyboard("{End}");
      expect(document.activeElement).toBe(row("Asleep"));
    });

    test("after the arrows, Tab and Shift+Tab leave the lists, and coming back lands on the open session", async () => {
      const { user } = start([
        session("a", { title: "First", lastActivity: T0 }),
        session("b", { title: "Second", lastActivity: T0 - minute }),
        session("c", { title: "Third", lastActivity: T0 - 2 * minute }),
      ]);
      await user.click(row("Third"));
      await user.keyboard("{ArrowUp}{ArrowUp}");
      expect(document.activeElement).toBe(row("First"));
      expect(row("First").tabIndex).toBe(0);
      expect(row("Third").tabIndex).toBe(-1);
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Settings" }));
      expect(row("Third").tabIndex).toBe(0);
      expect(row("First").tabIndex).toBe(-1);
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(row("Third"));
      await user.keyboard("{ArrowUp}");
      expect(document.activeElement).toBe(row("Second"));
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Automations" }));
    });

    test("a row that leaves the visible rows hands focus to the row in its place, or the one before", async () => {
      const { source } = start(sessions());
      row("First").focus();
      await act(() => source.archive("a"));
      await waitFor(() => expect(document.activeElement).toBe(row("Second")));
      await act(() => source.archive("b"));
      await waitFor(() => expect(document.activeElement).toBe(row("Asking")));
    });
  });

  describe("the notice of a failed row action", () => {
    type Gate = NonNullable<MockOptions["gate"]>;

    function startGated(sessions: Session[], gate: Gate) {
      const source = createMockSource({ projects, sessions }, { gate });
      return { ...renderApp({ source }), source };
    }

    function failing(message: string, ...actions: RowAction[]): Gate {
      return (action) => (actions.includes(action as RowAction) ? { message } : undefined);
    }

    const notice = () => document.querySelector<HTMLElement>("[data-notice]");
    const announced = () =>
      [...document.querySelectorAll("[aria-live=polite]")].map(
        (region) => region.textContent ?? "",
      );

    async function choose(title: string, item: string, user: ReturnType<typeof renderApp>["user"]) {
      await openMenu(title);
      await user.click(screen.getByRole("menuitem", { name: item }));
    }

    async function renameByKeys(title: string, text: string) {
      fireEvent.keyDown(row(title), { key: "F2" });
      const field = screen.getByRole("textbox", { name: "Session title" });
      fireEvent.change(field, { target: { value: text } });
      fireEvent.keyDown(field, { key: "Enter" });
      await act(async () => {});
    }

    test("a failed archive of a working session and a failed rename say so", async () => {
      const { user } = startGated(
        [session("a", { title: "Listed" }), session("w", { title: "Busy", state: "working" })],
        failing("No", "archive", "rename"),
      );
      await openMenu("Busy");
      const archive = screen.getByRole("menuitem", { name: "Archive" });
      expect(archive.getAttribute("aria-disabled")).toBeNull();
      await user.click(archive);
      await waitFor(() => expect(notice()?.textContent).toContain('Could not archive "Busy"'));
      expect(row("Busy")).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await renameByKeys("Listed", "Better");
      expect(notice()?.textContent).toContain('Could not rename "Listed"');
      expect(row("Listed")).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
    });

    test("a failed pin says so, with the message, and is announced; a newer failure replaces it, a later action that succeeds removes it, one that fails brings one back, and Dismiss removes it and puts focus on the rows' tab stop", async () => {
      const { user } = startGated(
        [session("a", { title: "Row" }), session("b", { title: "Other" })],
        failing("The server said no", "pin"),
      );
      await choose("Row", "Pin", user);
      await waitFor(() => expect(notice()).toBeTruthy());
      expect(notice()!.textContent).toContain('Could not pin "Row"');
      expect(within(notice()!).getByText("The server said no")).toBeTruthy();
      expect(announced()).toContain('Could not pin "Row". The server said no');
      expect(row("Row")).toBeTruthy();
      await choose("Other", "Pin", user);
      await waitFor(() => expect(notice()?.textContent).toContain('Could not pin "Other"'));
      expect(document.querySelectorAll("[data-notice]")).toHaveLength(1);
      expect(announced()).toContain('Could not pin "Other". The server said no');
      expect(announced().join("")).not.toContain('"Row"');
      await choose("Other", "Mark as unread", user);
      await waitFor(() => expect(notice()).toBeNull());
      await choose("Row", "Pin", user);
      await waitFor(() => expect(notice()).toBeTruthy());
      await user.click(within(notice()!).getByRole("button", { name: "Dismiss" }));
      expect(notice()).toBeNull();
      expect(document.activeElement).toBe(row("Row"));
    });

    describe("its time", () => {
      beforeEach(() => {
        vi.useFakeTimers({
          toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
          now: T0,
        });
      });

      test("it stays while hovered or while the focus is inside, and the time starts again when they leave", async () => {
        startGated([session("a", { title: "Row" })], failing("No", "rename"));
        await renameByKeys("Row", "Next");
        act(() => {
          vi.advanceTimersByTime(noticeTime - 1000);
        });
        fireEvent.pointerEnter(notice()!);
        act(() => {
          vi.advanceTimersByTime(noticeTime * 2);
        });
        expect(notice()).toBeTruthy();
        act(() => within(notice()!).getByRole("button", { name: "Dismiss" }).focus());
        fireEvent.pointerLeave(notice()!);
        act(() => {
          vi.advanceTimersByTime(noticeTime * 2);
        });
        expect(notice()).toBeTruthy();
        act(() => row("Row").focus());
        act(() => {
          vi.advanceTimersByTime(noticeTime - 1);
        });
        expect(notice()).toBeTruthy();
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(notice()).toBeNull();
      });
    });
  });

  describe("choosing several rows", () => {
    const four = ["a", "b", "c", "d"].map((id, index) =>
      session(id, { lastActivity: T0 - index * minute }),
    );
    const pick = (id: string) => row(`Session ${id}`);
    const selected = () =>
      within(screen.getByRole("list", { name: "Sessions" }))
        .getAllByRole("button", { name: /, selected$/ })
        .map((element) => element.getAttribute("aria-label")!.split(",")[0]);
    const bar = () => screen.queryByRole("toolbar", { name: "Selected sessions" });
    const barButton = (name: string) => within(bar()!).getByRole("button", { name });

    async function ctrlClick(user: ReturnType<typeof renderApp>["user"], ...ids: string[]) {
      await user.keyboard("{Control>}");
      for (const id of ids) await user.click(pick(id));
      await user.keyboard("{/Control}");
    }

    test("Ctrl click adds and takes away a row, Shift click takes the rows from the open one, a plain click clears and opens, and the keyboard chooses, extends, takes all and clears", async () => {
      const { user } = start(four);
      await ctrlClick(user, "a", "c");
      expect(selected()).toEqual(["Session a", "Session c"]);
      expect(within(bar()!).getByRole("status").textContent).toBe("2 selected");
      expect(pick("a").getAttribute("aria-current")).toBeNull();
      await ctrlClick(user, "a");
      expect(selected()).toEqual(["Session c"]);
      await user.click(pick("b"));
      expect(bar()).toBeNull();
      expect(pick("b").getAttribute("aria-current")).toBe("page");
      await user.keyboard("{Shift>}");
      await user.click(pick("d"));
      await user.keyboard("{/Shift}");
      expect(selected()).toEqual(["Session b", "Session c", "Session d"]);
      await user.keyboard("{Escape}");
      expect(bar()).toBeNull();

      pick("a").focus();
      await user.keyboard("{Control>} {/Control}");
      expect(selected()).toEqual(["Session a"]);
      expect(pick("a").getAttribute("aria-current")).toBeNull();
      await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
      expect(selected()).toEqual(["Session a", "Session b", "Session c"]);
      expect(document.activeElement).toBe(pick("c"));
      await user.keyboard("{Shift>}{ArrowUp}{/Shift}");
      expect(selected()).toEqual(["Session a", "Session b"]);
      await user.keyboard("{Control>}a{/Control}");
      expect(selected()).toEqual(["Session a", "Session b", "Session c", "Session d"]);
      await user.keyboard("{Control>}{Enter}{/Control}");
      expect(selected()).toEqual(["Session a", "Session c", "Session d"]);
      await user.keyboard("{Escape}");
      expect(bar()).toBeNull();
    });

    test("archives them together and one Undo brings them all back", async () => {
      const { user, source } = start([...four, session("w", { state: "working" })]);
      const archive = vi.spyOn(source, "archive");
      await ctrlClick(user, "a", "c", "w");
      await user.click(barButton("Archive"));
      await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
      expect(archive.mock.calls.map(([id]) => id)).toEqual(["a", "c"]);
      expect(bar()).toBeNull();
      const notice = await screen.findByText("2 sessions archived, 1 left as it was");
      expect(queryRow("Session a")).toBeNull();
      await user.click(within(notice.parentElement!).getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(pick("a")).toBeTruthy());
      expect(pick("c")).toBeTruthy();
    });

    test("pins them in their order, offers Unpin when all are pinned, marks read only the unread ones, and snoozes from the bar's menu", async () => {
      const { user, source } = start([
        session("a", { unread: true, lastActivity: T0 }),
        session("b", { lastActivity: T0 - minute }),
      ]);
      const pin = vi.spyOn(source, "pin");
      const markRead = vi.spyOn(source, "markRead");
      const snooze = vi.spyOn(source, "snooze");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Mark as read"));
      await waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
      expect(markRead).toHaveBeenCalledWith("a");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Pin"));
      await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
      expect(pin.mock.calls.map(([id]) => id)).toEqual(["b", "a"]);
      await ctrlClick(user, "a", "b");
      expect(barButton("Unpin")).toBeTruthy();
      barButton("Snooze").focus();
      await user.keyboard("{Enter}");
      await user.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
      await waitFor(() => expect(snooze).toHaveBeenCalledTimes(2));
      expect(snooze.mock.calls[0]![1]).toBe(T0 + hour);
      expect(await screen.findByText("2 sessions snoozed")).toBeTruthy();
    });

    test("asks once before archiving sessions that take subagents along", async () => {
      const { user, source } = start([
        session("a"),
        session("b"),
        session("k", { parent: "a", lastActivity: T0 - 10 * minute }),
      ]);
      const archive = vi.spyOn(source, "archive");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Archive"));
      const dialog = await screen.findByRole("dialog", {
        name: "Archive these sessions and their subagents?",
      });
      expect(dialog.textContent).toContain("Known unarchived subagents: 1");
      await user.click(within(dialog).getByRole("button", { name: "Archive" }));
      await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
    });
  });
});
