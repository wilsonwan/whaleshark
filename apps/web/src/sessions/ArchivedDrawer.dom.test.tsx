import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { fakeMachines, localSummary, sshSummary, forgeId } from "../test/machines";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "./merged-source";
import { renderApp } from "../test/app";
import {
  archivedEntity,
  connectedState,
  flush,
  liveSource,
  result,
  type FakeServer,
} from "../test/server";
import { minute, project, session, T0, useFakeClock } from "../test/sessions";
import type { SessionSource, SourceState } from "./data";
import { createMockSource, mockArchivedPageSize, type MockOptions } from "./mock";
import type { Session } from "./model";
import type { Failure } from "./project-actions";

const projects = [project("p1", "whaleshark")];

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

function start(sessions: Session[], options: MockOptions = {}) {
  const source = createMockSource({ projects, sessions }, options);
  return { ...renderApp({ source }), source };
}

const drawer = () => screen.queryByRole("button", { name: /^Archived/ });
const archivedList = () => screen.getByRole("list", { name: "Archived" });
const archivedTitles = () =>
  within(archivedList())
    .queryAllByRole("button", { name: /,/ })
    .map((row) => row.getAttribute("aria-label")!.split(", ")[0]);
const lastObserved = () => observers.filter((entry) => entry.live).at(-1);

describe("the Archived drawer", () => {
  test("shows the archived count before any page is loaded", () => {
    start([session("a"), ...archivedSessions(3)]);
    expect(drawer()!.textContent).toContain("3");
  });

  test("is hidden when there are no archived sessions", () => {
    start([session("a")]);
    expect(drawer()).toBeNull();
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

  test("opening it loads the first page, newest archived first", async () => {
    const { user, source } = start([session("a"), ...archivedSessions(25)]);
    const load = vi.spyOn(source, "loadArchived");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(mockArchivedPageSize));
    expect(load).toHaveBeenCalledTimes(1);
    expect(archivedTitles().slice(0, 3)).toEqual(["Old 0", "Old 1", "Old 2"]);
    expect(drawer()!.textContent).toContain("25");
  });

  test("the next page loads when the last row comes into view, and not before", async () => {
    const { user, source } = start([session("a"), ...archivedSessions(45)]);
    const load = vi.spyOn(source, "loadArchived");
    await user.click(drawer()!);
    await waitFor(() => expect(archivedTitles()).toHaveLength(20));
    expect(load).toHaveBeenCalledTimes(1);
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
    const loading = await within(archivedList()).findByText("Loading…");
    expect(loading.className).toContain("text-muted");
    await act(async () => release());
    await waitFor(() => expect(archivedTitles()).toHaveLength(3));
    expect(within(archivedList()).queryByText("Loading…")).toBeNull();
  });

  test("a failed load shows its message and Try again, which loads again", async () => {
    let refuse: Failure | undefined = { message: "The server did not answer in time" };
    const { user } = start([session("a"), ...archivedSessions(3)], {
      gate: (action) => (action === "load archived" ? refuse : undefined),
    });
    await user.click(drawer()!);
    expect(
      await within(archivedList()).findByText("The server did not answer in time"),
    ).toBeTruthy();
    expect(archivedTitles()).toEqual([]);
    refuse = undefined;
    await user.click(within(archivedList()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(archivedTitles()).toHaveLength(3));
    expect(within(archivedList()).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("a failed load is not tried again on its own", async () => {
    const { user, source } = start([session("a"), ...archivedSessions(3)], {
      gate: (action) => (action === "load archived" ? { message: "No" } : undefined),
    });
    const load = vi.spyOn(source, "loadArchived");
    await user.click(drawer()!);
    await within(archivedList()).findByText("No");
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(1);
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
  const list = screen.getByRole("list", { name: "Sessions" });
  const active = within(list);
  expect(active.getByText("Old 0")).toBeTruthy();
  expect(list.querySelectorAll("[data-row-id]")).toHaveLength(1);
  expect(active.getByRole("button", { name: /^Old 20,/ })).toBeTruthy();
  expect(archivedTitles()).not.toContain("Old 20");
});
