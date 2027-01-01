import { draftFor, machineOf, closeMachineDrafts, unsentMessageCount } from "../composer";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { showView } from "../history";
import { getLayout, layoutStorageKey } from "../layout/layout";
import { maxTitleLength, untilWoken, manualWakeFeature, type Result } from "@whaleshark/protocol";
import { createMachinesStore } from "../machines";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { mergedSource } from "./merged-source";
import { newSessionView, renderApp } from "../test/app";
import { createAgentSource } from "../test/agents";
import { connectedState, fakeServer, flush, result, sessionEntity, sourceOf } from "../test/server";
import { day, hour, minute, needing, project, session, T0, useFakeClock } from "../test/sessions";
import { noticeTime } from "./ActionNotice";
import type { RowAction, SessionSource, SourceMachine, SourceState } from "./data";
import { createMockSource, mockArchivedPageSize, type MockOptions } from "./mock";
import type { Session } from "./model";
import type { Failure } from "./project-actions";
import { canWaitForPerson } from "./snooze-times";
import { restoreRealTimers } from "../test/timers";

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];

beforeEach(() => useFakeClock());
afterEach(() => {
  restoreRealTimers();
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

const sentence = (title: string) => row(title).querySelector<HTMLElement>("[data-sentence]")!;

function mark(title: string) {
  const shown = row(title).querySelector<HTMLElement>("[data-mark]");
  return shown ? [shown.dataset.mark, shown.title] : undefined;
}

const headings = () =>
  within(list("Sessions"))
    .getAllByRole("heading")
    .map((heading) => heading.textContent);

const earlier = () => within(sidebar()).getByRole("button", { name: /^Earlier/ });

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
    const time = document.getElementById(fix.getAttribute("aria-details")!)!;
    expect(time.textContent).toBe("5m");
    expect(time.classList.contains("sr-only")).toBe(true);
    expect(sentence("Fix the build").textContent).toBe("Idle");
    expect(fix.querySelector("[data-project-icon]")).toBeTruthy();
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
    expect(row("Lost").getAttribute("aria-label")).toBe("Lost, Unknown folder, Sample agent, Idle");
  });

  test("one icon stands for the pull requests and describes them without changing the row name", () => {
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
      expect(button.querySelector(`[data-icon="${state}"]`)!.parentElement!.title).toBe(
        description,
      );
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
      expect(screen.getByRole("button", { name, description })).toBeTruthy();
    }
    act(() => source.setPullRequest("a", null));
    const plain = screen.getByRole("button", { name });
    expect(plain.getAttribute("aria-describedby")).toBeNull();
    expect(plain.querySelector("[data-icon]")).toBeNull();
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
    for (const text of ["5m", "Idle"])
      expect(isolate.contains(within(element).getByText(text))).toBe(false);
    const long = screen.getByRole("button", { name: /^y+,/ }).querySelector("bdi")!;
    expect(long.textContent).toBe(`${"y".repeat(200)}…`);
  });

  test("each state has its display", () => {
    start([
      needing("n1", "approval", T0, { title: "N1" }),
      needing("n2", "question", T0, { title: "N2" }),
      needing("n3", "secret", T0, { title: "N3" }),
      needing("n4", "trust", T0, { title: "N4" }),
      {
        ...session("n5", { title: "N5" }),
        state: "needs-you",
        request: { id: "r5", kind: "unknown", at: T0, seq: 1 },
      },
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
      ["N5", "Request"],
    ] as const) {
      expect(mark(title)).toEqual(["asks", `Needs you: ${kind}`]);
      expect(sentence(title).textContent).toBe(`Needs you: ${kind}`);
      expect(row(title).getAttribute("aria-label")).toContain(`Needs you: ${kind}`);
    }
    for (const [title, text, shown] of [
      ["W", "Working", "working"],
      ["E", "Error", undefined],
      ["D", "Done", undefined],
      ["S", "Stopped", undefined],
      ["I", "Idle", undefined],
    ] as const) {
      expect(sentence(title).textContent).toBe(text);
      expect(mark(title)?.[0]).toBe(shown);
    }
  });

  test("the sentence is the server's line: amber for a request, red for a failure, else quiet", () => {
    start([
      {
        ...needing("n", "approval", T0, { title: "N" }),
        line: { kind: "request", text: "Wants to push" },
      },
      {
        ...needing("o", "approval", T0, { title: "O" }),
        line: { kind: "step", text: "An old step" },
      },
      session("e", {
        title: "E",
        state: "error",
        line: { kind: "answer", text: "Three tests failed" },
      }),
      session("w", { title: "W", state: "working", line: { kind: "step", text: "Reading" } }),
      session("h", {
        title: "H",
        state: "working",
        hold: { reason: "Waiting for the builds", until: T0 + hour },
      }),
    ]);
    for (const [title, text, tone] of [
      ["N", "Wants to push", "text-appr-badge-fg"],
      ["O", "Needs you: Approval", "text-appr-badge-fg"],
      ["E", "Three tests failed", "text-error"],
      ["W", "Reading", "text-muted"],
      ["H", "Waiting for the builds", "text-muted"],
    ] as const) {
      expect(sentence(title).textContent).toBe(text);
      expect(sentence(title).classList.contains(tone)).toBe(true);
    }
  });

  test("only new and waiting sessions are bold and earlier agents move into the description", () => {
    start([
      session("a", { title: "Read" }),
      session("b", { title: "New", unread: true }),
      needing("c", "trust", T0, { title: "Asking" }),
      session("d", {
        title: "Handed",
        agent: "claudecode",
        earlierAgents: ["codex", "opencode", "grok", "pi"].map((id) => ({ id, name: id })),
      }),
    ]);
    const bold = (title: string) =>
      row(title).querySelector("bdi")!.parentElement!.classList.contains("font-semibold");
    expect(["Read", "New", "Asking"].map(bold)).toEqual([false, true, true]);
    expect(mark("New")).toEqual(["unread", "New"]);
    const agents = [
      ...row("Handed").querySelectorAll<HTMLElement>("[data-earlier-agent],[data-agent]"),
    ].map(({ dataset }) => dataset.earlierAgent ?? dataset.agent);
    expect(agents).toEqual([]);
    expect(row("Handed").textContent).toContain("Before: codex, opencode, grok, pi");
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
    fireEvent.click(earlier());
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
    expect(
      screen.getByRole("button", { name: /^Tonight,/, description: /until 18:00/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Monday,/, description: /until Mon 09:00/ }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    expect(row("Gone").textContent).toContain("2h");
  });
});

describe("sidebar", () => {
  test("a session that needs the user comes first, and goes back among the others once answered", () => {
    const { source } = start([
      session("c", { title: "Calm", lastActivity: T0 }),
      needing("a", "question", T0 - minute, { title: "Asking", lastActivity: T0 - minute }),
      session("b", { title: "Older", lastActivity: T0 - hour }),
    ]);
    expect(titles("Sessions")).toEqual(["Asking", "Calm", "Older"]);
    expect(headings()).toEqual(["Needs you", "Recent"]);
    expect(mark("Asking")).toEqual(["asks", "Needs you: Question"]);
    expect(
      within(sidebar()).getByRole("button", {
        name: "Next request",
        description: "1 session waiting",
      }),
    ).toBeTruthy();
    act(() =>
      source.put({ sessions: [session("a", { title: "Asking", lastActivity: T0 - minute })] }),
    );
    expect(titles("Sessions")).toEqual(["Calm", "Asking", "Older"]);
    expect(headings()).toEqual(["Recent"]);
    expect(mark("Asking")).toBeUndefined();
    expect(within(sidebar()).queryByRole("button", { name: "Next request" })).toBeNull();
  });

  test("an empty source shows no list and no drawers", () => {
    start([]);
    expect(queryList("Sessions")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Archived/ })).toBeNull();
  });

  test("Earlier, Snoozed and Archived stand together below the list, and the arrow keys go through both in order", async () => {
    const { user } = start([
      session("a", { title: "Fresh" }),
      session("b", { title: "Quiet", lastActivity: T0 - 3 * day }),
      session("c", { title: "Asleep", snoozedUntil: T0 + hour }),
      session("d", { title: "Old", archivedAt: T0 - hour }),
    ]);
    const drawers = document.querySelector<HTMLElement>("[data-drawers]")!;
    expect(
      within(drawers)
        .getAllByRole("button")
        .map((drawer) => drawer.textContent),
    ).toEqual(["Earlier1", "Snoozed1", "Archived1"]);
    expect(drawers.contains(list("Sessions"))).toBe(false);
    await user.click(earlier());
    expect(titles("Earlier")).toEqual(["Quiet"]);
    expect(titles("Sessions")).toEqual(["Fresh"]);
    expect(getLayout().state.drawer).toBe("earlier");
    act(() => row("Fresh").focus());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row("Quiet"));
  });

  test("the open page is marked like an open session", async () => {
    const { user } = start([session("a", { title: "Fresh" })]);
    const marked = () =>
      within(sidebar())
        .getAllByRole("button")
        .filter((entry) => entry.getAttribute("aria-current") === "page")
        .map((entry) => entry.getAttribute("aria-label") ?? entry.textContent?.replace(/\d+$/, ""));
    for (const page of ["Forge", "Bots", "Automations", "Usage"]) {
      await user.click(within(sidebar()).getByRole("button", { name: page }));
      expect(marked()).toEqual([page]);
    }
    await user.click(row("Fresh"));
    expect(marked()).toHaveLength(1);
    expect(marked()[0]).toMatch(/^Fresh/);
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
    expect(sentence("Two").textContent).toBe("Working");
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
      session("c", { title: "Older", lastActivity: T0 - 2 * hour }),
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
    restoreRealTimers();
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

  function drawerOnly(sessions: Session[]) {
    const source = createMockSource({ projects, sessions });
    const state = source.getState;
    const screens = new WeakMap<SourceState, SourceState>();
    source.getState = () => {
      const all = state()!;
      let visible = screens.get(all);
      if (!visible) {
        visible = { ...all, sessions: all.sessions.filter((entry) => entry.archivedAt === null) };
        screens.set(all, visible);
      }
      return visible;
    };
    return source;
  }

  test("targets the right computer when only its drawer knows about an archived id", async () => {
    const local = drawerOnly([session("same", { title: "Local plan", archivedAt: T0 - day })]);
    const remote = drawerOnly([session("same", { title: "Away plan", archivedAt: T0 - hour })]);
    const localRestore = vi.spyOn(local, "unarchive");
    const remoteRestore = vi.spyOn(remote, "unarchive");
    const store = createMachinesStore(
      fakeMachines([localSummary(), sshSummary(forgeId, "Garden")]).part,
    );
    const merged = mergedSource(store, (machine) => (machine.id === "local" ? local : remote));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      merged.close();
    });
    const { user } = renderApp({ source: merged.root });
    await machinesConnected(merged.root, 2);
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toEqual(["Away plan", "Local plan"]));
    expect(merged.root.getState()?.sessions).toHaveLength(0);
    fireEvent.keyDown(row("Away plan"), { key: "Enter", metaKey: true });
    const bar = within(screen.getByRole("toolbar", { name: "Selected sessions" }));
    await user.click(bar.getByRole("button", { name: "Unarchive" }));
    await screen.findByText("Session unarchived");
    expect(localRestore).not.toHaveBeenCalled();
    expect(remoteRestore).toHaveBeenCalledExactlyOnceWith("same");
    await waitFor(() => expect(titles("Sessions")).toEqual(["Away plan"]));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(archivedTitles()).toEqual(["Away plan", "Local plan"]));
  });

  test("Undo includes a subagent restored with its parent from an unloaded archive page", async () => {
    const source = drawerOnly([
      session("z"),
      session("a", { parent: "z" }),
      ...archivedSessions(mockArchivedPageSize - 1).map((row) => ({ ...row, archivedAt: T0 })),
    ]);
    await source.archive("z");
    const { user } = renderApp({ source });
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    expect(source.getState()?.archived.sessions.some((row) => row.id === "a")).toBe(false);
    expect(source.getState()?.sessions).toEqual([]);
    fireEvent.keyDown(row("Session z"), { key: "Enter", ctrlKey: true });
    const bar = within(screen.getByRole("toolbar", { name: "Selected sessions" }));
    await user.click(bar.getByRole("button", { name: "Unarchive" }));
    await screen.findByText("Session unarchived");
    expect(source.getState()?.sessions.map((row) => row.id)).toEqual(["z", "a"]);
    const archive = vi.spyOn(source, "archive");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/Known unarchived subagents: 1/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archive).toHaveBeenCalledExactlyOnceWith("z"));
    expect(source.getState()?.sessions).toEqual([]);
  });

  test("Undo rearchives both siblings when their parent is outside the loaded page", async () => {
    writeSavedSetting("ask.archive", false);
    const source = drawerOnly([
      session("a", { parent: "root", archivedAt: T0 }),
      session("b", { parent: "root", archivedAt: T0 }),
      ...archivedSessions(mockArchivedPageSize),
      session("root", { archivedAt: T0 - day }),
    ]);
    const { user } = renderApp({ source });
    const archive = vi.spyOn(source, "archive");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    for (const title of ["Session a", "Session b"])
      fireEvent.keyDown(row(title), { key: "Enter", ctrlKey: true });
    const bar = within(screen.getByRole("toolbar", { name: "Selected sessions" }));
    await user.click(bar.getByRole("button", { name: "Unarchive" }));
    await screen.findByText("2 sessions unarchived");
    const restored = source.getState()!;
    expect(restored.sessions.map((row) => row.id).sort()).toEqual(["a", "b"]);
    expect(restored.archived.sessions.some((row) => row.id === "root")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(source.getState()?.sessions).toEqual([]));
    expect(archive.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"]);
  });

  test("Undo skips a parent when a separately restored grandchild has an unloaded parent", async () => {
    writeSavedSetting("ask.archive", false);
    const source = drawerOnly([
      session("root", { archivedAt: T0 }),
      ...archivedSessions(mockArchivedPageSize),
      session("middle", { parent: "root", archivedAt: T0 - day }),
      session("leaf", { parent: "middle", archivedAt: T0 - day }),
    ]);
    const { user } = renderApp({ source });
    const archive = vi.spyOn(source, "archive");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    fireEvent.keyDown(row("Session root"), { key: "Enter", ctrlKey: true });
    const bar = within(screen.getByRole("toolbar", { name: "Selected sessions" }));
    await user.click(bar.getByRole("button", { name: "Unarchive" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await act(async () => {
      await source.unarchive("leaf");
      await source.snooze("leaf", T0 + hour);
    });
    expect(source.getState()?.archived.sessions.some((row) => row.id === "middle")).toBe(false);
    await user.click(undo);
    await waitFor(() =>
      expect(document.querySelector("[data-notice]")?.textContent).toContain(
        "Could not undo 1 session",
      ),
    );
    expect(archive).not.toHaveBeenCalled();
    expect(source.getState()?.sessions.find((row) => row.id === "leaf")?.snoozedUntil).toBe(
      T0 + hour,
    );
  });

  test("selects a loaded second page even when those rows are absent from the active directory", async () => {
    const source = drawerOnly([session("a"), ...archivedSessions(23)]);
    const { user } = renderApp({ source });
    const restore = vi.spyOn(source, "unarchive");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    act(() => lastObserved()!.show());
    await waitFor(() => expect(archivedTitles()).toHaveLength(23));
    expect(source.getState()?.sessions.map((entry) => entry.id)).toEqual(["a"]);
    fireEvent.keyDown(row("Old 20"), { key: "a", metaKey: true });
    const bar = within(screen.getByRole("toolbar", { name: "Selected sessions" }));
    expect(bar.getByText("23 selected")).toBeTruthy();
    await user.click(bar.getByRole("button", { name: "Unarchive" }));
    await screen.findByText("23 sessions unarchived");
    expect(restore).toHaveBeenCalledTimes(23);
    expect(restore).toHaveBeenCalledWith("x022");
    expect(titles("Sessions")).toHaveLength(24);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(titles("Sessions")).toEqual(["Session a"]));
    expect(source.getState()?.archivedCount).toBe(23);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("a folder filter keeps a failed merged archive open for retry", async () => {
    let refuse: Failure | undefined = { message: "Load failed" };
    const local = createMockSource(
      {
        projects,
        sessions: [session("a"), session("b", { project: "p2" }), ...archivedSessions(1)],
      },
      { gate: (action) => (action === "load archived" ? refuse : undefined) },
    );
    const store = createMachinesStore(fakeMachines([localSummary()]).part);
    const source = mergedSource(store, () => local);
    const stop = store.start();
    onTestFinished(() => {
      stop();
      source.close();
    });
    const { user } = renderApp({ source: source.root });
    await machinesConnected(source.root, 1);
    await user.click(screen.getByRole("button", { name: "Sort and filter" }));
    const folders = within(await screen.findByRole("group", { name: "Folders" }));
    await user.click(folders.getByRole("button", { name: "whaleshark" }));
    await user.keyboard("{Escape}");
    await user.click(drawer()!);
    await waitFor(() => expect(source.root.getState()?.archived.failure).toBeTruthy());
    expect(archivedList().textContent).toContain("Load failed");
    refuse = undefined;
    await user.click(within(archivedList()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(archivedTitles()).toEqual(["Old 0"]));
    expect(screen.getByRole("group", { name: "Sessions shown" }).textContent).toContain(
      "whaleshark",
    );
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
  beforeEach(() => restoreRealTimers());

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

  function startCards(machine = studio, projects = ["whaleshark", "pilotfish"]) {
    const source = createMockSource({
      projects: projects.map((name, index) => ({
        ...project(`p${index + 1}`, name),
        machine: machine.id,
      })),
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
        session("plain", { title: "Restore", state: "idle", lastActivity: Date.now() - 20 }),
        needing("waiting", "approval", 10, { title: "Review", project: "p2", lastActivity: 10 }),
      ],
    });
    const list = source.getState;
    let last = { ...list()!, machines: [machine] };
    source.getState = () => {
      const { sessions } = list()!;
      if (sessions !== last.sessions) last = { ...list()!, machines: [machine] };
      return last;
    };
    return { ...renderApp({ source }), source };
  }
  const card = row;
  test("a pin stays with the original folder when another takes the same basename", async () => {
    writeSavedSetting("sidebar.grouping", "project");
    const original = project("a", "Original", "/work/notes");
    const source = createMockSource({
      projects: [{ ...original, sharedKey: "folder:notes" }],
      sessions: [session("s", { project: "a", lastActivity: T0 - minute })],
    });
    const { user } = renderApp({ source });
    await user.click(screen.getByRole("button", { name: "Actions for Original" }));
    await user.click(await screen.findByRole("menuitem", { name: "Pin" }));
    act(() =>
      source.put({
        projects: [original, project("b", "Second", "/other/notes")],
        sessions: [session("t", { project: "b", lastActivity: T0 })],
      }),
    );
    expect(headings()).toEqual(["Original", "Second"]);
    const mark = (name: string) =>
      screen.getByRole("button", { name }).closest("li")?.querySelector("[data-pinned]");
    expect(mark("Original")).toBeTruthy();
    expect(mark("Second")).toBeNull();
  });

  test("a pins-only server still moves pins by keyboard and drag, and preserves the manual sequence", async () => {
    writeSavedSetting("sidebar.grouping", "project");
    writeSavedSetting("sidebar.folderOrder", ["project:p2", "project:p1"]);
    writeSavedSetting("sidebar.folderOrderMode", "manual");
    const source = createMockSource({
      projects,
      sessions: [
        session("a", { lastActivity: T0 }),
        session("b", { project: "p2", lastActivity: T0 - minute }),
      ],
    });
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      machine: "studio",
      live: true,
      tooOld: false,
      state: connectedState(1, "1", ["folder-pins"]),
    });
    const { user } = renderApp({ source });
    const action = async (folder: string, name: string) => {
      await user.click(screen.getByRole("button", { name: "Actions for " + folder }));
      await user.click(await screen.findByRole("menuitem", { name }));
    };
    const first = ["whaleshark", "api-gateway"];
    const second = first.toReversed();
    expect(headings()).toEqual(first);
    await action("api-gateway", "Pin");
    expect(headings()).toEqual(second);
    await action("whaleshark", "Pin");
    const button = (name: string) => within(sidebar()).getByRole("button", { name });
    act(() =>
      writeSavedSetting("sidebar.pinnedFolders", ["project:p2", "project:offline", "project:p1"]),
    );
    const folder = button("whaleshark");
    folder.focus();
    await user.keyboard("{Alt>}{ArrowUp}{ArrowUp}{/Alt}");
    expect(headings()).toEqual(first);
    expect(document.activeElement).toBe(folder);
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual([
      "project:p1",
      "project:p2",
      "project:offline",
    ]);
    await user.keyboard("{Alt>}{ArrowDown}{ArrowDown}{/Alt}");
    expect(headings()).toEqual(second);
    fireEvent.dragStart(folder);
    fireEvent.dragOver(button("api-gateway"));
    fireEvent.drop(button("api-gateway"));
    expect(headings()).toEqual(first);
    await action("whaleshark", "Unpin");
    expect(headings()).toEqual(second);
    await action("api-gateway", "Unpin");
    expect(headings()).toEqual(first);
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(["project:offline"]);
    expect(readSavedSetting("sidebar.folderOrder")).toEqual(["project:p2", "project:p1"]);
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
  });

  test("a reconnect during a drag cannot change the pins or lose manual positions", () => {
    const source = createAgentSource({
      sessions: [session("a"), session("b", { project: "p2" })],
      features: ["folder-pins", "folder-order"],
    });
    source.put({ projects });
    writeSavedSetting("sidebar.grouping", "project");
    const pins = ["project:p1", "project:p2"];
    writeSavedSetting("sidebar.pinnedFolders", pins);
    writeSavedSetting("sidebar.folderOrder", pins.toReversed());
    writeSavedSetting("sidebar.folderOrderMode", "manual");
    renderApp({ source });
    const button = (name: string) => within(list("Sessions")).getByRole("button", { name });
    expect(headings()).toEqual(["api-gateway", "whaleshark"]);
    fireEvent.dragStart(button("whaleshark"));
    fireEvent.dragOver(button("api-gateway"));
    act(() => source.reconnect(["folder-pins"]));
    expect(headings()).toEqual(["whaleshark", "api-gateway"]);
    fireEvent.drop(button("api-gateway"));
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(pins);
    act(() => source.reconnect());
    expect(headings()).toEqual(["api-gateway", "whaleshark"]);
    expect(readSavedSetting("sidebar.folderOrder")).toEqual(pins.toReversed());
  });

  function fourFolders() {
    const now = Date.now();
    writeSavedSetting("sidebar.grouping", "project");
    writeSavedSetting("sidebar.pinnedFolders", ["project:d"]);
    const names = ["a", "b", "c", "d"];
    const source = createMockSource({
      projects: names.map((id) => project(id, "Folder " + id)),
      sessions: [
        ...names.map((id, i) =>
          session("in-" + id, { project: id, title: "In " + id, lastActivity: now - i * minute }),
        ),
        session("second", { project: "c", title: "Also in c", lastActivity: now - hour }),
      ],
    });
    const rendered = renderApp({ source });
    const button = (id: string) =>
      within(list("Sessions")).getByRole("button", { name: "Folder " + id });
    const pointer = (type: string, id: string, clientY: number) => {
      const target = button(id).closest("li")!;
      vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 32));
      fireEvent(target, new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
    };
    const over = (id: string, y: number) => pointer("dragover", id, y);
    const drop = (id: string, y: number) => pointer("drop", id, y);
    const line = () => list("Sessions").querySelector("[data-folder-insertion]");
    return { ...rendered, source, button, over, drop, line };
  }

  test("dropping on a shared heading chooses the session’s computer and ignores an unrelated heading", async () => {
    writeSavedSetting("sidebar.grouping", "project");
    const local = createMockSource({
      projects: [
        { ...project("left", "Shared"), sharedKey: "shared" },
        project("only", "Local only"),
      ],
      sessions: [session("one", { project: "left" }), session("two", { project: "only" })],
    });
    const remote = createMockSource({
      projects: [{ ...project("right", "Shared"), sharedKey: "shared" }, project("here", "Remote")],
      sessions: [session("three", { project: "here", title: "Move me" })],
    });
    const localMove = vi.spyOn(local, "moveToFolder");
    const remoteMove = vi.spyOn(remote, "moveToFolder");
    const store = createMachinesStore(
      fakeMachines([localSummary(), sshSummary(forgeId, "Garden")]).part,
    );
    const merged = mergedSource(store, (machine) => (machine.id === "local" ? local : remote));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      merged.close();
    });
    const { user } = renderApp({ source: merged.root });
    await machinesConnected(merged.root, 2);
    const drag = (name: string) => {
      const heading = within(list("Sessions")).getByRole("heading", { name });
      fireEvent.dragStart(row("Move me"));
      fireEvent.dragOver(heading);
      fireEvent.drop(heading);
    };
    drag("Local only");
    expect(screen.queryByRole("dialog")).toBeNull();
    drag("Shared");
    const dialog = within(await screen.findByRole("dialog", { name: "Move to folder" }));
    expect(dialog.getByRole("option", { selected: true }).textContent).toContain("Garden");
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole("combobox")));
    await user.keyboard("{Enter}");
    expect(remoteMove).toHaveBeenCalledExactlyOnceWith("three", "here", "right");
    expect(localMove).not.toHaveBeenCalled();
  });

  test("dropping a session on a folder asks first, Escape cancels and Enter moves once", async () => {
    const { source, user, button } = fourFolders();
    const move = vi.spyOn(source, "moveToFolder");
    const drop = async () => {
      const origin = row("In a");
      expect(origin.draggable).toBe(true);
      const target = button("b").closest("li")!;
      fireEvent.dragStart(origin);
      fireEvent.dragOver(target);
      expect(target.style.outline).toContain("accent");
      fireEvent.drop(target);
      const dialog = within(await screen.findByRole("dialog", { name: "Move to folder" }));
      expect(dialog.getAllByRole("option")[0]!.textContent).toContain("Folder b");
      expect(dialog.getByRole("option", { selected: true }).textContent).toContain("Folder b");
      expect(dialog.getByText("Current")).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole("combobox")));
    };
    await drop();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await drop();
    expect(move).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(move).toHaveBeenCalledExactlyOnceWith("in-a", "a", "b");
    expect(await screen.findByText("Moved to Folder b.")).toBeTruthy();
    expect(source.getState()!.sessions.find((item) => item.id === "in-a")?.project).toBe("b");
  });

  test("the first filtered move keeps hidden pins and the unfiltered session order", async () => {
    const { user, button, source } = fourFolders();
    act(() =>
      source.put({
        sessions: [session("in-c", { project: "c", lastActivity: Date.now() + minute })],
      }),
    );
    const filter = async () => {
      await user.click(screen.getByRole("button", { name: "Sort and filter" }));
      const folders = within(await screen.findByRole("group", { name: "Folders" }));
      for (const name of ["Folder a", "Folder b"])
        await user.click(folders.getByRole("button", { name }));
      await user.keyboard("{Escape}");
    };
    expect(headings()).toEqual(["Folder d", "Folder c", "Folder a", "Folder b"]);
    await filter();
    expect(headings()).toEqual(["Folder a", "Folder b"]);
    fireEvent.keyDown(button("b"), { key: "ArrowUp", altKey: true });
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
    await filter();
    expect(headings()).toEqual(["Folder d", "Folder c", "Folder b", "Folder a"]);
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(["project:d"]);
  });

  test("a filtered move leaves the hidden slots intact when all the folders return", async () => {
    writeSavedSetting("sidebar.folderOrderMode", "manual");
    writeSavedSetting("sidebar.folderOrder", ["project:d", "project:c", "project:b", "project:a"]);
    const { user, button } = fourFolders();
    await user.click(screen.getByRole("button", { name: "Sort and filter" }));
    const folders = within(await screen.findByRole("group", { name: "Folders" }));
    for (const name of ["Folder a", "Folder d"])
      await user.click(folders.getByRole("button", { name }));
    await user.keyboard("{Escape}");
    expect(headings()).toEqual(["Folder d", "Folder a"]);
    fireEvent.keyDown(button("a"), { key: "ArrowUp", altKey: true });
    expect(headings()).toEqual(["Folder a", "Folder d"]);
    await user.click(screen.getByRole("button", { name: "Sort and filter" }));
    const options = within(await screen.findByRole("group", { name: "Folders" }));
    for (const name of ["Folder a", "Folder d"])
      await user.click(options.getByRole("button", { name }));
    await user.keyboard("{Escape}");
    expect(headings()).toEqual(["Folder a", "Folder c", "Folder b", "Folder d"]);
  });

  test("the line straddles whole groups and a drop moves folders to either end without changing pins", () => {
    const { button, over, drop, line, source } = fourFolders();
    const names = () => headings().map((name) => name?.at(-1));
    expect(names()).toEqual(["d", "a", "b", "c"]);
    for (const id of ["a", "b", "c", "d"]) expect(button(id).closest("li")?.draggable).toBe(true);
    fireEvent.dragStart(button("b"));
    over("d", 104);
    expect(line()?.nextElementSibling).toBe(button("d").closest("li"));
    expect(line()?.firstElementChild?.className).toContain("h-[2px] bg-accent");
    expect(names()).toEqual(["d", "a", "b", "c"]);
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
    drop("d", 104);
    expect(line()).toBeNull();
    expect(names()).toEqual(["b", "d", "a", "c"]);
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
    fireEvent.dragStart(button("d"));
    over("c", 129);
    expect(line()?.previousElementSibling).toBe(row("Also in c").closest("li"));
    drop("c", 129);
    expect(names()).toEqual(["b", "a", "c", "d"]);
    expect(titles("Sessions")).toEqual(["In b", "In a", "In c", "Also in c", "In d"]);
    expect(readSavedSetting("sidebar.folderOrder")).toEqual([
      "project:b",
      "project:a",
      "project:c",
      "project:d",
    ]);
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(["project:d"]);
    expect(button("d").closest("li")?.querySelector("[data-pinned]")).toBeTruthy();
    act(() =>
      source.put({
        sessions: [
          session("sent", { project: "d", lastActivity: Date.now() + 1, title: "Just sent" }),
        ],
      }),
    );
    expect(names()).toEqual(["b", "a", "c", "d"]);
    expect(titles("Sessions").slice(-2)).toEqual(["Just sent", "In d"]);
  });

  test("Escape, an outside drop, dragging back and an adjacent drop save nothing", () => {
    const { button, over, drop, line } = fourFolders();
    for (const cancel of [
      () => fireEvent.keyDown(window, { key: "Escape" }),
      () => fireEvent.drop(document.body),
      () => fireEvent.dragEnd(button("a")),
      () => {
        over("a", 104);
        drop("a", 104);
      },
      () => {
        over("d", 122);
        drop("d", 122);
      },
      () => {
        over("b", 101);
        drop("b", 101);
      },
    ]) {
      fireEvent.dragStart(button("a"));
      over("c", 120);
      expect(line()).toBeTruthy();
      cancel();
      expect(line()).toBeNull();
      fireEvent.drop(button("c"));
      expect(readSavedSetting("sidebar.folderOrder")).toEqual([]);
      expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
    }
  });

  test.each([
    { side: "before", lastSeen: 129, released: 104, expected: ["d", "a", "b", "c"] },
    { side: "after", lastSeen: 104, released: 129, expected: ["d", "b", "a", "c"] },
  ])(
    "a quick drop lands $side the heading, where the pointer was released",
    ({ lastSeen, released, expected }) => {
      const { button, over, drop } = fourFolders();
      fireEvent.dragStart(button("a"));
      over("b", lastSeen);
      drop("b", released);
      expect(headings().map((name) => name?.at(-1))).toEqual(expected);
    },
  );

  test("Alt and an arrow keep the name focused and scroll one visible position at a time", async () => {
    const { user, button } = fourFolders();
    const first = button("d");
    first.focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
    const a = button("a");
    const scroll = vi.fn();
    a.scrollIntoView = scroll;
    a.focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
    expect(headings()[0]).toBe("Folder a");
    expect(document.activeElement).toBe(a);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    await user.keyboard("{Alt>}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{/Alt}");
    expect(scroll).toHaveBeenCalledTimes(4);
    expect(document.activeElement).toBe(a);
    expect(headings().at(-1)).toBe("Folder a");
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(["project:d"]);
  });

  test.each([
    { limit: "count", saved: Array.from({ length: 1024 }, (_, i) => "project:missing" + i) },
    {
      limit: "bytes",
      saved: Array.from({ length: 64 }, (_, i) => "project:" + i + "é".repeat(249) + "x"),
    },
  ])(
    "an order over the $limit limit leaves automatic and the earlier sequence intact",
    ({ saved }) => {
      writeSavedSetting("sidebar.folderOrder", saved);
      const { button } = fourFolders();
      fireEvent.keyDown(button("a"), { altKey: true, key: "ArrowUp" });
      expect(screen.getByRole("alert").textContent).toContain("folder order is too large to save");
      expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
      expect(readSavedSetting("sidebar.folderOrder")).toEqual(saved);
    },
  );

  test("a full order can still be unpinned", async () => {
    writeSavedSetting("sidebar.grouping", "project");
    const pins = ["project:p1", ...Array.from({ length: 1023 }, (_, i) => "project:" + i)];
    writeSavedSetting("sidebar.pinnedFolders", pins);
    const { user } = start([session("a"), session("b", { project: "p2" })]);
    await user.click(screen.getByRole("button", { name: "Actions for api-gateway" }));
    expect(
      (await screen.findByRole("menuitem", { name: "Pin" })).getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Actions for whaleshark" }));
    await user.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(pins.slice(1));
  });

  test.each([false, true])(
    "the folder menu and order follow server support (%s)",
    async (supported) => {
      writeSavedSetting("sidebar.grouping", "project");
      writeSavedSetting("sidebar.pinnedFolders", ["project:p2"]);
      const source = createMockSource({
        projects,
        sessions: [
          session("a", { lastActivity: T0 }),
          session("b", { project: "p2", lastActivity: T0 - minute }),
        ],
      });
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        machine: "studio",
        live: true,
        tooOld: false,
        state: connectedState(1, "1", supported ? ["folder-pins"] : []),
      });
      const { user } = renderApp({ source });
      expect(headings()).toEqual(
        supported ? ["api-gateway", "whaleshark"] : ["whaleshark", "api-gateway"],
      );
      expect(screen.getByRole("button", { name: "api-gateway" }).closest("li")?.draggable).toBe(
        supported,
      );
      await user.click(screen.getByRole("button", { name: "Actions for api-gateway" }));
      await screen.findByRole("menuitem", { name: "Folder settings" });
      expect(!!screen.queryByRole("menuitem", { name: "Unpin" })).toBe(supported);
      expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
    },
  );

  test("the groups follow the setting, and a row shows its folder's icon where no heading names the folder", () => {
    startCards();
    expect(headings()).toEqual(["Needs you", "Recent"]);
    expect(titles("Sessions")).toEqual(["Review", "Pinned work", "Restore"]);
    const icon = (title: string) => card(title).querySelector("[data-project-icon]");
    expect(card("Pinned work").querySelector("[data-pinned]")).toBeNull();
    expect(card("Pinned work").getAttribute("aria-label")).toContain("pinned");
    expect(card("Pinned work").querySelector('[data-icon="merged"]')).toBeTruthy();
    expect(icon("Pinned work")).toBeTruthy();
    act(() => writeSavedSetting("sidebar.grouping", "project"));
    expect(headings()).toEqual(["Needs you", "whaleshark"]);
    expect(icon("Pinned work")).toBeNull();
    expect(icon("Review")).toBeTruthy();
    act(() => writeSavedSetting("sidebar.grouping", "machine"));
    expect(headings()).toEqual(["Needs you", "studio"]);
    expect(icon("Pinned work")).toBeTruthy();
  });

  test("private projects share the last heading after ordinary folders", () => {
    const source = createMockSource({
      projects: [
        project("p1", "Home"),
        ...["p2", "p3"].map((id) => ({
          ...project(id, "Without a folder"),
          withoutFolder: true as const,
        })),
      ],
      sessions: [
        session("a", { title: "One", project: "p2", lastActivity: Date.now() }),
        session("b", { title: "Two", project: "p3", lastActivity: Date.now() - minute }),
        session("c", { title: "Three", lastActivity: Date.now() - hour }),
      ],
    });
    renderApp({ source });
    act(() => writeSavedSetting("sidebar.grouping", "project"));
    expect(headings()).toEqual(["Home", "Without a folder"]);
    const special = screen.getByRole("heading", { name: "Without a folder" });
    expect(special.closest("li")?.draggable).toBe(false);
    fireEvent.dragStart(screen.getByRole("button", { name: "Home" }));
    expect(fireEvent.dragOver(special)).toBe(true);
    fireEvent.drop(special);
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
    expect(titles("Sessions")).toEqual(["Three", "One", "Two"]);
    expect(card("One").querySelector("[data-project-icon]")).toBeNull();
  });

  test("the heading of a project names its computer when another project has the same name", () => {
    startCards(studio, ["whaleshark", "whaleshark"]);
    act(() => writeSavedSetting("sidebar.grouping", "project"));
    expect(headings()).toEqual(["Needs you", "whaleshark on studio"]);
  });

  test("manual wake needs support on every selected computer", () => {
    const root: SessionSource = createMockSource({ projects, sessions: [] });
    const remote = createMockSource({ projects, sessions: [] });
    root.forMachine = (machine) => (machine === "other" ? remote : root);
    const first = session("first");
    const other = session("second", { machine: "other" });
    remote.getConnection = () => studio.connection;
    expect(canWaitForPerson(root, [first])).toBe(true);
    expect(canWaitForPerson(root, [other])).toBe(false);
    expect(canWaitForPerson(root, [first, other])).toBe(false);
    remote.getConnection = () => ({
      source: "server",
      state: connectedState(1, "1", [manualWakeFeature]),
      machine: "other",
      live: true,
      tooOld: false,
    });
    expect(canWaitForPerson(root, [first, other])).toBe(true);
  });

  test("leaving an untitled session after another device names it sends no rename", async () => {
    const fake = fakeServer(connectedState(1));
    const source = sourceOf(fake);
    await flush();
    fake.subscribed(1, {
      epoch: "e",
      seq: 1,
      reset: true,
      entities: [sessionEntity("s1", 1, { title: "" })],
    });
    await flush();
    const { user } = renderApp({ source });
    row("New session").focus();
    await user.keyboard("{F2}Mine");
    expect(screen.getByDisplayValue("Mine")).toBeTruthy();
    await act(async () => fake.changed(1, "e", 1, 2, [sessionEntity("s1", 2, { title: "New" })]));
    await user.tab();
    expect(fake.requests.filter((r) => r.method === "sessions.rename")).toEqual([]);
    expect(row("New")).toBeTruthy();
  });

  test.each([false, true])("the server advertises manual wake: %s", async (supported) => {
    const fake = fakeServer(connectedState(1, "1", supported ? [manualWakeFeature] : []));
    const source = sourceOf(fake);
    await flush();
    fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [sessionEntity("s1", 1)] });
    await flush();
    const { user } = renderApp({ source });
    const item = card("Title s1");
    await user.hover(item);
    await user.click(within(item.parentElement!).getByRole("button", { name: "Snooze" }));
    await screen.findByRole("menuitem", { name: "Monday, Mon 09:00" });
    const manual = screen.queryByRole("menuitem", { name: "Until I wake it" });
    if (!supported) {
      expect(manual).toBeNull();
      return;
    }
    expect(manual).toBe(screen.getAllByRole("menuitem").at(-2));
    await user.click(manual!);
    expect(fake.requests.find(({ method }) => method === "sessions.snooze")?.params).toEqual({
      session: "s1",
      until: untilWoken,
    });
    await act(async () => fake.replyTo("sessions.snooze", result({})));
  });

  test("Until I wake it hides the session until Wake now", async () => {
    const { source, user } = startCards();
    const item = card("Restore");
    await user.hover(item);
    await user.click(within(item.parentElement!).getByRole("button", { name: "Snooze" }));
    const manual = await screen.findByRole("menuitem", { name: "Until I wake it" });
    expect(screen.getAllByRole("menuitem").at(-1)?.textContent).toBe("Choose a time…");
    await user.click(manual);
    await waitFor(() =>
      expect(source.getState()!.sessions.find((s) => s.id === "plain")?.snoozedUntil).toBe(
        untilWoken,
      ),
    );
    expect(screen.queryByRole("button", { name: /^Restore,/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    expect(card("Restore").textContent).toContain("Until you wake it");
    fireEvent.contextMenu(card("Restore"));
    await user.click(await screen.findByRole("menuitem", { name: "Wake now" }));
    await waitFor(() => expect(titles("Sessions")).toContain("Restore"));
  });

  test("a replacement snooze cancels the old Undo", async () => {
    const { source, user } = startCards();
    const item = card("Restore");
    await user.hover(item);
    await user.click(within(item.parentElement!).getByRole("button", { name: "Snooze" }));
    await user.click(await screen.findByRole("menuitem", { name: /^For 1 hour,/ }));
    await screen.findByRole("button", { name: "Undo" });
    await act(async () => {
      await source.snooze("plain", Date.now() + 3 * hour);
    });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("session card actions snooze and archive without opening the session", async () => {
    const { source, user } = startCards();
    const snooze = vi.spyOn(source, "snooze");
    const archive = vi.spyOn(source, "archive");
    const row = card("Restore");
    await user.hover(row);
    within(row.parentElement!).getByRole("button", { name: "Snooze" }).focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: /^For 1 hour,/ }));
    await waitFor(() => expect(snooze).toHaveBeenCalledWith("plain", expect.any(Number)));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(card("Restore")).toBeTruthy();
    const pinned = card("Pinned work");
    await user.hover(pinned);
    await user.click(within(pinned.parentElement!).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("pinned"));
    expect(screen.queryByRole("button", { name: /^Pinned work,/ })).toBeNull();
  });

  test("a row that needs the person can be pinned from the row, and not put away", async () => {
    const { source, user } = startCards();
    const pin = vi.spyOn(source, "pin");
    const row = card("Review");
    await user.hover(row);
    const actions = within(row.parentElement!);
    expect(actions.queryByRole("button", { name: "Archive" })).toBeNull();
    await user.click(actions.getByRole("button", { name: "Pin" }));
    expect(pin).toHaveBeenCalledExactlyOnceWith("waiting");
    expect(
      await within(card("Review").parentElement!).findByRole("button", { name: "Unpin" }),
    ).toBeTruthy();
  });

  test("pinning and unpinning a session each offer Undo", async () => {
    const { source, user } = start([
      session("a", { title: "A", pinnedAt: 1 }),
      session("b", { title: "B", pinnedAt: 2 }),
      session("c", { title: "C", pinnedAt: 3 }),
      session("plain", { title: "Restore" }),
    ]);
    const unpin = vi.spyOn(source, "unpin");
    const act = async (title: string, name: string) => {
      await user.hover(card(title));
      await user.click(within(card(title).parentElement!).getByRole("button", { name }));
    };
    await act("Restore", "Pin");
    expect(await screen.findByText("Session pinned")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(unpin).toHaveBeenCalledExactlyOnceWith("plain"));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(titles("Sessions")).toEqual(["C", "B", "A", "Restore"]);
    await act("B", "Unpin");
    expect(await screen.findByText("Session unpinned")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(titles("Sessions")).toEqual(["C", "B", "A", "Restore"]));
  });

  test("a session whose computer is not connected keeps its mark, names the computer and says so to a screen reader", () => {
    startCards({ ...studio, active: false });
    const away = card("Restore");
    expect(mark("Review")).toEqual(["asks", "Needs you: Approval"]);
    expect(within(away).getByTitle("studio is not connected").textContent).toBe("studio");
    const description = document.getElementById(away.getAttribute("aria-describedby")!)!;
    expect(description.textContent).toContain("On studio, not connected (last known state)");
  });

  test("a computer that syncs after it connected keeps the marks of its sessions", () => {
    startCards({ ...studio, connection: { ...studio.connection, live: false } as never });
    expect(mark("Review")).toEqual(["asks", "Needs you: Approval"]);
  });
});

describe("dragging a quick action", () => {
  const pointer = { button: 0, buttons: 1, pointerId: 7, pointerType: "mouse", isPrimary: true };
  const rowOf = (id: string) => row("Session " + id);
  const preview = () =>
    Array.from(document.querySelectorAll("[data-preview]"), (mark) => [
      mark.closest<HTMLElement>("[data-session]")?.dataset.session,
      mark.textContent,
    ]);
  function press(id: string, label = "Archive") {
    const item = rowOf(id);
    fireEvent.pointerOver(item);
    const button = within(item.parentElement!).getByRole("button", { name: label });
    const capture = vi.fn();
    button.setPointerCapture = capture;
    fireEvent.pointerDown(button, pointer);
    expect(capture).toHaveBeenCalledWith(pointer.pointerId);
    return button;
  }
  const move = (id: string) => fireEvent.pointerMove(rowOf(id), pointer);
  const release = (id: string) => fireEvent.pointerUp(rowOf(id), { ...pointer, buttons: 0 });
  const rows = ["a", "b", "c", "d", "e"].map((id, index) =>
    session(id, { lastActivity: T0 - minute * index, state: id === "c" ? "working" : "done" }),
  );

  test("uses the row under a captured pointer and cancels if the primary button is lost", async () => {
    const { source } = start(rows);
    const archive = vi.spyOn(source, "archive");
    const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: (_x: number, y: number) => (y === 100 ? rowOf("b") : rowOf("d")),
    });
    onTestFinished(() => {
      if (original) Object.defineProperty(document, "elementFromPoint", original);
      else Reflect.deleteProperty(document, "elementFromPoint");
    });
    const button = press("d");
    fireEvent.pointerMove(button, { ...pointer, clientY: 100, pointerId: 9 });
    expect(preview()).toEqual([]);
    fireEvent.pointerMove(button, { ...pointer, clientY: 100 });
    expect(preview()).toEqual([
      ["b", "Archive"],
      ["d", "Archive"],
    ]);
    fireEvent.pointerMove(button, { ...pointer, buttons: 0 });
    expect(preview()).toEqual([]);
    fireEvent.click(button);
    expect(archive).not.toHaveBeenCalled();
    press("d");
    fireEvent.pointerMove(button, { ...pointer, clientY: 100 });
    fireEvent.pointerUp(button, { ...pointer, clientY: 100, buttons: 0 });
    await screen.findByText("2 sessions archived");
    expect(archive.mock.calls).toEqual([["b"], ["d"]]);
  });

  test("a reconnect during a press cannot turn the click into a request on the new connection", () => {
    const { source } = start(rows);
    const archive = vi.spyOn(source, "archive");
    const button = press("a");
    vi.spyOn(source, "getConnection").mockReturnValue({ source: "sample" });
    fireEvent.pointerUp(button, { ...pointer, buttons: 0 });
    fireEvent.click(button);
    expect(archive).not.toHaveBeenCalled();
  });

  test("clicking a drawer action without dragging changes just that row and keeps the conversation", async () => {
    const { user, source } = start([
      session("open"),
      session("a", { snoozedUntil: T0 + hour }),
      session("b", { snoozedUntil: untilWoken }),
      session("c", { archivedAt: T0 - hour }),
      session("d", { archivedAt: T0 - day }),
    ]);
    const wake = vi.spyOn(source, "wake");
    const restore = vi.spyOn(source, "unarchive");
    await user.click(rowOf("open"));
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    await user.hover(rowOf("a"));
    await user.click(within(rowOf("a").parentElement!).getByRole("button", { name: "Wake now" }));
    await screen.findByText("Session woken");
    expect(wake).toHaveBeenCalledExactlyOnceWith("a", T0 + hour);
    expect(titles("Snoozed")).toEqual(["Session b"]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(titles("Snoozed")).toEqual(["Session a", "Session b"]));
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await user.hover(await screen.findByRole("button", { name: /^Session d,/ }));
    await user.click(within(rowOf("d").parentElement!).getByRole("button", { name: "Unarchive" }));
    await screen.findByText("Session unarchived");
    expect(restore).toHaveBeenCalledExactlyOnceWith("d");
    expect(titles("Archived")).toEqual(["Session c"]);
    expect(rowOf("open").getAttribute("aria-current")).toBe("page");
  });

  test("previews the inclusive range, skips a working session and shrinks before one release", async () => {
    const { user, source } = start(rows);
    const archive = vi.spyOn(source, "archive");
    await user.click(rowOf("e"));
    const button = press("a");
    move("d");
    expect(preview()).toEqual([
      ["a", "Archive"],
      ["b", "Archive"],
      ["d", "Archive"],
    ]);
    move("c");
    expect(preview()).toEqual([
      ["a", "Archive"],
      ["b", "Archive"],
    ]);
    expect(archive).not.toHaveBeenCalled();
    release("c");
    fireEvent.click(button);
    expect(preview()).toEqual([]);
    await screen.findByText("2 sessions archived");
    expect(archive.mock.calls).toEqual([["a"], ["b"]]);
    expect(rowOf("e").getAttribute("aria-current")).toBe("page");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(titles("Sessions")).toEqual(rows.map(({ title }) => title));
  });

  test.each(["Escape", "cancel", "capture", "blur", "released elsewhere"])(
    "cancels on %s and swallows the following click",
    async (reason) => {
      const { source, user } = start(rows);
      const archive = vi.spyOn(source, "archive");
      const button = press("d");
      move("b");
      expect(preview()).toEqual([
        ["b", "Archive"],
        ["d", "Archive"],
      ]);
      if (reason === "Escape") fireEvent.keyDown(button, { key: "Escape" });
      if (reason === "cancel") fireEvent.pointerCancel(button, pointer);
      if (reason === "capture") fireEvent.lostPointerCapture(button, pointer);
      if (reason === "blur") fireEvent.blur(window);
      if (reason === "released elsewhere")
        fireEvent.pointerUp(document.body, { ...pointer, buttons: 0 });
      expect(preview()).toEqual([]);
      fireEvent.pointerUp(button, { ...pointer, buttons: 0 });
      fireEvent.click(button);
      expect(archive).not.toHaveBeenCalled();
      await user.click(rowOf("d"));
      expect(rowOf("d").getAttribute("aria-current")).toBe("page");
    },
  );

  test("does not cross lists and acts upward from Snoozed and Archived", async () => {
    const { source, user } = start([
      session("a"),
      session("b", { snoozedUntil: T0 + hour }),
      session("c", { snoozedUntil: untilWoken }),
      session("d", { archivedAt: T0 - hour }),
      session("e", { archivedAt: T0 - day }),
    ]);
    const archive = vi.spyOn(source, "archive");
    const wake = vi.spyOn(source, "wake");
    const unarchive = vi.spyOn(source, "unarchive");
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    press("a");
    move("b");
    expect(preview()).toEqual([]);
    release("b");
    expect(archive).not.toHaveBeenCalled();
    press("c", "Wake now");
    move("b");
    expect(preview()).toEqual([
      ["b", "Wake now"],
      ["c", "Wake now"],
    ]);
    release("b");
    await screen.findByText("2 sessions woken");
    expect(wake).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await screen.findByRole("button", { name: /^Session e,/ });
    press("e", "Unarchive");
    move("d");
    expect(preview()).toEqual([
      ["d", "Unarchive"],
      ["e", "Unarchive"],
    ]);
    release("d");
    await screen.findByText("2 sessions unarchived");
    expect(unarchive.mock.calls).toEqual([["d"], ["e"]]);
    expect(archive).not.toHaveBeenCalled();
  });

  test("confirms the affected family once, restores pins and leaves a separate archive alone", async () => {
    const { user, source } = start([
      session("a", { pinnedAt: T0 - minute }),
      session("b", { parent: "a" }),
      session("c", { parent: "a", archivedAt: T0 - day }),
      session("d", { pinnedAt: T0 - hour }),
    ]);
    const archive = vi.spyOn(source, "archive");
    const unarchive = vi.spyOn(source, "unarchive");
    await user.click(screen.getByRole("button", { name: "Show subagents of Session a" }));
    const original = titles("Sessions");
    press("a");
    move("d");
    expect(preview()).toEqual([
      ["a", "Archive"],
      ["b", "Archive"],
      ["d", "Archive"],
    ]);
    release("d");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Known unarchived subagents: 1");
    expect(dialog.textContent).toContain("Undo won’t restore them");
    expect(archive).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    await screen.findByText("3 sessions archived");
    expect(archive.mock.calls).toEqual([["a"], ["d"]]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(titles("Sessions")).toEqual(original));
    expect(unarchive.mock.calls).toEqual([["a"], ["d"]]);
    expect(source.getState()?.archivedCount).toBe(1);
    expect(source.getState()?.sessions.find((entry) => entry.id === "a")?.pinnedAt).toBe(
      T0 - minute,
    );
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

  test("moving waits for the agent and stays hidden without server support", async () => {
    const { source, user } = start([session("a", { title: "Active", state: "working" })]);
    const move = vi.spyOn(source, "moveToFolder");
    const menu = await openMenu("Active");
    const blocked = within(menu).getByRole("menuitem", { name: /Move to folder/ });
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    expect(blocked.textContent).toContain("Wait for the agent");
    await closeMenu(user);
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      state: connectedState(1, "0.0.0", []),
      machine: "studio",
      live: true,
      tooOld: false,
    });
    await openMenu("Active");
    expect(menuItems().some((label) => label?.startsWith("Move to folder"))).toBe(false);
    await closeMenu(user);
    expect(move).not.toHaveBeenCalled();
  });

  test("a row can move without opening it and the open session can search, retry and keep its draft", async () => {
    restoreRealTimers();
    const { source, user } = start([
      session("a", { title: "Alpha" }),
      session("b", { title: "Beta", worktree: { branch: "topic", state: "ready" } }),
    ]);
    const move = vi.spyOn(source, "moveToFolder");
    act(() => showView({ kind: "session", id: "a" }));
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    await user.type(box, "draft");
    const pick = async () => {
      await user.click(await screen.findByRole("menuitem", { name: "Move to folder…" }));
      const field = await screen.findByRole("combobox", { name: "Search folders" });
      await waitFor(() => expect(document.activeElement).toBe(field));
      return field;
    };
    await openMenu("Beta");
    await pick();
    expect(screen.getByText(/uncommitted changes stay/)).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(move).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(move).toHaveBeenCalledExactlyOnceWith("b", "p1", "no-folder");
    await screen.findByText("Moved to No folder.");
    expect(box.value).toBe("draft");
    expect(box.isConnected).toBe(true);
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    const field = await pick();
    await user.type(field, "gateway");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    move.mockResolvedValueOnce({ ok: false, failure: { message: "Folder busy" } });
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Folder busy")).toBeTruthy();
    await user.click(screen.getByRole("option", { name: /api-gateway/ }));
    await screen.findByText("Moved to api-gateway.");
    expect(move).toHaveBeenLastCalledWith("a", "p1", "p2");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
      "draft",
    );
  });

  test("undoing Archive restores a timed subagent snooze and skips an expired one", async () => {
    writeSavedSetting("ask.archive", false);
    const { user, source } = start([
      session("a", { title: "Parent" }),
      session("b", { parent: "a", snoozedUntil: T0 + hour }),
      session("c", { parent: "b", snoozedUntil: T0 + minute }),
    ]);
    fireEvent.contextMenu(row("Parent"));
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(
      source.getState()!.sessions.every((s) => s.archivedAt !== null && s.snoozedUntil === null),
    ).toBe(true);
    const snooze = vi.spyOn(source, "snooze");
    vi.setSystemTime(T0 + minute);
    await user.click(undo);
    expect(snooze).toHaveBeenCalledExactlyOnceWith("b", T0 + hour, null);
    expect(source.getState()!.sessions.every((s) => s.archivedAt === null)).toBe(true);
  });

  test("archive Undo leaves a newer snooze alone", async () => {
    const { source, user } = start([session("a", { snoozedUntil: T0 + hour })]);
    await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
    await openMenu("Session a");
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    await act(async () => {
      await source.unarchive("a");
      await source.snooze("a", T0 + 3 * hour);
    });
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(source.getState()?.sessions[0]?.snoozedUntil).toBe(T0 + 3 * hour);
  });

  test("archive Undo restores snoozed subagents", async () => {
    const { source, user } = start([
      session("a"),
      session("b", { parent: "a", snoozedUntil: T0 + hour }),
    ]);
    await openMenu("Session a");
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    const archive = within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Archive",
    });
    expect(archive.classList.contains("bg-accent")).toBe(true);
    await user.click(archive);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(source.getState()?.sessions.find((row) => row.id === "b")?.snoozedUntil).toBe(T0 + hour);
  });

  test.each([T0 + hour, untilWoken, T0 + 1000])(
    "undoing archive restores a still valid snooze (%s)",
    async (until) => {
      const { source, user } = start([session("a", { snoozedUntil: until })]);
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      await openMenu("Session a");
      await user.click(screen.getByRole("menuitem", { name: "Archive" }));
      const snooze = vi.spyOn(source, "snooze");
      vi.setSystemTime(T0 + 2000);
      await user.click(await screen.findByRole("button", { name: "Undo" }));
      if (until <= Date.now()) expect(snooze).not.toHaveBeenCalled();
      expect(source.getState()?.sessions[0]?.snoozedUntil).toBe(until > Date.now() ? until : null);
    },
  );

  describe("opening a session", () => {
    test("a click or Enter opens the session view and sets aria-current, and only an unread session is marked read", async () => {
      const { user, source } = start([
        session("a", { title: "Fix the build", project: "p2", unread: true, unreadRevision: -4 }),
        session("b", { title: "Other" }),
      ]);
      const markRead = vi.spyOn(source, "markRead");
      expect(newSessionView()).toBeTruthy();
      await user.click(row("Fix the build"));
      expect(markRead).toHaveBeenCalledWith("a", -4);
      expect(row("Fix the build").getAttribute("aria-current")).toBe("page");
      expect(row("Fix the build").getAttribute("aria-label")).not.toContain("unread");
      expect(newSessionView()).toBeNull();
      expect(within(main()).getAllByText("api-gateway")).not.toHaveLength(0);
      expect(within(main()).getByText("Fix the build")).toBeTruthy();
      row("Other").focus();
      await user.keyboard("{Enter}");
      expect(row("Other").getAttribute("aria-current")).toBe("page");
      expect(markRead).toHaveBeenCalledOnce();
    });
  });

  describe("row menu", () => {
    test("Undo restores a pin received while the menu was open", async () => {
      const { user, source } = start([
        session("a", { title: "A", pinnedAt: 1 }),
        session("b", { title: "B" }),
        session("c", { title: "C", pinnedAt: 3 }),
      ]);
      await openMenu("B");
      expect(menuItems()).toContain("Pin");
      act(() => source.put({ sessions: [session("b", { title: "B", pinnedAt: 2 })] }));
      expect(titles("Sessions")).toEqual(["C", "B", "A"]);
      await user.click(screen.getByRole("menuitem", { name: "Unpin" }));
      await user.click(await screen.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(titles("Sessions")).toEqual(["C", "B", "A"]));
    });

    const places = [
      "Changes",
      "Files",
      "Terminal",
      "Browser",
      "Linked PRs and issues",
      "Subagents",
    ];
    test("its items depend on where the row is, and Mark as read, Pin and Archive call their actions", async () => {
      const { user, source } = start([
        needing("n", "approval", T0, { title: "Asking" }),
        session("s", { title: "Listed", unread: true }),
        session("p", { title: "Held", pinnedAt: T0 }),
        session("z", { title: "Asleep", snoozedUntil: T0 + hour }),
        session("x", { title: "Gone", archivedAt: T0 }),
      ]);
      await openMenu("Asking");
      expect(menuItems()).toEqual([
        ...places,
        "Pin",
        "Automatic archive",
        "Rename",
        "Suggest a new name",
        "Mark as unread",
        "Copy session ID",
        "Move to folder…Wait for the agent to finish or stop it first.",
        "Move to worktree…",
        "Move into a project…",
        "Details",
      ]);
      await closeMenu(user);
      await openMenu("Listed");
      expect(menuItems()).toEqual([
        ...places,
        "Pin",
        "Automatic archive",
        "Rename",
        "Suggest a new name",
        "Mark as read",
        "Snooze",
        "Archive",
        "Copy session ID",
        "Move to folder…",
        "Move to worktree…",
        "Move into a project…",
        "Details",
      ]);
      await closeMenu(user);
      await openMenu("Held");
      expect(menuItems()[places.length]).toBe("Unpin");
      await closeMenu(user);
      for (const [item, action] of [
        ["Mark as read", "markRead"],
        ["Pin", "pin"],
        ["Archive", "archive"],
      ] as const) {
        const spy = vi.spyOn(source, action);
        await openMenu("Listed");
        await user.click(screen.getByRole("menuitem", { name: item }));
        expect(spy).toHaveBeenCalledWith("s");
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      }
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      await openMenu("Asleep");
      expect(menuItems()).toEqual([
        ...places,
        "Automatic archive",
        "Rename",
        "Suggest a new name",
        "Mark as unread",
        "Wake now",
        "Archive",
        "Copy session ID",
        "Move to folder…",
        "Move to worktree…",
        "Move into a project…",
        "Details",
      ]);
      await closeMenu(user);
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      await openMenu("Gone");
      expect(menuItems()).toEqual([
        ...places,
        "Automatic archive",
        "Rename",
        "Suggest a new name",
        "Mark as unread",
        "Unarchive",
        "Delete",
        "Copy session ID",
        "Details",
      ]);
    });

    test("the archive offers Delete only when the computer advertises it", async () => {
      const { user, source } = start([session("a", { title: "Old work", archivedAt: T0 - hour })]);
      const connection = vi.spyOn(source, "getConnection");
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      for (const supported of [true, false]) {
        connection.mockReturnValue({
          source: "server",
          state: connectedState(1, "0.0.0", supported ? ["delete-session"] : []),
          machine: "studio",
          live: true,
          tooOld: false,
        });
        await openMenu("Old work");
        expect(menuItems()).toContain("Unarchive");
        expect(menuItems().includes("Delete")).toBe(supported);
        await user.keyboard("{Escape}");
      }
    });

    test.each([
      { remove: false, notice: "Files kept" },
      { remove: true, notice: null },
      { remove: true, notice: "Could not delete all the files" },
    ])("private file deletion and remaining files %o", async ({ remove, notice }) => {
      const path = "/data/without-folder/project";
      const { user, remove: send } = await openDelete({
        folder: { path, bytes: 123, shared: false },
      });
      send.mockResolvedValue({ ok: true, value: notice ? { keptPath: path } : {} });
      const choice = await screen.findByRole("checkbox", { name: "Also delete the files" });
      expect(choice.getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText("Private folder (123 bytes)")).toBeTruthy();
      expect(screen.getByText(path)).toBeTruthy();
      if (remove) await user.click(choice);
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(send.mock.calls).toEqual([remove ? ["a", true] : ["a"]]);
      if (notice)
        expect((await screen.findByRole("dialog", { name: notice })).textContent).toContain(path);
      else expect(screen.queryByRole("dialog")).toBeNull();
    });

    test.each([true, false])(
      "no file deletion for shared or unmeasurable private folders (shared %s)",
      async (shared) => {
        const { dialog } = await openDelete({
          folder: { path: "/data/without-folder/shared", shared, ...(shared && { bytes: 450 }) },
        });
        expect(dialog.textContent).toContain(
          shared ? "Another session uses this folder" : "size unavailable",
        );
        expect(within(dialog).queryByRole("checkbox")).toBeNull();
        expect(
          within(dialog).getByRole("button", { name: "Delete" }).hasAttribute("disabled"),
        ).toBe(false);
      },
    );

    async function openDelete(preview: Result<"sessions.privateFiles"> | "legacy" = {}) {
      const { user, source } = start([session("a", { title: "Old work", archivedAt: T0 - hour })]);
      const remove = vi.spyOn(source, "deleteSession");
      const check = vi.spyOn(source, "privateFiles");
      if (preview !== "legacy") check.mockResolvedValue({ ok: true, value: preview });
      else
        vi.spyOn(source, "getConnection").mockReturnValue({
          source: "server",
          state: connectedState(1, "0.0.0", ["delete-session"]),
          machine: "studio",
          live: true,
          tooOld: false,
        });
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      await openMenu("Old work");
      await user.click(screen.getByRole("menuitem", { name: "Delete" }));
      const dialog = await screen.findByRole("dialog", { name: "Delete “Old work”?" });
      return { user, source, dialog, remove, check };
    }

    const tree = { folder: "/data/worktrees/api/fix-login", branch: "ws/fix-login" };
    const print = "a".repeat(64);
    const removable = { ...tree, state: "removable", commits: 0, fingerprint: print };
    const offer = "Also remove the worktree";

    test.each([
      [
        { ...removable },
        "The worktree stays unless you remove it too. Nothing in it is changed, and its commits are also elsewhere.",
      ],
      [
        { ...removable, commits: 1 },
        "Nothing in it is changed. 1 commit is only on this branch, so the branch stays.",
      ],
      [
        { ...removable, commits: 1000 },
        "1,000 or more commits are only on this branch, so the branch stays.",
      ],
      [
        { ...tree, state: "changes", files: 1, commits: 0 },
        "1 file in the worktree has changes that are nowhere else, so the worktree stays.",
      ],
      [
        { ...tree, state: "changes", files: 1200, commits: 2 },
        "1,200 files in the worktree have changes that are nowhere else, so the worktree stays. 2 commits are also only there.",
      ],
      [{ ...tree, state: "shared" }, "Another session uses this worktree, so it stays."],
      [
        { ...tree, state: "missing" },
        "The worktree’s folder is already gone. Nothing is removed from the disk.",
      ],
      [
        { ...tree, state: "kept", message: "Git has the worktree locked." },
        "The worktree stays. Git has the worktree locked.",
      ],
      [{ ...tree, state: "asleep", message: "Something new." }, "The worktree stays."],
    ])("Delete says what becomes of the worktree %o", async (worktree, words) => {
      const { dialog, user, remove } = await openDelete({ worktree });
      expect(await within(dialog).findByText(words, { exact: false })).toBeTruthy();
      const text = dialog.textContent;
      expect(text).toContain("This cannot be undone.");
      expect(text).toContain("Worktree on the branch " + tree.branch);
      expect(text).toContain(tree.folder);
      expect(text).not.toContain("Files in the folder stay");
      expect(text).not.toContain("Something new");
      const choice = within(dialog).queryByRole("checkbox");
      expect(choice?.getAttribute("aria-checked")).toBe(
        worktree.state === "removable" ? "false" : undefined,
      );
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));
      expect(remove).toHaveBeenCalledExactlyOnceWith("a");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("Space chooses to remove the worktree, and the choice is not remembered", async () => {
      const { user, remove } = await openDelete({ worktree: removable });
      const box = () => screen.findByRole("checkbox", { name: new RegExp("^" + offer) });
      (await box()).focus();
      await user.keyboard(" ");
      expect((await box()).getAttribute("aria-checked")).toBe("true");
      expect(screen.getByText(/such as installed packages/)).toBeTruthy();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(remove).not.toHaveBeenCalled();
      await openMenu("Old work");
      await user.click(screen.getByRole("menuitem", { name: "Delete" }));
      expect((await box()).getAttribute("aria-checked")).toBe("false");
      await user.click(await box());
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(remove).toHaveBeenCalledExactlyOnceWith("a", undefined, print);
      expect(screen.queryByText("Old work")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("a worktree that stayed is reported once its session is long gone", async () => {
      const { user, source, remove } = await openDelete({ worktree: removable });
      let reply = (_: Awaited<ReturnType<typeof source.deleteSession>>) => {};
      remove.mockImplementation(() => {
        source.remove({ sessions: ["a"] });
        return new Promise((resolve) => (reply = resolve));
      });
      await user.click(await screen.findByRole("checkbox"));
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(screen.queryByText("Old work")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      const message = "The worktree has uncommitted changes.";
      await act(async () =>
        reply({ ok: true, value: { keptWorktree: { folder: tree.folder, message } } }),
      );
      const told = await screen.findByRole("dialog", { name: "Could not remove the worktree" });
      expect(told.textContent).toContain(
        "The session was deleted, but its worktree is still here.",
      );
      expect(told.textContent).toContain(tree.folder);
      expect(told.textContent).toContain(message);
    });

    test("a check that is too old leaves the session and asks to check again", async () => {
      const { user, remove } = await openDelete({ worktree: removable });
      const message = "Check the worktree again before removing it";
      remove.mockResolvedValue({ ok: false, failure: { code: "invalid_params", message } });
      await user.click(await screen.findByRole("checkbox"));
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect((await screen.findAllByText(message, { exact: false })).length).toBeGreaterThan(0);
      expect(row("Old work")).toBeTruthy();
      expect(remove).toHaveBeenCalledOnce();
    });

    test("a session without a worktree gets the question of before", async () => {
      const { dialog } = await openDelete({});
      expect(
        await within(dialog).findByText("This cannot be undone. Files in the folder stay."),
      ).toBeTruthy();
      const confirm = within(dialog).getByRole("button", { name: "Delete" });
      expect(confirm.classList.contains("bg-error")).toBe(true);
      expect(within(dialog).queryByRole("checkbox")).toBeNull();
    });

    test.each([
      { title: "New title", archivedAt: T0 - hour },
      { title: "Old work", archivedAt: T0 },
    ])("Delete closes when the archived row changes to %o", async (change) => {
      const { source, user, remove } = await openDelete({
        folder: { path: "/data/without-folder/project", bytes: 123, shared: false },
      });
      await user.click(await screen.findByRole("checkbox", { name: "Also delete the files" }));
      act(() => source.put({ sessions: [session("a", change)] }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(remove).not.toHaveBeenCalled();
    });

    test("restoring a session permanently closes Delete", async () => {
      const { source } = await openDelete();
      act(() => source.put({ sessions: [session("a")] }));
      expect(screen.queryByRole("dialog")).toBeNull();
      act(() =>
        source.put({ sessions: [session("a", { title: "Old work", archivedAt: T0 - hour })] }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("permanent deletion clears only its own saved draft", async () => {
      const { source } = start([session("a", { archivedAt: T0 }), session("b")]);
      const machine = machineOf(source.getConnection());
      for (const id of ["a", "b"]) draftFor(id, machine).update({ text: id });
      closeMachineDrafts(machine);
      await act(async () => {
        await source.deleteSession("a");
      });
      closeMachineDrafts(machine);
      expect(draftFor("a", machine).read().text).toBe("");
      expect(unsentMessageCount(machine)).toBe(1);
    });

    test("deleting from the archive names the session and waits for confirmation", async () => {
      const { user, remove, dialog, check } = await openDelete("legacy");
      expect(dialog.textContent).toContain("This cannot be undone. Files in the folder stay.");
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(remove).not.toHaveBeenCalled();
      await openMenu("Old work");
      await user.click(screen.getByRole("menuitem", { name: "Delete" }));
      await user.click(await screen.findByRole("button", { name: "Delete" }));
      expect(check).not.toHaveBeenCalled();
      expect(remove).toHaveBeenCalledExactlyOnceWith("a");
      expect(screen.queryByText("Old work")).toBeNull();
    });

    test("a place opens the session with its tab, and says how much is there", async () => {
      const { user } = start([
        session("a", { title: "Open one" }),
        session("b", {
          title: "Other",
          context: { used: 12, limit: 100 },
          links: { pulls: 3, issues: 2, state: "open" },
        }),
      ]);
      await user.click(row("Open one"));
      await openMenu("Other");
      expect(menuItems()).toContain("Linked PRs and issues5");
      expect(menuItems()).toContain("DetailsContext 12%");
      await user.click(screen.getByRole("menuitem", { name: "Files" }));
      expect(row("Other").getAttribute("aria-current")).toBe("page");
      expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
      await openMenu("Open one");
      await user.click(screen.getByRole("menuitem", { name: "Terminal" }));
      expect(row("Open one").getAttribute("aria-current")).toBe("page");
      expect(getLayout().state.bottom).toBe(true);
      await openMenu("Open one");
      await user.click(screen.getByRole("menuitem", { name: "Terminal" }));
      expect(getLayout().state.bottom).toBe(true);
    });
  });

  describe("rename", () => {
    test.each(["", "Mine"])("another device changes the title while editing '%s'", async (text) => {
      const { user, source } = start([session("a", { title: "Old" })]);
      row("Old").focus();
      await user.keyboard("{F2}" + text);
      await act(async () => {
        await source.rename("a", "New");
      });
      const rename = vi.spyOn(source, "rename");
      await user.tab();
      if (!text) expect(rename).not.toHaveBeenCalled();
      else expect(rename).toHaveBeenCalledExactlyOnceWith("a", "Mine", "Old");
      expect(row("New")).toBeTruthy();
      if (text) {
        row("New").focus();
        await user.keyboard("{F2}");
        expect(screen.getByDisplayValue("Mine")).toBeTruthy();
      }
    });

    test("repeating the same character cannot extend a full title", async () => {
      const { user, source } = start([session("a", { title: "Old name" })]);
      const rename = vi.spyOn(source, "rename");
      row("Old name").focus();
      await user.keyboard("{F2}");
      const full = "a".repeat(maxTitleLength);
      await user.paste(full);
      await user.keyboard("xx{Enter}");
      expect(rename).toHaveBeenCalledExactlyOnceWith("a", full, "Old name");
    });

    test("pasting a title counts each whale as one character", async () => {
      const { user, source } = start([session("a", { title: "Old name" })]);
      const rename = vi.spyOn(source, "rename");
      row("Old name").focus();
      await user.keyboard("{F2}");
      const title = "🐋".repeat(60);
      await user.paste(title);
      await user.keyboard("{Enter}");
      expect(rename).toHaveBeenCalledExactlyOnceWith("a", title, "Old name");
      await user.keyboard("{F2}{Home}");
      await user.paste("a".repeat(39) + "🐋extra");
      await user.keyboard("{Enter}");
      expect(rename).toHaveBeenLastCalledWith("a", "a".repeat(39) + "🐋" + title, title);
      await user.keyboard("{F2}");
      const full = "🐋".repeat(maxTitleLength);
      await user.paste(" " + full);
      await user.keyboard("{Enter}");
      expect(rename).toHaveBeenLastCalledWith("a", full, "a".repeat(39) + "🐋" + title);
    });

    test("a concurrent rename keeps the newer name and the typed replacement", async () => {
      const { user, source } = start([session("a")]);
      row("Session a").focus();
      await user.keyboard("{F2}Mine");
      act(() => source.put({ sessions: [session("a", { title: "Theirs" })] }));
      await user.keyboard("{Enter}");
      expect(source.getState()?.sessions[0]?.title).toBe("Theirs");
      expect(screen.getByDisplayValue("Mine")).toBeTruthy();
      const rename = vi.spyOn(source, "rename");
      await user.keyboard("{Enter}");
      expect(rename).toHaveBeenCalledExactlyOnceWith("a", "Mine", "Theirs");
      expect(row("Mine")).toBeTruthy();
    });

    test("the input method can accept and cancel candidates before saving a title", async () => {
      const { user, source } = start([session("a", { title: "Old name" })]);
      const rename = vi.spyOn(source, "rename");
      row("Old name").focus();
      await user.keyboard("{F2}東京");
      const field = screen.getByRole("textbox", { name: "Session title" });
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
        for (const key of ["Enter", "Escape"]) {
          fireEvent.keyDown(field, { key, ...init });
          expect(rename).not.toHaveBeenCalled();
          expect(document.activeElement).toBe(field);
        }
      }
      await user.keyboard("駅{Enter}");
      expect(rename).toHaveBeenCalledExactlyOnceWith("a", "東京駅", "Old name");
    });

    test("Escape, empty or unchanged text call no action and the row keeps focus, F2 starts it with the title selected, Enter saves the trimmed text, and moving focus away saves no more than the longest title a session can have", async () => {
      const { user, source } = start([session("a", { title: "Old name" })]);
      const rename = vi.spyOn(source, "rename");
      row("Old name").focus();
      await user.keyboard("{F2}Other{Escape}");
      expect(document.activeElement).toBe(row("Old name"));
      await user.keyboard("{F2}{Enter}");
      await user.keyboard("{F2}  Old name {Enter}");
      await user.keyboard("{F2}{Backspace}   {Enter}");
      expect(rename).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(row("Old name"));
      await user.keyboard("{F2}");
      const field = screen.getByRole("textbox", { name: "Session title" }) as HTMLInputElement;
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("Old name");
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 8]);
      await user.keyboard("  New name  {Enter}");
      expect(rename).toHaveBeenCalledWith("a", "New name", "Old name");
      expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
      expect(document.activeElement).toBe(row("New name"));
      await user.keyboard("{F2}");
      await user.paste("x".repeat(maxTitleLength + 20));
      await user.click(screen.getByRole("button", { name: "Search" }));
      expect(rename).toHaveBeenLastCalledWith("a", "x".repeat(maxTitleLength), "New name");
      expect(screen.queryByRole("textbox", { name: "Session title" })).toBeNull();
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
      screen.getByRole("button", { name: "New project…" }).focus();
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next request" }));
      await user.tab();
      expect(document.activeElement).toBe(row("Asking"));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Snoozed/ }));
      await user.click(row("Second"));
      screen.getByRole("button", { name: "New project…" }).focus();
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next request" }));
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

    test("Undo restores an indefinite snooze only after unarchive succeeds", async () => {
      const { user, source } = startGated(
        [
          session("a", { title: "Sleeping", snoozedUntil: untilWoken }),
          session("b", { title: "Resting", snoozedUntil: untilWoken }),
        ],
        (action, id) => (action === "unarchive" && id === "a" ? { message: "No" } : undefined),
      );
      const snooze = vi.spyOn(source, "snooze");
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      await choose("Resting", "Archive", user);
      await user.click(await screen.findByRole("button", { name: "Undo" }));
      expect(snooze).toHaveBeenCalledExactlyOnceWith("b", untilWoken, null);
      snooze.mockClear();
      await choose("Sleeping", "Archive", user);
      await user.click(await screen.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(notice()?.textContent).toContain("Could not unarchive"));
      expect(snooze).not.toHaveBeenCalled();
    });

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

    test.each([true, false])(
      "keeps a reply unread while the first read is pending (revisions %s)",
      async (revisions) => {
        let release!: () => void;
        const pending = new Promise<undefined>((resolve) => {
          release = () => resolve(undefined);
        });
        const { user, source } = start(
          [
            session("a", {
              unread: true,
              unreadRevision: revisions ? 1 : undefined,
              lastActivity: T0,
            }),
            session("b", {
              unread: true,
              unreadRevision: revisions ? -2 : undefined,
              state: "working",
              lastActivity: T0 - minute,
            }),
          ],
          { gate: (action, id) => (action === "mark as read" && id === "a" ? pending : undefined) },
        );
        const read = vi.spyOn(source, "markRead");
        await ctrlClick(user, "a", "b");
        await user.click(barButton("Mark as read"));
        expect(read).toHaveBeenCalledOnce();
        await act(async () => {
          source.put({
            sessions: [
              session("b", {
                unread: true,
                unreadRevision: revisions ? -3 : undefined,
                state: "done",
                lastActivity: T0,
              }),
            ],
          });
          release();
        });
        expect(source.getState()?.sessions.find((row) => row.id === "b")?.unread).toBe(true);
        expect(read.mock.calls).toEqual([revisions ? ["a", 1] : ["a"]]);
        expect(await screen.findByText("Session marked as read, 1 left as it was")).toBeTruthy();
      },
    );

    test("counts mixed commands in the bar and menu, including disabled choices", async () => {
      const { user } = start([
        session("a", { pinnedAt: T0, unread: true }),
        session("b"),
        session("c", { state: "working" }),
        session("d", { snoozedUntil: T0 + hour }),
      ]);
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      await ctrlClick(user, "a", "b", "c", "d");
      expect(barButton("Pin").textContent).toBe("2");
      expect(barButton("Mark as read").textContent).toBe("1");
      expect(barButton("Snooze").textContent).toBe("3");
      expect(barButton("Wake now").textContent).toBe("1");
      await user.click(barButton("More"));
      const menu = within(await screen.findByRole("menu"));
      for (const [label, eligible] of [
        ["Pin", 2],
        ["Unpin", 1],
        ["Mark as read", 1],
        ["Snooze", 3],
        ["Wake now", 1],
        ["Archive", 3],
      ]) {
        expect(menu.getByRole("menuitem", { name: `${label} (${eligible})` })).toBeTruthy();
      }
      expect(
        menu.getByRole("menuitem", { name: "Unarchive (0)" }).getAttribute("aria-disabled"),
      ).toBe("true");
      await closeMenu(user);
      await openMenu("Session b");
      await user.click(screen.getByRole("menuitem", { name: "Unpin (1)" }));
      expect(await screen.findByText("Session unpinned, 3 left as they were")).toBeTruthy();
    });

    test("bulk Wake keeps one Undo after a failure and restores the original deadlines except for a new snooze", async () => {
      const { user, source } = start(
        [
          session("a", { snoozedUntil: T0 + hour }),
          session("b", { snoozedUntil: T0 + 2 * hour }),
          session("c", { snoozedUntil: T0 + 3 * hour }),
          session("d", { snoozedUntil: untilWoken }),
        ],
        {
          gate: (action, id) =>
            action === "wake" && id === "b" ? { message: "Busy now" } : undefined,
        },
      );
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      pick("a").focus();
      await user.keyboard("{Control>}a{/Control}");
      const wake = vi.spyOn(source, "wake");
      await user.click(barButton("Wake now"));
      const summary = await screen.findByText("3 sessions woken, 1 failed");
      expect(summary.closest("[data-notice]")?.textContent).toContain(
        'Could not wake "Session b"Busy now',
      );
      expect(wake.mock.calls).toEqual([
        ["a", T0 + hour],
        ["b", T0 + 2 * hour],
        ["c", T0 + 3 * hour],
        ["d", untilWoken],
      ]);
      expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
      await act(async () => {
        await source.snooze("c", T0 + day);
      });
      const snooze = vi.spyOn(source, "snooze");
      pick("b").focus();
      await user.keyboard("{Meta>}z{/Meta}");
      await waitFor(() =>
        expect(snooze.mock.calls).toEqual([
          ["a", T0 + hour, null],
          ["d", untilWoken, null],
        ]),
      );
      expect(source.getState()?.sessions.find((entry) => entry.id === "c")?.snoozedUntil).toBe(
        T0 + day,
      );
      expect(titles("Snoozed")).toEqual(["Session a", "Session b", "Session c", "Session d"]);
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      expect(document.querySelector("[data-notice]")?.textContent).toContain(
        "Could not undo 1 session",
      );
    });

    test("a selection does not follow a new connection while choosing a time", async () => {
      const { user, source } = start(four);
      const snooze = vi.spyOn(source, "snooze");
      await ctrlClick(user, "a", "c");
      await user.click(barButton("Snooze"));
      await user.click(await screen.findByRole("menuitem", { name: "Choose a time…" }));
      const date = within(await screen.findByRole("dialog", { name: "Snooze until" }));
      vi.spyOn(source, "getConnection").mockReturnValue({ source: "sample" });
      await user.click(date.getByRole("button", { name: "Snooze" }));
      await screen.findByText("0 sessions snoozed, 2 left as they were");
      expect(snooze).not.toHaveBeenCalled();
    });

    test("list Undo leaves the rename field's editing shortcut alone", async () => {
      const { user, source } = start(four);
      const unpin = vi.spyOn(source, "unpin");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Pin"));
      await screen.findByRole("button", { name: "Undo" });
      fireEvent.keyDown(pick("c"), { key: "F2" });
      const input = await screen.findByRole("textbox", { name: "Session title" });
      expect(fireEvent.keyDown(input, { key: "z", ctrlKey: true })).toBe(true);
      expect(unpin).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: "Escape" });
      fireEvent.keyDown(pick("c"), { key: "z", ctrlKey: true });
      await waitFor(() => expect(unpin).toHaveBeenCalledTimes(2));
    });

    test("one archive restores five rows across computers, with matching ids and pins in their old order", async () => {
      const local = createMockSource({
        projects,
        sessions: [
          session("same/id", { title: "Tulip", pinnedAt: T0 - hour }),
          session("a", { lastActivity: T0 - minute }),
          session("b", { lastActivity: T0 - hour }),
        ],
      });
      const remote = createMockSource({
        projects,
        sessions: [
          session("same/id", { title: "Rose", pinnedAt: T0 - day }),
          session("c", { lastActivity: T0 - 2 * minute }),
        ],
      });
      const store = createMachinesStore(
        fakeMachines([localSummary(), sshSummary(forgeId, "Garden")]).part,
      );
      const merged = mergedSource(store, (row) => (row.id === "local" ? local : remote));
      const stop = store.start();
      onTestFinished(() => {
        stop();
        merged.close();
      });
      const { user } = renderApp({ source: merged.root });
      await machinesConnected(merged.root, 2);
      const original = titles("Sessions");
      expect(original).toHaveLength(5);
      fireEvent.keyDown(row("Tulip"), { key: "a", ctrlKey: true });
      await user.click(barButton("Archive"));
      await screen.findByText("5 sessions archived");
      for (const part of [local, remote])
        expect(part.getState()?.sessions.every((row) => row.archivedAt === T0)).toBe(true);
      expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
      await user.click(screen.getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(titles("Sessions")).toEqual(original));
      expect(local.getState()?.sessions[0]?.pinnedAt).toBe(T0 - hour);
      expect(remote.getState()?.sessions[0]?.pinnedAt).toBe(T0 - day);
    });

    test("Undo of Unarchive refuses to archive a new or independently restored descendant", async () => {
      writeSavedSetting("ask.archive", false);
      const { user, source } = start([
        session("a", { archivedAt: T0 - hour }),
        session("b", { archivedAt: T0 - hour }),
        session("c", { parent: "a", archivedAt: T0 - hour }),
        session("d", { archivedAt: T0 - hour }),
      ]);
      const archive = vi.spyOn(source, "archive");
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      await ctrlClick(user, "a", "b", "d");
      await user.click(barButton("Unarchive"));
      const undo = await screen.findByRole("button", { name: "Undo" });
      expect(source.getState()?.sessions.find((row) => row.id === "c")?.archivedAt).toBe(T0 - hour);
      await act(async () => {
        await source.unarchive("c");
        source.put({ sessions: [session("new", { parent: "b" })] });
      });
      await user.click(undo);
      await waitFor(() => expect(archive).toHaveBeenCalledExactlyOnceWith("d"));
      expect(document.querySelector("[data-notice]")?.textContent).toContain(
        "Could not undo 2 sessions",
      );
    });

    test("unarchives a server group once and archives only that group again on Undo", async () => {
      const { user, source } = start([
        session("a"),
        session("b", { parent: "a" }),
        session("c", { parent: "a", archivedAt: T0 - hour }),
      ]);
      await act(async () => {
        await source.archive("a");
      });
      const unarchive = vi.spyOn(source, "unarchive");
      await user.click(screen.getByRole("button", { name: /^Archived/ }));
      await user.click(screen.getByRole("button", { name: "Show subagents of Session a" }));
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Unarchive"));
      await screen.findByText("2 sessions unarchived");
      expect(unarchive).toHaveBeenCalledExactlyOnceWith("a");
      const archive = vi.spyOn(source, "archive");
      await user.click(screen.getByRole("button", { name: "Undo" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByText(/Undo won’t restore them/)).toBeTruthy();
      expect(archive).not.toHaveBeenCalled();
      await user.click(dialog.getByRole("button", { name: "Archive" }));
      await waitFor(() => expect(archive).toHaveBeenCalledExactlyOnceWith("a"));
      expect(source.getState()?.sessions.find((row) => row.id === "c")?.archivedAt).toBe(T0 - hour);
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });

    test("Escape on the bar clears the selection and returns the focus to a row", async () => {
      const { user } = start(four);
      await ctrlClick(user, "a", "b");
      act(() => barButton("Pin").focus());
      await user.keyboard("{Escape}");
      expect(bar()).toBeNull();
      expect(document.activeElement).toBe(pick("a"));
    });

    test("Undo and the list shortcut expire together after eight seconds", async () => {
      vi.useFakeTimers({
        toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
        now: T0,
      });
      const { source } = start(four);
      const unpin = vi.spyOn(source, "unpin");
      fireEvent.keyDown(pick("a"), { key: "a", ctrlKey: true });
      await act(async () => {
        fireEvent.click(barButton("Pin"));
      });
      act(() => {
        vi.advanceTimersByTime(7999);
      });
      expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      expect(fireEvent.keyDown(pick("c"), { key: "z", ctrlKey: true })).toBe(true);
      expect(unpin).not.toHaveBeenCalled();
    });

    test("Undo reports the sessions that lost their original connection", async () => {
      const { source, user } = start(four);
      const unarchive = vi.spyOn(source, "unarchive");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Archive"));
      await screen.findByText("2 sessions archived");
      vi.spyOn(source, "getConnection").mockReturnValue({ source: "sample" });
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(document.querySelector("[data-notice]")?.textContent).toContain(
        "Could not undo 2 sessions",
      );
      expect(unarchive).not.toHaveBeenCalled();
    });

    test("Undo of Wake skips a deadline that has already passed", async () => {
      const { user, source } = start([
        session("a", { snoozedUntil: T0 + 500 }),
        session("b", { snoozedUntil: T0 + hour }),
      ]);
      await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Wake now"));
      await screen.findByText("2 sessions woken");
      vi.setSystemTime(T0 + 1000);
      const snooze = vi.spyOn(source, "snooze");
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(snooze).toHaveBeenCalledExactlyOnceWith("b", T0 + hour, null);
      expect(document.querySelector("[data-notice]")?.textContent).toContain(
        "Could not undo 1 session",
      );
    });

    test("a new subagent during the first request keeps its parent out of the archive", async () => {
      let release!: () => void;
      const held = new Promise<undefined>((resolve) => {
        release = () => resolve(undefined);
      });
      const { user, source } = start(four, {
        gate: (action, id) => (action === "archive" && id === "a" ? held : undefined),
      });
      const archive = vi.spyOn(source, "archive");
      await ctrlClick(user, "a", "b", "c");
      await user.click(barButton("Archive"));
      expect(archive).toHaveBeenCalledExactlyOnceWith("a");
      expect(bar()).toBeNull();
      await act(async () => {
        source.put({ sessions: [session("child", { parent: "b" })] });
        release();
      });
      await screen.findByText("2 sessions archived, 1 left as it was");
      expect(archive.mock.calls).toEqual([["a"], ["c"]]);
      expect(
        source.getState()?.sessions.find((entry) => entry.id === "child")?.archivedAt,
      ).toBeNull();
    });

    test("skips a session pinned elsewhere while the first pin is pending", async () => {
      let release!: () => void;
      const pending = new Promise<undefined>((resolve) => {
        release = () => resolve(undefined);
      });
      const { user, source } = start(four, {
        gate: (action, id) => (action === "pin" && id === "b" ? pending : undefined),
      });
      const pin = vi.spyOn(source, "pin");
      const unpin = vi.spyOn(source, "unpin");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Pin"));
      expect(pin).toHaveBeenCalledExactlyOnceWith("b");
      await act(async () => {
        source.put({ sessions: [session("a", { pinnedAt: T0 })] });
        release();
      });
      const undo = await screen.findByRole("button", { name: "Undo" });
      expect(pin).toHaveBeenCalledExactlyOnceWith("b");
      expect(undo.parentElement!.textContent).toContain("Session pinned, 1 left as it was");
      await user.click(undo);
      expect(unpin).toHaveBeenCalledExactlyOnceWith("b");
    });

    test.each(["Mark as read", "Archive"])(
      "%s without a new Undo keeps the previous pin Undo",
      async (action) => {
        const { user, source } = start(
          [session("a", { unread: true }), session("b", { unread: true }), session("c")],
          {
            gate: (name) => (name === "archive" ? { message: "Busy" } : undefined),
          },
        );
        const unpin = vi.spyOn(source, "unpin");
        await ctrlClick(user, "c");
        await user.click(barButton("Pin"));
        await screen.findByText("Session pinned");
        await ctrlClick(user, "a", "b");
        await user.click(barButton(action));
        await screen.findByText(
          action === "Archive" ? "0 sessions archived, 2 failed" : "2 sessions marked as read",
        );
        await user.click(screen.getByRole("button", { name: "Undo" }));
        expect(unpin).toHaveBeenCalledExactlyOnceWith("c");
      },
    );

    test("a new result keeps Undo for the successful part of a previous batch", async () => {
      const { user, source } = start([...four, session("e", { unread: true })], {
        gate: (action, id) => (action === "pin" && id === "a" ? { message: "Busy" } : undefined),
      });
      const unpin = vi.spyOn(source, "unpin");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Pin"));
      await screen.findByText("1 session pinned, 1 failed");
      await ctrlClick(user, "e");
      await user.click(barButton("Mark as read"));
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(unpin).toHaveBeenCalledExactlyOnceWith("b");
    });

    test.each(["Pin", "Unpin"])("Undo of %s leaves a newer pin alone", async (action) => {
      const { user, source } = start(
        ["a", "b"].map((id, index) =>
          session(id, { pinnedAt: action === "Pin" ? null : T0 - index * minute }),
        ),
      );
      const inverse = vi.spyOn(source, action === "Pin" ? "unpin" : "pin");
      await ctrlClick(user, "a", "b");
      await user.click(barButton(action));
      await screen.findByRole("button", { name: "Undo" });
      act(() => source.put({ sessions: [session("a", { pinnedAt: T0 + minute })] }));
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(inverse.mock.calls.map(([id]) => id)).toEqual(["b"]);
    });

    test("Undo wakes only the sessions whose snooze still matches", async () => {
      const { user, source } = start(four);
      const wake = vi.spyOn(source, "wake");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Snooze"));
      await user.click(await screen.findByRole("menuitem", { name: /^For 1 hour,/ }));
      await screen.findByRole("button", { name: "Undo" });
      await act(async () => {
        await source.snooze("a", T0 + 3 * hour);
      });
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(wake).toHaveBeenCalledExactlyOnceWith("b", T0 + hour);
    });

    test("announces the result and the last refusal once in an existing live region", async () => {
      const { user } = start(four, {
        gate: (action, id) =>
          action === "archive" && id === "b" ? { message: "Busy" } : undefined,
      });
      const regions = [...document.querySelectorAll('[aria-live="polite"]')];
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Archive"));
      const undo = await screen.findByRole("button", { name: "Undo" });
      expect(regions.map((region) => region.textContent)).toContain(
        '1 session archived, 1 failed. Could not archive "Session b". Busy',
      );
      expect(undo.closest('[role="status"]')).toBeNull();
    });

    test("a later success keeps the refusal visible in both Archive and Undo", async () => {
      const { user, source } = start(four, {
        gate: (action, id) => {
          if (action === "archive" && id === "b") return { message: "A turn is running" };
          if (action === "unarchive" && id === "a") return { message: "Cannot restore" };
        },
      });
      const unarchive = vi.spyOn(source, "unarchive");
      await ctrlClick(user, "a", "b", "c");
      await user.click(barButton("Archive"));
      const undo = await screen.findByRole("button", { name: "Undo" });
      const result = undo.closest("[data-notice]")!;
      expect(result.textContent).toContain("2 sessions archived, 1 failed");
      expect(result.textContent).toContain("Session b");
      expect(result.textContent).toContain("A turn is running");
      await user.click(undo);
      await waitFor(() => expect(pick("c")).toBeTruthy());
      expect(unarchive.mock.calls).toEqual([["a"], ["c"]]);
      expect(await screen.findByText("Cannot restore")).toBeTruthy();
    });

    test("reports every refusal and counts skipped sessions even without Undo", async () => {
      const { user } = start([...four, session("p", { pinnedAt: T0 })], {
        gate: (action, id) => (action === "pin" ? { message: `Refused ${id}` } : undefined),
      });
      await ctrlClick(user, "a", "b", "p");
      await user.click(barButton("Pin"));
      const result = (await screen.findByText("0 sessions pinned, 2 failed, 1 left as it was"))
        .parentElement!;
      expect(result.textContent).toContain("Refused a");
      expect(result.textContent).toContain("Refused b");
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });

    test("pins them in their order, offers Unpin when all are pinned, marks read only the unread ones, and archives them together with one Undo bringing them all back", async () => {
      const { user, source } = start([
        session("a", { unread: true, lastActivity: T0 }),
        session("b", { lastActivity: T0 - minute }),
        session("w", { state: "working", lastActivity: T0 - 2 * minute }),
      ]);
      const pin = vi.spyOn(source, "pin");
      const archive = vi.spyOn(source, "archive");
      const markRead = vi.spyOn(source, "markRead");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Mark as read"));
      await waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
      expect(markRead).toHaveBeenCalledWith("a");
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Pin"));
      await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
      expect(pin.mock.calls.map(([id]) => id)).toEqual(["b", "a"]);
      await ctrlClick(user, "a", "b");
      await user.click(barButton("Unpin"));
      const unpinned = await screen.findByText("2 sessions unpinned");
      await user.click(within(unpinned.parentElement!).getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(pin).toHaveBeenCalledTimes(4));
      expect(pin.mock.calls.slice(2).map(([id]) => id)).toEqual(["b", "a"]);
      await ctrlClick(user, "a", "b");
      await ctrlClick(user, "w");
      await user.click(barButton("Archive"));
      await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
      expect(archive.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
      expect(bar()).toBeNull();
      const notice = await screen.findByText("2 sessions archived, 1 left as it was");
      expect(queryRow("Session a")).toBeNull();
      await user.click(within(notice.parentElement!).getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(pick("a")).toBeTruthy());
      expect(pick("b")).toBeTruthy();
    });
  });
});

test("working shows active sessions including folded descendants and background work, and resets at zero", async () => {
  const { user, source } = start([
    session("a", { state: "working" }),
    session("b", { parent: "a", state: "working" }),
    session("c", { hold: { reason: "Building", until: T0 + hour } }),
    session("d"),
    needing("e", "approval", T0),
    session("f", { state: "working", snoozedUntil: T0 + hour }),
  ]);
  const count = () => screen.getByRole("button", { name: "3 working" });
  expect(within(sidebar()).getByRole("heading", { name: "Sessions" })).toBeTruthy();
  expect(titles("Sessions")).not.toContain("Session b");
  await user.click(count());
  expect(count().getAttribute("aria-pressed")).toBe("true");
  expect(titles("Sessions").sort()).toEqual(["Session a", "Session b", "Session c"]);
  await user.click(count());
  expect(titles("Sessions")).toContain("Session d");
  expect(titles("Sessions")).not.toContain("Session b");
  await user.click(count());
  act(() => source.put({ sessions: [session("a"), session("b", { parent: "a" }), session("c")] }));
  expect(screen.queryByRole("button", { name: /^\d+ working$/ })).toBeNull();
  expect(titles("Sessions")).toContain("Session d");
  act(() => source.put({ sessions: [session("d", { state: "working" })] }));
  expect(screen.getByRole("button", { name: "1 working" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
});

test("the last working subagent keeps its edit when it finishes", async () => {
  const { user, source } = start([session("a"), session("b", { parent: "a", state: "working" })]);
  await user.click(screen.getByRole("button", { name: "1 working" }));
  act(() => row("Session b").focus());
  await user.keyboard("{F2}Revised");
  const input = screen.getByRole("textbox", { name: "Session title" });
  act(() => source.put({ sessions: [session("b", { parent: "a", state: "done" })] }));
  expect(document.activeElement).toBe(input);
  await user.keyboard("{Enter}");
  expect(source.getState()?.sessions.find((row) => row.id === "b")?.title).toBe("Revised");
});

test("a working session that finishes keeps its rename field until the edit ends", async () => {
  const { user, source } = start([
    session("a", { state: "working" }),
    session("b", { state: "working" }),
  ]);
  await user.click(screen.getByRole("button", { name: "2 working" }));
  act(() => row("Session a").focus());
  await user.keyboard("{F2}Revised");
  const input = screen.getByRole("textbox", { name: "Session title" });
  act(() => source.put({ sessions: [session("a", { state: "done" })] }));
  expect(document.activeElement).toBe(input);
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button", { name: "1 working" }));
  expect(row("Revised")).toBeTruthy();
});

test("the working view expands a parent that starts after its child", async () => {
  const { user, source } = start([session("a"), session("b", { state: "working", parent: "a" })]);
  await user.click(screen.getByRole("button", { name: "1 working" }));
  expect(titles("Sessions")).toEqual(["Session b"]);
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  expect(screen.getByRole("button", { name: "2 working" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(titles("Sessions")).toEqual(["Session a", "Session b"]);
  await user.click(screen.getByRole("button", { name: "Hide subagents of Session a" }));
  expect(titles("Sessions")).toEqual(["Session a"]);
});

test("expanding a parent with only snoozed children explains where they are", async () => {
  const { user } = start([session("a"), session("b", { parent: "a", snoozedUntil: T0 + hour })]);
  await user.click(screen.getByRole("button", { name: "Show subagents of Session a" }));
  expect(within(row("Session a")).getByText("In other lists").closest(".sr-only")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Hide subagents of Session a" }));
  expect(within(row("Session a")).queryByText("In other lists")).toBeNull();
});

describe("the choices to snooze", () => {
  const rows = [
    session("a", { title: "One" }),
    session("b", { title: "Two" }),
    session("w", { title: "Asking", state: "working" }),
  ];
  const menu = [
    "For 1 hour13:00",
    "For 3 hours15:00",
    "This evening18:00",
    "TomorrowThu 09:00",
    "MondayMon 09:00",
    "Until I wake it",
    "Choose a time…",
  ];
  const choices = async () => {
    await screen.findByRole("menuitem", { name: "Choose a time…" });
    return screen.getAllByRole("menuitem").map((item) => item.textContent);
  };

  async function chooseTime(user: ReturnType<typeof start>["user"], title = "One") {
    fireEvent.contextMenu(row(title));
    await user.click(await screen.findByRole("menuitem", { name: "Snooze" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a time…" }));
    return within(await screen.findByRole("dialog", { name: "Snooze until" }));
  }
  const dialog = () => screen.queryByRole("dialog", { name: "Snooze until" });

  test("are the same with their times on the row, in its menu and for several", async () => {
    const { user } = start(rows);
    await user.hover(row("One"));
    await user.click(within(row("One").parentElement!).getByRole("button", { name: "Snooze" }));
    expect(await choices()).toEqual(menu);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    fireEvent.contextMenu(row("One"));
    await user.click(await screen.findByRole("menuitem", { name: "Snooze" }));
    expect((await choices()).slice(-menu.length)).toEqual(menu);
    await user.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await user.keyboard("{Control>}");
    await user.click(row("One"));
    await user.click(row("Two"));
    await user.keyboard("{/Control}");
    await user.click(
      within(screen.getByRole("toolbar", { name: "Selected sessions" })).getByRole("button", {
        name: "Snooze",
      }),
    );
    expect(await choices()).toEqual(menu);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.contextMenu(row("One"));
    await user.click(await screen.findByRole("menuitem", { name: "Snooze" }));
    expect((await choices()).slice(-menu.length)).toEqual(menu);
  });

  test("follow the setting, also while the menu is open", async () => {
    const { user } = start(rows);
    act(() => writeSavedSetting("sessions.snoozeTimes", []));
    await user.hover(row("One"));
    await user.click(within(row("One").parentElement!).getByRole("button", { name: "Snooze" }));
    expect(await choices()).toEqual(["Until I wake it", "Choose a time…"]);
    act(() => writeSavedSetting("sessions.snoozeTimes", [{ after: 40 }]));
    expect(await choices()).toEqual(["For 40 minutes12:40", "Until I wake it", "Choose a time…"]);
  });

  test("one of today that passed while the menu was open only draws the menu again", async () => {
    const { source, user } = start(rows);
    const snooze = vi.spyOn(source, "snooze");
    await user.hover(row("One"));
    await user.click(within(row("One").parentElement!).getByRole("button", { name: "Snooze" }));
    const evening = await screen.findByRole("menuitem", { name: "This evening, 18:00" });
    vi.setSystemTime(T0 + 6 * hour);
    await user.click(evening);
    expect(snooze).not.toHaveBeenCalled();
    expect(await choices()).toEqual(["For 1 hour19:00", "For 3 hours21:00", ...menu.slice(3)]);
    vi.setSystemTime(T0 + 6 * hour + minute);
    await user.click(screen.getByRole("menuitem", { name: "For 1 hour, 19:00" }));
    await waitFor(() =>
      expect(snooze).toHaveBeenCalledExactlyOnceWith("a", T0 + 7 * hour + minute),
    );
  });

  test("a date of one's own is sent, with Undo", async () => {
    const { source, user } = start(rows);
    const snooze = vi.spyOn(source, "snooze");
    const page = await chooseTime(user);
    const field = page.getByLabelText<HTMLInputElement>("Date and time", { selector: "input" });
    await waitFor(() => expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy());
    expect(field.value).toBe("2026-03-18T13:00");
    expect(page.getByRole("status").textContent).toBe("Comes back 13:00");
    fireEvent.change(field, { target: { value: "2026-03-26T14:00" } });
    expect(page.getByRole("status").textContent).toBe("Comes back 26 Mar 14:00");
    fireEvent.change(field, { target: { value: "2026-03-19T14:00" } });
    expect(page.getByRole("status").textContent).toBe("Comes back Thu 14:00");
    await user.click(page.getByRole("button", { name: "Snooze" }));
    await waitFor(() =>
      expect(snooze).toHaveBeenCalledExactlyOnceWith("a", new Date(2026, 2, 19, 14).getTime()),
    );
    await waitFor(() => expect(dialog()).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(titles("Sessions")).toContain("One"));
  });

  test("a length of one's own counts from the press, and Enter sends it", async () => {
    const { source, user } = start(rows);
    const snooze = vi.spyOn(source, "snooze");
    const page = await chooseTime(user);
    await user.click(page.getByRole("button", { name: "For a while" }));
    expect(page.getByRole("status").textContent).toBe("Comes back 14:00");
    const count = page.getByRole("textbox", { name: "How long" });
    await user.clear(count);
    expect(page.getByRole("status").textContent).toBe("Enter a whole number from 1.");
    expect(page.getByRole("button", { name: "Snooze" }).hasAttribute("disabled")).toBe(true);
    await user.type(count, "40");
    await user.click(page.getByRole("combobox", { name: "Unit" }));
    await user.click(await screen.findByRole("option", { name: "minutes" }));
    expect(page.getByRole("status").textContent).toBe("Comes back 12:40");
    vi.setSystemTime(T0 + 5 * minute);
    await user.type(count, "{Enter}");
    await waitFor(() => expect(snooze).toHaveBeenCalledExactlyOnceWith("a", T0 + 45 * minute));
  });

  test("a time that passed is refused, also while the dialog stood open", async () => {
    const { source, user } = start(rows);
    const snooze = vi.spyOn(source, "snooze");
    const page = await chooseTime(user);
    const field = page.getByLabelText("Date and time", { selector: "input" });
    const refusal = "This time has passed. Choose a later one.";
    fireEvent.change(field, { target: { value: "2026-03-18T11:59" } });
    expect(page.getByRole("status").textContent).toBe(refusal);
    expect(page.getByRole("button", { name: "Snooze" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(field, { target: { value: "2026-03-18T12:10" } });
    vi.setSystemTime(T0 + 11 * minute);
    await user.click(page.getByRole("button", { name: "Snooze" }));
    expect(page.getByRole("status").textContent).toBe(refusal);
    await user.click(page.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row("One")));
    expect(snooze).not.toHaveBeenCalled();
  });

  test("several keep the dialog when the list and the page change, and one gone by is left", async () => {
    const { source, user } = start(rows);
    const snooze = vi.spyOn(source, "snooze");
    await user.keyboard("{Control>}");
    await user.click(row("One"));
    await user.click(row("Two"));
    await user.keyboard("{/Control}");
    await user.click(
      within(screen.getByRole("toolbar", { name: "Selected sessions" })).getByRole("button", {
        name: "Snooze",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Choose a time…" }));
    const page = within(await screen.findByRole("dialog", { name: "Snooze until" }));
    expect(page.getByText("2 sessions")).toBeTruthy();
    act(() => {
      source.put({ sessions: [session("b", { title: "Two", archivedAt: T0 })] });
      showView({ kind: "session", id: "w" });
    });
    await user.click(page.getByRole("button", { name: "Snooze" }));
    await waitFor(() => expect(snooze).toHaveBeenCalledExactlyOnceWith("a", T0 + hour));
    expect(await screen.findByText("Session snoozed, 1 left as it was")).toBeTruthy();
  });

  test("the choices can be changed from the dialog", async () => {
    const { user } = start(rows);
    const page = await chooseTime(user);
    await user.click(page.getByRole("button", { name: "Change the choices…" }));
    expect(await screen.findByRole("region", { name: "Snooze" })).toBeTruthy();
    expect(dialog()).toBeNull();
  });
});

describe("a session back from a snooze", () => {
  const back = session("back", {
    title: "Rested",
    created: 1,
    lastActivity: T0 - 60 * day,
    unread: true,
    wokeAt: T0 - minute,
  });
  const others = [
    session("pin", { title: "Pinned", pinnedAt: T0 - day, created: 2 }),
    session("early", { title: "Also rested", unread: true, wokeAt: T0 - hour, created: 5 }),
    session("a", { title: "Active", unread: true, created: 9, lastActivity: T0 }),
  ].map((one) => (one.id === "early" ? { ...one, lastActivity: T0 - day } : one));

  test.each(["active", "newest", "name"] as const)(
    "stands below the pinned ones with the word, sorted by %s",
    (sort) => {
      writeSavedSetting("sidebar.sort", sort);
      start([...others, back]);
      expect(titles("Sessions")).toEqual(["Pinned", "Rested", "Also rested", "Active"]);
      expect(mark("Rested")).toEqual(["back", "Back from snooze"]);
      expect(row("Rested").textContent).toContain("Back");
      expect(row("Rested").getAttribute("aria-label")).toBe(
        "Rested, whaleshark, Sample agent, Idle, back from snooze",
      );
      expect(mark("Active")).toEqual(["unread", "New"]);
    },
  );

  test("stands on top inside its group", () => {
    writeSavedSetting("sidebar.grouping", "project");
    start([
      session("x", { title: "Elsewhere", project: "p2", lastActivity: T0 }),
      session("y", { title: "Newer", lastActivity: T0 }),
      back,
    ]);
    expect(titles("Sessions").indexOf("Rested")).toBe(titles("Sessions").indexOf("Newer") - 1);
  });

  test("once read it is sorted and folded by its later time, and shows its last activity", () => {
    const { source } = start([
      ...others,
      session("hour", { title: "Hour ago", lastActivity: T0 - 30 * minute }),
      back,
    ]);
    act(() => source.put({ sessions: [{ ...back, unread: false }] }));
    expect(titles("Sessions")).toEqual(["Pinned", "Also rested", "Active", "Rested", "Hour ago"]);
    expect(mark("Rested")).toBeUndefined();
    const time = row("Rested").getAttribute("aria-details")!;
    expect(document.getElementById(time)?.textContent).toBe("17 Jan");
    expect(within(sidebar()).queryByRole("button", { name: /^Earlier/ })).toBeNull();
  });

  test("a request and running work come before the word, and later activity takes it away", () => {
    const { source } = start([back]);
    act(() => source.put({ sessions: [{ ...back, state: "working" } as Session] }));
    expect(mark("Rested")?.[0]).toBe("working");
    act(() => source.put({ sessions: [{ ...back, lastActivity: T0 } as Session] }));
    expect(mark("Rested")).toEqual(["unread", "New"]);
  });
});

test("different session titles retain the same comparison code and their original agents", () => {
  const comparison = { id: "6248dc7b-457a-4029-9ca5-e5c6d28ab3c5", agent: "first", model: "small" };
  start([
    session("a", { title: "Trace the request", comparison }),
    session("b", { title: "Follow the call", comparison: { ...comparison, agent: "second" } }),
  ]);
  expect(row("Trace the request").textContent).toContain("Compare 6248dc7b · first / small");
  expect(row("Follow the call").textContent).toContain("Compare 6248dc7b · second / small");
});

describe("arranging pinned sessions", () => {
  const first = "10000000-0000-4000-8000-000000000001";
  const second = "20000000-0000-4000-8000-000000000002";
  const away = "30000000-0000-4000-8000-000000000003";
  const order = () => readSavedSetting("sidebar.sessionPinOrder");
  async function computers(empty = false) {
    const local = createMockSource({
      projects,
      sessions: [
        session("same/id", { title: "Apple", pinnedAt: empty ? null : 30 }),
        session("b", { title: "Berry", pinnedAt: empty ? null : 20, unread: true }),
        session("d", { title: "Date" }),
      ],
    });
    const remote = createMockSource({
      projects,
      sessions: [session("same/id", { title: "Cherry", pinnedAt: empty ? null : 10 })],
    });
    const store = createMachinesStore(
      fakeMachines([
        localSummary(undefined, { serverId: first }),
        sshSummary(forgeId, "Garden", undefined, { serverId: second }),
      ]).part,
    );
    const merged = mergedSource(store, (machine) => (machine.id === "local" ? local : remote));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      merged.close();
    });
    const { user } = renderApp({ source: merged.root });
    await machinesConnected(merged.root, 2);
    return { user, local, remote };
  }

  test("Needs you keeps request order among pins until the first move", async () => {
    const { local } = await computers();
    act(() =>
      local.put({
        sessions: [
          needing("same/id", "trust", T0, { title: "Apple", pinnedAt: 30 }),
          needing("b", "approval", T0 - minute, { title: "Berry", pinnedAt: 20 }),
          needing("d", "approval", T0 - hour, { title: "Date" }),
        ],
      }),
    );
    await waitFor(() => expect(titles("Sessions")).toEqual(["Berry", "Apple", "Date", "Cherry"]));
    act(() => showView({ kind: "project", id: "local/p1" }));
    const projectRows = () =>
      within(list("Sessions in whaleshark"))
        .getAllByRole("button")
        .map((item) => item.querySelector(".session-title")!.textContent);
    expect(projectRows()).toEqual(["Date", "Berry", "Apple"]);
    const apple = within(list("Sessions")).getByRole("button", { name: /^Apple,/ });
    fireEvent.keyDown(apple, { altKey: true, key: "ArrowUp" });
    expect(order()).toEqual([first + "/30/same/id", first + "/20/b", second + "/10/same/id"]);
    expect(titles("Sessions")).toEqual(["Apple", "Berry", "Date", "Cherry"]);
    expect(projectRows()).toEqual(["Apple", "Berry", "Date"]);
  });

  test("dragging between two pins preserves the server ids, slashes and marks", async () => {
    const { local, remote } = await computers();
    const before = local.getState()?.sessions;
    const pin = vi.spyOn(remote, "pin");
    fireEvent.dragStart(row("Cherry"));
    fireEvent.dragOver(row("Berry"));
    expect(list("Sessions").querySelector("[data-pin-insertion]")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.drop(row("Berry"));
    expect(order()).toEqual([]);
    fireEvent.dragStart(row("Cherry"));
    fireEvent.drop(row("Date"));
    expect(order()).toEqual([]);
    fireEvent.dragStart(row("Cherry"));
    fireEvent.drop(row("Berry"));
    expect(order()).toEqual([first + "/30/same/id", second + "/10/same/id", first + "/20/b"]);
    expect(titles("Sessions")).toEqual(["Apple", "Cherry", "Berry", "Date"]);
    expect(local.getState()?.sessions).toEqual(before);
    expect(pin).not.toHaveBeenCalled();
    act(() => remote.put({ sessions: [session("same/id", { pinnedAt: 10, title: "Plum" })] }));
    await waitFor(() => expect(titles("Sessions")).toEqual(["Apple", "Plum", "Berry", "Date"]));
  });

  test("keyboard and menu moves keep focus and Undo restores the middle pin", async () => {
    const { user } = await computers();
    act(() => row("Cherry").focus());
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(titles("Sessions")).toEqual(["Apple", "Cherry", "Berry", "Date"]);
    expect(document.activeElement).toBe(row("Cherry"));
    fireEvent.contextMenu(row("Berry"));
    const down = await screen.findByRole("menuitem", { name: "Move down" });
    expect(down.getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("menuitem", { name: "Move up" }));
    expect(titles("Sessions")).toEqual(["Apple", "Berry", "Cherry", "Date"]);
    fireEvent.contextMenu(row("Berry"));
    await user.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    await screen.findByText("Session unpinned");
    await waitFor(() => expect(titles("Sessions")).toEqual(["Apple", "Cherry", "Berry", "Date"]));
    fireEvent.keyDown(row("Apple"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(titles("Sessions")).toEqual(["Apple", "Berry", "Cherry", "Date"]));
  });

  test("a drop pins at the indicated position and the first pin has its own destination", async () => {
    const { local } = await computers(true);
    fireEvent.dragStart(row("Apple"));
    fireEvent.drop(screen.getByText("Drop here to pin"));
    await waitFor(() => expect(order()).toEqual([first + "/" + T0 + "/same/id"]));
    await waitFor(() => expect(row("Apple").getAttribute("aria-label")).toContain("pinned"));
    fireEvent.dragStart(row("Date"));
    const target = row("Apple").closest("li")!;
    fireEvent.dragOver(target);
    expect(screen.getByText("Drop to pin")).toBeTruthy();
    fireEvent(target, new MouseEvent("drop", { bubbles: true, clientY: 50 }));
    await waitFor(() => expect(order()[1]).toBe(first + "/" + T0 + "/d"));
    expect(local.getState()?.sessions.find((s) => s.id === "d")?.pinnedAt).toBe(T0);
  });

  test("an older connection still pins by time and cannot complete an earlier drag", async () => {
    const local = createAgentSource({
      features: ["saved-settings", "session-pin-order"],
      sessions: [
        session("a", { title: "Apple", pinnedAt: 20 }),
        session("b", { title: "Berry", pinnedAt: 10 }),
      ],
    });
    const store = createMachinesStore(
      fakeMachines([localSummary(undefined, { serverId: first })]).part,
    );
    const merged = mergedSource(store, () => local);
    const stop = store.start();
    onTestFinished(() => {
      stop();
      merged.close();
    });
    const saved = [first + "/10/b", first + "/20/a"];
    writeSavedSetting("sidebar.sessionPinOrder", saved);
    renderApp({ source: merged.root });
    await machinesConnected(merged.root, 1);
    expect(titles("Sessions")).toEqual(["Berry", "Apple"]);
    fireEvent.dragStart(row("Apple"));
    act(() => local.reconnect(["saved-settings"]));
    await waitFor(() => expect(row("Apple").draggable).toBe(false));
    fireEvent.drop(row("Berry"));
    expect(titles("Sessions")).toEqual(["Apple", "Berry"]);
    fireEvent.contextMenu(row("Apple"));
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull();
    expect(order()).toEqual(saved);
  });

  test("a move made elsewhere during a drag wins over the stale drop", async () => {
    await computers();
    fireEvent.dragStart(row("Cherry"));
    const newer = [first + "/20/b", first + "/30/same/id", second + "/10/same/id"];
    act(() => writeSavedSetting("sidebar.sessionPinOrder", newer));
    fireEvent.drop(row("Berry"));
    expect(screen.getByText(/The list changed/)).toBeTruthy();
    expect(order()).toEqual(newer);
    expect(titles("Sessions")).toEqual(["Berry", "Apple", "Cherry", "Date"]);
  });

  test("a no-op and a drop on a session that just disappeared leave no order", async () => {
    const { remote } = await computers();
    fireEvent.dragStart(row("Apple"));
    fireEvent.drop(row("Berry"));
    expect(order()).toEqual([]);
    fireEvent.dragStart(row("Apple"));
    const cherry = row("Cherry");
    fireEvent.dragOver(cherry);
    act(() => remote.remove({ sessions: ["same/id"] }));
    fireEvent.drop(cherry);
    expect(order()).toEqual([]);
  });

  test("a full order drops stale pins but keeps Undo and unavailable computers", async () => {
    const stale = Array.from({ length: 70 }, (_, i) => first + "/1/" + (10 + i) + "é".repeat(211));
    const berry = first + "/20/b";
    const absent = away + "/1/gone";
    writeSavedSetting("sidebar.sessionPinOrder", [...stale, berry, absent, first + "/1/d"]);
    const { user } = await computers();
    fireEvent.contextMenu(row("Berry"));
    await user.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    await screen.findByText("Session unpinned");
    fireEvent.keyDown(row("Cherry"), { altKey: true, key: "ArrowUp" });
    expect(order()).toEqual([second + "/10/same/id", first + "/30/same/id", berry, absent]);
    fireEvent.keyDown(row("Apple"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(titles("Sessions")).toEqual(["Cherry", "Apple", "Berry", "Date"]));
  });

  test("saving a move needs both room for the value and working device storage", async () => {
    const large = Array.from({ length: 80 }, (_, i) => away + "/1/" + i + "é".repeat(230));
    writeSavedSetting("sidebar.sessionPinOrder", large);
    await computers();
    const move = () => fireEvent.keyDown(row("Berry"), { altKey: true, key: "ArrowUp" });
    move();
    expect(screen.getByText(/pinned list is too large/)).toBeTruthy();
    expect(order()).toEqual(large);
    act(() => writeSavedSetting("sidebar.sessionPinOrder", []));
    const write = localStorage.setItem.bind(localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key.endsWith("sessionPinOrder")) throw new Error("No space");
      write(key, value);
    });
    move();
    expect(screen.getByText(/Could not save the pin order/)).toBeTruthy();
    expect(order()).toEqual([]);
    expect(titles("Sessions")).toEqual(["Apple", "Berry", "Cherry", "Date"]);
  });

  test("undoing a batch unpin restores both positions even after changing the ordinary sort", async () => {
    const { user } = await computers();
    fireEvent.keyDown(row("Cherry"), { altKey: true, key: "ArrowUp" });
    act(() => writeSavedSetting("sidebar.sort", "name"));
    const original = ["Apple", "Cherry", "Berry", "Date"];
    expect(titles("Sessions")).toEqual(original);
    for (const title of ["Cherry", "Berry"])
      fireEvent.keyDown(row(title), { key: "Enter", ctrlKey: true });
    const bar = within(screen.getByRole("toolbar", { name: "Selected sessions" }));
    await user.click(bar.getByRole("button", { name: "Unpin" }));
    await screen.findByText("2 sessions unpinned");
    await waitFor(() => expect(titles("Sessions")).toEqual(["Apple", "Berry", "Cherry", "Date"]));
    fireEvent.keyDown(row("Apple"), { key: "z", metaKey: true });
    await waitFor(() => expect(titles("Sessions")).toEqual(original));
  });

  test("a move through a filter preserves the hidden and unavailable slots", async () => {
    const missing = second + "/11/missing";
    const apple = first + "/30/same/id";
    const cherry = second + "/10/same/id";
    const berry = first + "/20/b";
    writeSavedSetting("sidebar.sessionPinOrder", [apple, missing, cherry, berry]);
    const { user } = await computers();
    await user.click(screen.getByRole("button", { name: "Sort and filter" }));
    const machines = within(await screen.findByRole("group", { name: "Computers" }));
    await user.click(machines.getByRole("button", { name: "This computer" }));
    await user.keyboard("{Escape}");
    expect(titles("Sessions")).toEqual(["Apple", "Berry", "Date"]);
    fireEvent.keyDown(row("Berry"), { altKey: true, key: "ArrowUp" });
    expect(order()).toEqual([berry, missing, cherry, apple]);
  });
});
