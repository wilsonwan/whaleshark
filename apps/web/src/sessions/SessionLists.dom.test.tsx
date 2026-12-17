import claude from "@lobehub/icons-static-svg/icons/claude-color.svg";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { createMachinesStore } from "../machines/store";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import {
  archivedEntity,
  connectedState,
  flush,
  liveSource,
  result,
  type FakeServer,
} from "../test/server";
import { day, hour, minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import type { SessionSource, SourceMachine, SourceState } from "./data";
import { linkIssue, rememberIssue } from "./issue-link";
import { mergedSource } from "./merged-source";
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
      ["open", "failed", 1, 0, "1 check failed"],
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
    for (const [state, suffix] of [
      ["on", ", watched"],
      ["paused", ", watch paused"],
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

  test("shows no number while the count is unknown and sessions are held, and is hidden with none held", async () => {
    const mock = createMockSource({ projects, sessions: [session("a"), ...archivedSessions(2)] });
    let last: SourceState | undefined;
    let shown: SourceState | undefined;
    const source: SessionSource = {
      ...mock,
      getState: () => {
        const state = mock.getState();
        if (state !== last) {
          last = state;
          shown = state && { ...state, archivedCount: null };
        }
        return shown;
      },
    };
    const { user } = renderApp({ source });
    expect(drawer()).toBeNull();
    await act(async () => {
      await mock.searchArchived("Old 1");
    });
    expect(drawer()).toBeNull();
    await act(async () => mock.loadArchived());
    await waitFor(() => expect(drawer()!.textContent).toBe("Archived"));
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toEqual(["Old 0", "Old 1"]));
    expect(drawer()!.textContent).toBe("Archived");
  });

  test("opening it loads the first page, newest archived first, and the next page loads when the last row comes into view, and not before", async () => {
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
    act(() => lastObserved()!.show());
    await waitFor(() => expect(archivedTitles()).toHaveLength(40));
    act(() => lastObserved()!.show());
    await waitFor(() => expect(archivedTitles()).toHaveLength(45));
    expect(load).toHaveBeenCalledTimes(3);
    expect(lastObserved()).toBeUndefined();
  });

  test("shows Loading… as its last row while a page loads", async () => {
    let release: () => void = () => {};
    const { user } = start([session("a"), ...archivedSessions(3)], {
      gate: (action) =>
        action === "load archived"
          ? new Promise<undefined>((resolve) => (release = () => resolve(undefined)))
          : undefined,
    });
    await user.click(drawer()!);
    await within(archivedList()).findByText("Loading…");
    await act(async () => release());
    await waitFor(() => expect(archivedTitles()).toHaveLength(3));
    expect(within(archivedList()).queryByText("Loading…")).toBeNull();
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

  test("pages from a restarted server whose directory cannot be read end in Try again, not in a loop", async () => {
    const machine = { kind: "machine", id: "machine-1", seq: 1, data: { archivedSessions: 3 } };
    const { fake, source } = await liveSource();
    fake.changed(1, "e1", 1, 2, [
      { ...machine, data: { name: "forge", ...machine.data } } as never,
    ]);
    const { user } = renderApp({ source });
    act(() => fake.setState(connectedState(2)));
    const failSubscribe = () =>
      fake.replyTo("directory.subscribe", { outcome: "error", code: "internal", message: "No" });
    failSubscribe();
    await user.click(drawer()!);
    const answerPages = async (server: FakeServer) => {
      let answered = 0;
      for (let round = 0; round < 5; round++) {
        if (!server.waiting().includes("sessions.archived")) break;
        answered++;
        await act(async () => {
          server.replyTo(
            "sessions.archived",
            result({ epoch: "e2", sessions: [archivedEntity("x", 1, 100)], next: null }, 2),
          );
          await flush();
        });
      }
      return answered;
    };
    expect(await answerPages(fake)).toBe(1);
    expect(within(archivedList()).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(fake.waiting()).toContain("directory.subscribe");
    failSubscribe();
    await act(flush);
    await user.click(within(archivedList()).getByRole("button", { name: "Try again" }));
    expect(await answerPages(fake)).toBe(1);
    expect(fake.waiting()).not.toContain("directory.subscribe");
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

  test("a session archived elsewhere while it is open appears at the top", async () => {
    const { user, source } = start([
      session("a", { title: "Fresh" }),
      session("b"),
      ...archivedSessions(3),
    ]);
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(3));
    await act(async () => {
      await source.archive("a");
    });
    expect(archivedTitles()).toEqual(["Fresh", "Old 0", "Old 1", "Old 2"]);
    expect(drawer()!.textContent).toContain("4");
  });

  test("rows that load below the focused row do not move focus", async () => {
    const { user } = start([session("a"), ...archivedSessions(30)]);
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(20));
    const focused = screen.getByRole("button", { name: /^Old 19,/ });
    focused.focus();
    act(() => lastObserved()!.show());
    await waitFor(() => expect(archivedTitles()).toHaveLength(30));
    expect(document.activeElement).toBe(focused);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Old 20,/ }));
  });

  test("a partial drawer keeps paging healthy rows and retries only the failed machine", async () => {
    const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge")]);
    const store = createMachinesStore(machines.part);
    const failing = createMockSource(
      { projects, sessions: archivedSessions(1) },
      { gate: (action) => (action === "load archived" ? { message: "No" } : undefined) },
    );
    const healthy = createMockSource({ projects, sessions: archivedSessions(25) });
    const retry = vi.spyOn(failing, "loadArchived");
    const load = vi.spyOn(healthy, "loadArchived");
    const source = mergedSource(store, ({ id }) => (id === "local" ? failing : healthy));
    const stop = store.start();
    try {
      const { user } = renderApp({ source: source.root });
      await user.click(await screen.findByRole("button", { name: /^Archived/ }));
      await waitFor(() => expect(archivedTitles()).toHaveLength(20));
      expect(screen.getByText(/Incomplete on This computer/)).toBeTruthy();
      act(() => lastObserved()!.show());
      await waitFor(() => expect(archivedTitles()).toHaveLength(25));
      expect(retry).toHaveBeenCalledTimes(1);
      await user.click(within(archivedList()).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      source.close();
    }
  });

  test("a second archive page nests its child once, with a separate restore under the archived parent", async () => {
    const sessions = archivedSessions(mockArchivedPageSize + 1);
    const last = sessions.at(-1)!;
    last.parent = sessions[0]!.id;
    const { source, user } = start(sessions);
    const restore = vi.spyOn(source, "unarchive");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    act(() => lastObserved()!.show());
    const show = await screen.findByRole("button", { name: "Show subagents of Old 0" });
    expect(archivedTitles()).toHaveLength(mockArchivedPageSize);
    await user.click(show);
    expect(archivedTitles().slice(0, 2)).toEqual(["Old 0", "Old 20"]);
    const child = within(archivedList()).getByRole("button", { name: /^Old 20,/ });
    child.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(await screen.findByRole("menuitem", { name: "Unarchive" }));
    expect(restore).toHaveBeenCalledExactlyOnceWith(last.id);
    const active = within(screen.getByRole("list", { name: "Sessions" }));
    expect(active.getByText("Old 0")).toBeTruthy();
    expect(titles("Sessions")).toEqual(["Old 20"]);
    expect(archivedTitles()).not.toContain("Old 20");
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
  test("session cards keep pinned rows first and show project, branch, machine and optional links", async () => {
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

  test("the setting puts the project's or the agent's icon in front of each row, and only one", () => {
    startCards();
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
});
