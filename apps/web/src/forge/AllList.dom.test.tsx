import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { folder } from "../sessions/mock-folders";
import { failed } from "../sessions/project-actions";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { forgetAllProjectsAnswers } from "./AllList";
import { openForge } from "./navigation";
import { createMockForgeSource } from "./mock-source";
import type { ForgeSource } from "./source";
import { showEverythingInForge } from "../test/forge";
import { reviewCountEveryMs } from "./review-count";
import { defaultFields, rememberShow, showOf, showsFor, withShow } from "./show";

afterEach(() => {
  forgetAllProjectsAnswers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const region = () => screen.getByRole("region", { name: "Forge" });
const settle = () => act(async () => {});
const allView = {
  kind: "forge",
  project: "",
  machine: "",
  tab: "pullRequests",
  all: "chosen",
} as const;

function setup(ids: string[], forges: Record<string, Partial<ForgeSource>> = {}) {
  const source = createMockSource({
    projects: ids.map((id) => project(id)),
    sessions: [],
    folders: { home: "/home/u", root: folder({ home: folder({ u: folder({ a: folder() }) }) }) },
  });
  const made = new Map<string, ForgeSource>();
  source.forge = (id) => {
    if (!made.has(id)) made.set(id, { ...createMockForgeSource(id), ...forges[id] });
    return made.get(id)!;
  };
  renderApp({ source });
  return { source, forge: (id: string) => source.forge(id) };
}

test("All projects lists every project's pull requests waiting for my review, newest first", async () => {
  const reads = vi.fn(createMockForgeSource("alpha").pullRequests);
  setup(["alpha", "beta", "gamma"], {
    alpha: { pullRequests: reads },
    gamma: { pullRequests: async () => failed("No remote.", "no_remote") },
  });
  await act(async () => showView(allView));
  await settle();
  expect(reads).toHaveBeenCalledExactlyOnceWith({
    limit: 30,
    filter: { state: "open", sort: "updated", review: "requested-from-me" },
  });
  const list = within(region()).getByRole("list", { name: /Pull requests/ });
  const names = within(list)
    .getAllByRole("button", { name: /^#/ })
    .map((b) => b.getAttribute("aria-label"));
  expect(names.some((n) => n?.endsWith("· alpha"))).toBe(true);
  expect(names.some((n) => n?.endsWith("· beta"))).toBe(true);
  expect(names[0]).toMatch(/review waiting/);
  expect(within(region()).getByText("Not on GitHub, so left out: gamma.")).toBeTruthy();
  await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Filters" })));
  expect(within(region()).getByRole("combobox", { name: "Show" }).textContent).toContain(
    "Needs my review",
  );
});

test("a row opens the item in its own project and its back arrow returns to All projects", async () => {
  setup(["alpha", "beta"]);
  await act(async () => showView(allView));
  await settle();
  const row = within(region()).getAllByRole("button", { name: /· beta$/ })[0]!;
  await act(async () => fireEvent.click(row));
  expect(currentView(getHistory())).toMatchObject({ kind: "forge", project: "beta" });
  expect(currentView(getHistory())).toHaveProperty("item");
  await settle();
  await act(async () =>
    fireEvent.click(within(region()).getByRole("button", { name: "Show list" })),
  );
  expect(currentView(getHistory())).toMatchObject({ kind: "forge", all: "chosen", project: "" });
});

test("a signed-out connection shows once with Copy command and Check again", async () => {
  let signedIn = false;
  setup(["alpha", "beta"], {
    alpha: {
      pullRequests: async (p) =>
        signedIn
          ? createMockForgeSource("alpha").pullRequests(p)
          : failed("Signed out.", "forge_signed_out"),
    },
    beta: { pullRequests: async () => failed("Signed out.", "forge_signed_out") },
  });
  await act(async () => showView(allView));
  await settle();
  const alerts = within(region()).getAllByRole("alert");
  expect(alerts.filter((a) => a.textContent?.includes("not signed in"))).toHaveLength(1);
  expect(within(region()).getByRole("button", { name: "Copy command" })).toBeTruthy();
  signedIn = true;
  await act(async () =>
    fireEvent.click(within(region()).getByRole("button", { name: "Check again" })),
  );
  await settle();
  expect(within(region()).getAllByRole("button", { name: /· alpha$/ }).length).toBeGreaterThan(0);
});

test("when GitHub's limit is reached the connection is not asked again for a minute", async () => {
  const limited = vi.fn<ForgeSource["pullRequests"]>(async () =>
    failed("Limit used up until 12:00.", "forge_rate_limited"),
  );
  const other = vi.fn(createMockForgeSource("beta").pullRequests);
  setup(["alpha", "beta"], { alpha: { pullRequests: limited }, beta: { pullRequests: other } });
  await act(async () => showView(allView));
  await settle();
  expect(within(region()).getByRole("alert").textContent).toBe("Limit used up until 12:00.");
  expect(runCommand(commandById("forge.refresh"))).toBe(true);
  await settle();
  expect(limited).toHaveBeenCalledOnce();
  expect(other).toHaveBeenCalledOnce();
  expect(within(region()).getByRole("alert").textContent).toContain("rate limit");
});

test("an empty Needs my review offers Show everything", async () => {
  setup(["alpha", "beta"], {
    alpha: {
      pullRequests: async (p) =>
        createMockForgeSource("alpha").pullRequests({
          ...p,
          filter: { ...p.filter, query: p.filter?.review ? "nothing matches" : undefined },
        }),
    },
    beta: {
      pullRequests: async (p) =>
        createMockForgeSource("beta").pullRequests({
          ...p,
          filter: { ...p.filter, query: p.filter?.review ? "nothing matches" : undefined },
        }),
    },
  });
  await act(async () => showView(allView));
  await settle();
  expect(within(region()).getByText(/Nothing waiting for your review/)).toBeTruthy();
  await act(async () =>
    fireEvent.click(within(region()).getByRole("button", { name: "Show everything" })),
  );
  await settle();
  expect(within(region()).getAllByRole("button", { name: /· alpha$/ }).length).toBeGreaterThan(0);
});

test("Forge opens on All projects, or on the one project that is on GitHub", async () => {
  setup(["alpha", "beta"]);
  await act(async () => openForge());
  await settle();
  expect(currentView(getHistory())).toMatchObject({ all: "default", project: "" });
  expect(within(region()).getByRole("combobox", { name: "Project" }).textContent).toContain(
    "All projects",
  );
});

test("the default All projects gives way when only one project is on GitHub", async () => {
  setup(["alpha", "beta"], {
    beta: { pullRequests: async () => failed("No remote.", "no_remote") },
  });
  await act(async () => openForge());
  await settle();
  expect(currentView(getHistory())).toMatchObject({ project: "alpha" });
  expect(currentView(getHistory())).not.toHaveProperty("all");
});

test("a repository reached by two projects counts once, and a search drops the waiting total", async () => {
  showEverythingInForge();
  setup(["alpha", "beta", "alpha-again"], { "alpha-again": createMockForgeSource("alpha") });
  await act(async () => showView(allView));
  await settle();
  await settle();
  const headings = () => [...region().querySelectorAll("h3")].map((h) => h.textContent);
  expect(headings()[0]).toBe("Needs your review 72");
  expect(screen.getByRole("button", { name: /^Forge/ }).textContent).toBe("Forge72");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.change(within(region()).getByLabelText("Search"), { target: { value: "sidebar 102" } });
  await act(async () => vi.advanceTimersByTime(400));
  vi.useRealTimers();
  await settle();
  expect(headings().every((h) => !h?.includes("72"))).toBe(true);
});

test("projects of the same name on two connections are told apart by connection", async () => {
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Build box")]);
  const store = createMachinesStore(machines.part);
  const part = () =>
    createMockSource({ projects: [project("p1", "shop")], sessions: [session("s1")] });
  const merged = mergedSource(store, part);
  const stop = store.start();
  const { user, unmount } = renderApp({ source: merged.root });
  try {
    await waitFor(() => expect(merged.root.getState()?.projects).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: "Forge" }));
    await user.click(await screen.findByRole("combobox", { name: "Project" }));
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(names).toEqual(["All projects", "shop · This computer", "shop · Build box"]);
  } finally {
    unmount();
    stop();
  }
});

const forgeEntry = () => screen.getByRole("button", { name: "Forge" });

function countSetup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const source = createMockSource({
    projects: [project("p1"), project("p2")],
    sessions: [],
    folders: { home: "/home/u", root: folder({ home: folder({ u: folder({ p3: folder() }) }) }) },
  });
  const online = source.getConnection();
  let connection = online;
  const listeners = new Set<() => void>();
  source.getConnection = () => connection;
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const setOnline = (value: boolean) => {
    connection = value
      ? online
      : {
          source: "server",
          state: { state: "no-machine", machine: null, socket: "" },
          machine: null,
          live: false,
          tooOld: false,
        };
    for (const listener of listeners) listener();
  };
  const forges = new Map<string, ForgeSource>();
  const reads = vi.fn<(id: string) => void>();
  const failing = new Set<string>();
  source.forge = (id) => {
    if (!forges.has(id)) forges.set(id, createMockForgeSource(id));
    const forge = forges.get(id)!;
    return {
      ...forge,
      pullRequests: (p) => {
        reads(id);
        return failing.has(id)
          ? Promise.resolve(failed("GitHub did not answer.", "forge_failed"))
          : forge.pullRequests(p);
      },
    };
  };
  renderApp({ source });
  return { reads, source, setOnline, failing };
}
let hidden = false;
function setHidden(value: boolean) {
  hidden = value;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  document.dispatchEvent(new Event("visibilitychange"));
}

test("the Forge entry counts pull requests waiting for my review and reads seldom", async () => {
  const { reads } = countSetup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(forgeEntry().getAttribute("aria-description")).toBe(
    "72 pull requests wait for your review",
  );
  expect(reads.mock.calls).toEqual([["p1"], ["p2"]]);
  await act(async () =>
    showView({ kind: "forge", project: "", machine: "", tab: "pullRequests", all: "chosen" }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => setHidden(true));
  await act(() => vi.advanceTimersByTimeAsync(reviewCountEveryMs * 3));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => setHidden(false));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads).toHaveBeenCalledTimes(4);
});

test("the count follows added projects and is not shown while offline", async () => {
  const { reads, source, setOnline } = countSetup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  const before = forgeEntry().getAttribute("aria-description");
  const added = await act(() => source.addProject("~/p3"));
  expect(added.ok).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads.mock.calls.map(([id]) => id)).toContain(added.ok && added.value.id);
  expect(forgeEntry().getAttribute("aria-description")).not.toBe(before);
  act(() => setOnline(false));
  expect(forgeEntry().getAttribute("aria-description")).toBeNull();
});

test("a failed project read keeps the last whole count", async () => {
  const { failing } = countSetup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(forgeEntry().getAttribute("aria-description")).toBe(
    "72 pull requests wait for your review",
  );
  failing.add("p2");
  await act(() => vi.advanceTimersByTimeAsync(reviewCountEveryMs));
  expect(forgeEntry().getAttribute("aria-description")).toBe(
    "72 pull requests wait for your review",
  );
});

test("pull requests start on Needs my review and issues on Assigned to me", () => {
  expect(defaultFields("pullRequests")).toEqual({
    state: "open",
    sort: "updated",
    review: "requested-from-me",
  });
  expect(defaultFields("issues")).toEqual({ state: "open", sort: "updated", assignee: "@me" });
  expect(defaultFields("runs")).toEqual({});
  expect(showsFor("issues")).not.toContain("needs-review");
  expect(showsFor("runs")).toEqual([]);
});

test("the Show choice is kept per tab and replaces the people filters", () => {
  rememberShow("pullRequests", "mine");
  rememberShow("issues", "needs-review");
  expect(defaultFields("pullRequests")).toMatchObject({ author: "@me" });
  expect(defaultFields("issues")).toMatchObject({ assignee: "@me" });
  const fields = withShow({ state: "open", author: "someone", review: "approved" }, "assigned");
  expect(fields).toEqual({ state: "open", assignee: "@me" });
  expect(showOf(fields)).toBe("assigned");
  expect(showOf({ state: "open" })).toBe("everything");
  expect(showOf({ author: "someone" })).toBeUndefined();
  expect(showOf({ author: "@me", assignee: "@me" })).toBeUndefined();
});
